// T-DB-11: the Prisma 7 client with the PostgreSQL driver adapter, as the
// runtime role, can write and read audit events but cannot delete or update.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEST_DB } from './helpers.ts';
import { createAppPrismaClient } from '../src/db.ts';

test('T-DB-11 Prisma client (adapter-pg) as abhilekh_app: create/read allowed, update/delete refused', async () => {
  const prisma = createAppPrismaClient(TEST_DB);
  try {
    const [{ current_user: who }] = await prisma.$queryRaw<{ current_user: string }[]>`select current_user`;
    assert.equal(who, 'abhilekh_app');
    const created = await prisma.auditEvent.create({
      data: { actorType: 'USER', action: 'case.view', outcome: 'DENIED', reasonCode: 'CASE_NOT_MEMBER', resourceType: 'CASE', resourceId: 'x', metadata: { probe: true } },
    });
    assert.equal(typeof created.id, 'bigint');
    const found = await prisma.auditEvent.findMany({ where: { id: created.id } });
    assert.equal(found.length, 1);
    await assert.rejects(prisma.auditEvent.delete({ where: { id: created.id } }), /permission denied|42501/i);
    await assert.rejects(prisma.auditEvent.update({ where: { id: created.id }, data: { action: 'x.y' } }), /permission denied|42501/i);
    await assert.rejects(prisma.auditEvent.deleteMany({}), /permission denied|42501/i);
    assert.equal(await prisma.auditEvent.count({ where: { id: created.id } }), 1);
  } finally {
    await prisma.$disconnect();
  }
});
