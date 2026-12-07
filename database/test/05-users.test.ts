// T-DB-13..17: users and auth_sessions (DATABASE_DESIGN §4.2, §4.3; I-1, I-2, I-12),
// exercised as the runtime role abhilekh_app on abhilekh_test. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, sqlError } from './helpers.ts';

const app = pool('app');
const owner = pool('owner');
test.after(async () => { await app.end(); await owner.end(); });

const uniq = () => randomUUID().slice(0, 8);
async function insertUser(over: Record<string, unknown> = {}): Promise<{ id: string; username: string }> {
  const u = uniq();
  const row = { username: `t-${u}`, email: `t-${u}@example.test`, full_name: 'Synthetic User', ...over };
  const cols = Object.keys(row);
  const { rows: [r] } = await app.query(
    `insert into users (${cols.map((c) => `"${c}"`).join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning id, username`,
    Object.values(row),
  );
  return r;
}

test('T-DB-13 hand-written users/auth_sessions objects exist; app has SELECT/INSERT/UPDATE only', async () => {
  const q = async (sql: string) => (await owner.query(sql)).rows;
  const checks = (await q(`select conname from pg_constraint where conrelid in ('users'::regclass, 'auth_sessions'::regclass) and contype = 'c' order by 1`)).map((r) => r.conname);
  assert.deepEqual(checks, ['auth_sessions_end_reason_ck', 'auth_sessions_ended_ck', 'users_active_subject_ck', 'users_email_lower_ck', 'users_full_name_ck', 'users_row_version_ck', 'users_username_ck']);
  const triggers = (await q(`select tgname from pg_trigger where tgrelid = 'users'::regclass and not tgisinternal`)).map((r) => r.tgname);
  // Phase 6 adds the constraint triggers of guards G-1 and G-2 on users (M0b §10.3).
  assert.deepEqual(triggers.sort(), ['users_deactivated_holds_nothing', 'users_primary_department_active', 'users_subject_immutable']);
  for (const t of ['users', 'auth_sessions']) {
    const grants = (await q(`select privilege_type from information_schema.role_table_grants where grantee = 'abhilekh_app' and table_name = '${t}' order by 1`)).map((r) => r.privilege_type);
    assert.deepEqual(grants, ['INSERT', 'SELECT', 'UPDATE'], t);
  }
});

test('T-DB-14 a new user starts PENDING_PROVISIONING without a subject; ACTIVE requires a subject (I-1)', async () => {
  const u = await insertUser();
  const { rows: [r] } = await app.query('select status, keycloak_subject, row_version from users where id = $1', [u.id]);
  assert.deepEqual(r, { status: 'PENDING_PROVISIONING', keycloak_subject: null, row_version: 1 });
  assert.equal((await sqlError(app, `update users set status = 'ACTIVE' where id = $1`, [u.id])).code, '23514');
  assert.equal((await sqlError(app, `update users set status = 'ACTIVE', keycloak_subject = $2 where id = $1`, [u.id, randomUUID()])).code, 'NO_ERROR');
});

test('T-DB-15 the Keycloak subject is immutable once set, and unique (I-2)', async () => {
  const sub = randomUUID();
  const u = await insertUser({ keycloak_subject: sub, status: 'ACTIVE' });
  const changed = await sqlError(app, 'update users set keycloak_subject = $2 where id = $1', [u.id, randomUUID()]);
  assert.equal(changed.code, 'P0001');
  assert.match(changed.message, /immutable/);
  assert.equal((await sqlError(app, `update users set keycloak_subject = null, status = 'DEACTIVATED' where id = $1`, [u.id])).code, 'P0001');
  // Even the owner is stopped by the trigger.
  assert.equal((await sqlError(owner, 'update users set keycloak_subject = $2 where id = $1', [u.id, randomUUID()])).code, 'P0001');
  // Other columns stay updatable.
  assert.equal((await sqlError(app, `update users set designation = 'Inspector' where id = $1`, [u.id])).code, 'NO_ERROR');
  // A second user cannot take the same subject.
  assert.equal((await sqlError(app, `insert into users (username, email, full_name, keycloak_subject) values ('t-dup-${uniq()}', 'd-${uniq()}@example.test', 'X', $1)`, [sub])).code, '23505');
});

test('T-DB-16 users CHECKs: username pattern, lowercase email, non-blank name; username/email/service number unique', async () => {
  const bad: Array<[string, unknown[]]> = [
    [`insert into users (username, email, full_name) values ('Upper.Case', 'a-${uniq()}@example.test', 'X')`, []],
    [`insert into users (username, email, full_name) values ('ab', 'a-${uniq()}@example.test', 'X')`, []],
    [`insert into users (username, email, full_name) values ('t-${uniq()}', 'Mixed-${uniq()}@Example.test', 'X')`, []],
    [`insert into users (username, email, full_name) values ('t-${uniq()}', 'a-${uniq()}@example.test', '   ')`, []],
  ];
  for (const [sql] of bad) assert.equal((await sqlError(app, sql)).code, '23514', sql);
  const u = await insertUser({ service_number: `SN-${uniq()}` });
  const { rows: [r] } = await app.query('select email, service_number from users where id = $1', [u.id]);
  assert.equal((await sqlError(app, `insert into users (username, email, full_name) values ($1, 'x-${uniq()}@example.test', 'X')`, [u.username])).code, '23505');
  assert.equal((await sqlError(app, `insert into users (username, email, full_name) values ('t-${uniq()}', $1, 'X')`, [r.email])).code, '23505');
  assert.equal((await sqlError(app, `insert into users (username, email, full_name, service_number) values ('t-${uniq()}', 'y-${uniq()}@example.test', 'X', $1)`, [r.service_number])).code, '23505');
});

test('T-DB-17 auth_sessions: ended_at and end_reason go together; reason is allow-listed; app cannot delete users or sessions', async () => {
  const u = await insertUser({ keycloak_subject: randomUUID(), status: 'ACTIVE' });
  const sid = randomUUID();
  await app.query('insert into auth_sessions (session_id, user_id, first_ip) values ($1, $2, $3)', [sid, u.id, '127.0.0.1']);
  assert.equal((await sqlError(app, 'update auth_sessions set ended_at = now() where session_id = $1', [sid])).code, '23514');
  assert.equal((await sqlError(app, `update auth_sessions set ended_at = now(), end_reason = 'EXPIRED' where session_id = $1`, [sid])).code, '23514');
  assert.equal((await sqlError(app, `update auth_sessions set ended_at = now(), end_reason = 'LOGOUT' where session_id = $1`, [sid])).code, 'NO_ERROR');
  assert.equal((await sqlError(app, `insert into auth_sessions (session_id, user_id) values ($1, $2)`, [randomUUID(), randomUUID()])).code, '23503', 'FK to users');
  assert.equal((await sqlError(app, 'delete from auth_sessions where session_id = $1', [sid])).code, '42501');
  assert.equal((await sqlError(app, 'delete from users where id = $1', [u.id])).code, '42501');
  // ON DELETE RESTRICT: not even the owner can remove a user who has sessions.
  assert.equal((await sqlError(owner, 'delete from users where id = $1', [u.id])).code, '23503');
});
