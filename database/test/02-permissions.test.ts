// T-DB-05..09: the runtime role abhilekh_app, connected as itself, can append
// and read audit events and can do NOTHING destructive. Also proves the owner
// is stopped by the append-only triggers. No superuser connection is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { pool, refusalProbePool, SHADOW_DB, sqlError } from './helpers.ts';
import { REFUSAL_PROBE_DBS } from './test-target.ts';

const app = pool('app');
const owner = pool('owner');
test.after(async () => { await app.end(); await owner.end(); });

const insert = `insert into audit_events (actor_type, action, outcome, resource_type, resource_id, metadata)
                values ('USER', 'document.download', 'SUCCESS', 'DOCUMENT', 'abc', '{"k":"v"}') returning id, occurred_at`;

test('T-DB-05 connected identity is the restricted role (not superuser, no createrole/createdb/bypassrls)', async () => {
  const { rows: [r] } = await app.query(`select current_user, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolinherit
                                         from pg_roles r where r.rolname = current_user`);
  assert.deepEqual(r, { current_user: 'abhilekh_app', rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolinherit: false });
  const members = await app.query(`select count(*)::int n from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'abhilekh_app'`);
  assert.equal(members.rows[0].n, 0, 'abhilekh_app is a member of no other role');
});

test('T-DB-06 app can INSERT and SELECT audit events; the database sets id and occurred_at', async () => {
  const { rows: [r] } = await app.query(insert);
  assert.ok(Number(r.id) > 0);
  assert.ok(Math.abs(Date.now() - new Date(r.occurred_at).getTime()) < 60000);
  const got = await app.query('select action from audit_events where id = $1', [r.id]);
  assert.equal(got.rows[0].action, 'document.download');
});

test('T-DB-07 app cannot modify, remove or restructure audit data', async () => {
  const { rows: [{ id }] } = await app.query(insert);
  const denied: Array<[string, string]> = [
    ['UPDATE', `update audit_events set action = 'x.y' where id = ${id}`],
    ['DELETE', `delete from audit_events where id = ${id}`],
    ['DELETE all', 'delete from audit_events'],
    ['TRUNCATE', 'truncate audit_events'],
    ['DROP TABLE', 'drop table audit_events'],
    ['ALTER TABLE', 'alter table audit_events add column x int'],
    ['DISABLE TRIGGER', 'alter table audit_events disable trigger audit_events_append_only'],
    ['DROP TRIGGER', 'drop trigger audit_events_append_only on audit_events'],
    ['DROP FUNCTION', 'drop function audit_events_reject_change()'],
    ['CREATE TABLE', 'create table app_owned (id int)'],
    ['CREATE SCHEMA', 'create schema app_schema'],
    ['INSERT id', `insert into audit_events (id, actor_type, action, outcome) values (1, 'USER','a.b','SUCCESS')`],
    ['nextval', `select nextval('audit_events_id_seq')`],
    ['SET ROLE owner', 'set role abhilekh_owner'],
    ['session_replication_role', `set session_replication_role = replica`],
  ];
  const results: Record<string, string> = {};
  for (const [name, sql] of denied) results[name] = (await sqlError(app, sql)).code;
  console.log(JSON.stringify(results));
  for (const [name] of denied) {
    // 428C9 = "cannot insert a non-DEFAULT value into a GENERATED ALWAYS column": also a refusal.
    const allowed = name === 'INSERT id' ? ['42501', '428C9'] : ['42501'];
    assert.ok(allowed.includes(results[name]), `${name} must be refused, got ${results[name]}`);
  }
  // A GRANT by a non-owner is only a WARNING in PostgreSQL; prove it changed nothing.
  await app.query('grant delete, truncate, update on audit_events to abhilekh_app');
  const { rows: [p] } = await app.query(`select has_table_privilege('audit_events','DELETE') d, has_table_privilege('audit_events','TRUNCATE') t, has_table_privilege('audit_events','UPDATE') u`);
  assert.deepEqual(p, { d: false, t: false, u: false });
  const still = await app.query('select count(*)::int n from audit_events where id = $1', [id]);
  assert.equal(still.rows[0].n, 1, 'the row is still there');
});

test('T-DB-07b a client-supplied occurred_at is overwritten with the server time', async () => {
  const { rows: [r] } = await app.query(`insert into audit_events (actor_type, action, outcome, occurred_at)
                                         values ('USER','a.b','SUCCESS', now() - interval '1 year') returning occurred_at`);
  assert.ok(Math.abs(Date.now() - new Date(r.occurred_at).getTime()) < 60000, `back-dated value was kept: ${r.occurred_at}`);
});

test('T-DB-08 CHECK constraints reject invalid audit rows', async () => {
  assert.equal((await sqlError(app, `insert into audit_events (actor_type, action, outcome) values ('USER','NotAnAction','SUCCESS')`)).code, '23514');
  assert.equal((await sqlError(app, `insert into audit_events (actor_type, actor_user_id, action, outcome) values ('SYSTEM', gen_random_uuid(), 'a.b','SUCCESS')`)).code, '23514');
  // Above the metadata size limit (32768 bytes since 20261208000000_audit_metadata_size_limit).
  const big = JSON.stringify({ blob: 'x'.repeat(40000) });
  assert.equal((await sqlError(app, `insert into audit_events (actor_type, action, outcome, metadata) values ('USER','a.b','SUCCESS', $1::jsonb)`, [big])).code, '23514');
});

test('T-DB-30 audit metadata size limit is 32768 bytes (approved 2026-12-08): the largest department.update metadata fits, more is refused', async () => {
  const { rows: [c] } = await owner.query(`select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'audit_events'::regclass and conname = 'audit_events_metadata_size_ck'`);
  assert.equal(c.def, 'CHECK ((pg_column_size(metadata) <= 32768))');
  // Worst case of department.update: two 2000-character descriptions and two 200-character names
  // in 4-byte UTF-8 characters (about 17.3 KB; it exceeded the former 8192-byte limit).
  const worst = JSON.stringify({ fields: ['name', 'description'], nameBefore: '😀'.repeat(200), nameAfter: '😀'.repeat(200), descriptionBefore: '😀'.repeat(2000), descriptionAfter: '😀'.repeat(2000) });
  const { rows: [r] } = await app.query(`insert into audit_events (actor_type, action, outcome, resource_type, resource_id, metadata) values ('SYSTEM', 'test.metadata_size', 'SUCCESS', 'TEST', 't-db-30', $1::jsonb) returning pg_column_size(metadata) as size`, [worst]);
  assert.ok(r.size > 8192 && r.size <= 32768, `stored metadata size ${r.size}`);
  // Just over the limit is still refused (23514 check_violation).
  const over = JSON.stringify({ blob: 'x'.repeat(32800) });
  assert.equal((await sqlError(app, `insert into audit_events (actor_type, action, outcome, metadata) values ('USER','a.b','SUCCESS', $1::jsonb)`, [over])).code, '23514');
});

test('T-DB-09 even the owner is stopped by the append-only triggers', async () => {
  const { rows: [{ id }] } = await app.query(insert);
  for (const sql of [`update audit_events set action = 'x.y' where id = ${id}`, `delete from audit_events where id = ${id}`, 'truncate audit_events']) {
    const e = await sqlError(owner, sql);
    assert.equal(e.code, 'P0001', sql);
    assert.match(e.message, /append-only/);
  }
});

test('T-DB-10 app has no DELETE or TRUNCATE privilege on ANY table, and cannot reach other databases', async () => {
  const { rows } = await app.query(`select table_name, privilege_type from information_schema.role_table_grants
                                    where grantee = 'abhilekh_app' and privilege_type in ('DELETE','TRUNCATE','REFERENCES','TRIGGER')`);
  assert.deepEqual(rows, []);
  // Test server: the shadow database and the maintenance databases.
  const probes: Array<[string, pg.Pool]> = [[SHADOW_DB, pool('app', SHADOW_DB)], ...REFUSAL_PROBE_DBS.map((db) => [db, refusalProbePool(db)] as [string, pg.Pool])];
  for (const [db, other] of probes) {
    const e = await sqlError(other, 'select 1');
    await other.end();
    assert.equal(e.code, '42501', `connect to ${db} must be refused, got ${e.code}`);
  }
  // No development database exists on the test server.
  const { rows: dev } = await owner.query(`select datname from pg_database where datname in ('abhilekh', 'abhilekh_test', 'abhilekh_shadow', 'keycloak')`);
  assert.deepEqual(dev, [], 'no development database on the test server');
});
