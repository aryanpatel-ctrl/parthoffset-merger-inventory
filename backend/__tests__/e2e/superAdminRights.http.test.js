/**
 * Owner report 2026-10-28: a Super Admin saw no Edit button on the Supplier list. The server lets a Super Admin do
 * everything (core/utils/hasPermission), but the master pages read the role's stored list, which lacked
 * supplier_update. GET /auth/currentUser now gives a Super Admin role every defined right (the stored role is not
 * changed); any other role gets exactly its own list.
 */
const st = require('supertest');
const db = require('../helpers/db');
const { makeUser, server } = require('../helpers/http');
const { Permission, Role } = require('../../core/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const me = async (token) => (await st(server).get('/admin/auth/currentUser').set('Authorization', `Bearer ${token}`)).body.data;
const rightsOf = (user) => new Set((user.roles || []).flatMap((r) => r.permissions || []));

test('a Super Admin gets every defined right on the website; another role only its own; nothing stored changes', async () => {
  let n = 0;
  for (const [moduleName, actionType] of [['supplier', 'read'], ['supplier', 'create'], ['supplier', 'update'], ['supplier', 'delete'], ['product', 'update']]) { // eslint-disable-line no-restricted-syntax
    n += 1;
    // eslint-disable-next-line no-await-in-loop
    await Permission.create({ permissionId: 9000 + n, permissionName: `T ${moduleName} ${actionType}`, permissionValue: `${moduleName}_${actionType}`, moduleName, actionType, isActive: true, status: 1 });
  }
  const admin = await makeUser({ name: 'Owner', superAdmin: true, permissions: ['supplier_create'] });
  const clerk = await makeUser({ name: 'Clerk', permissions: ['supplier_create'] });

  const adminRights = rightsOf(await me(admin.token));
  ['supplier_read', 'supplier_create', 'supplier_update', 'supplier_delete', 'product_update'].forEach((p) => expect(adminRights.has(p)).toBe(true));

  const clerkRights = rightsOf(await me(clerk.token));
  expect([...clerkRights]).toEqual(['supplier_create']);

  // The stored roles are as they were
  expect((await Role.findById(admin.role._id).lean()).permissions).toEqual(['supplier_create']);
});
