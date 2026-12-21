import { companies, departments, designations, plants, roles, storageLocations, tenants, userRoles, users } from '../../db/schema';
import { Doc, Plan, text } from '../core';
import { isDeleted, Move, Step } from '../context';
import { ADMIN_ROLE_NAMES, holidayListRightsOf, itemMasterRightsOf, machineTypeRightsOf, mapRights, paymentTermRightsOf, PICK_RIGHTS, RIGHTS_BY_ROLE_NAME, SCREEN_RIGHTS_DISPATCH, stockRightsOf, unitRightsOf } from '../rights';

/** The current app's location types → the platform's storage location kinds (rule org.locations) */
export const LOCATION_KIND: Record<string, string | null> = {
  warehouse: 'store', receiving: 'store', quarantine: 'quarantine', production: 'production', scrap: 'scrap', in_transit: 'transit',
  // Job Work stock at a vendor: not on the platform
  at_vendor: null,
};

const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const nameKey = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');

/** Organisation: the tenant, its company and plant (given on the command line), the storage locations */
export const orgStep: Step = {
  type: 'org',
  label: 'Tenant, company, plant and storage locations',
  plan: (m: Move) => {
    const b = m.builder('org', 'Tenant, company, plant and storage locations');
    const { cfg } = m;
    b.row(tenants, { id: m.tenantId, code: cfg.tenantCode, name: cfg.tenantName });
    b.row(companies, { id: m.companyId, tenantId: m.tenantId, code: cfg.company.code, name: cfg.company.name, legalName: cfg.company.legalName ?? null, gstin: cfg.company.gstin ?? null, stateCode: cfg.company.stateCode ?? null, timeZone: cfg.timeZone });
    b.row(plants, { id: m.plantId, tenantId: m.tenantId, companyId: m.companyId, code: cfg.plant.code, name: cfg.plant.name, address: cfg.plant.address ?? null });
    b.map('config', `company:${cfg.company.code}`, 'companies', m.companyId);
    b.map('config', `plant:${cfg.plant.code}`, 'plants', m.plantId);
    const codes = new Map<string, string>();
    for (const loc of m.src.all('inventorylocations')) {
      b.read += 1;
      const at = `Location ${loc.locationCode} (${loc._id})`;
      const type = String(loc.locationType ?? 'warehouse');
      if (!(type in LOCATION_KIND)) {
        m.problems.stop('org.locations', `${at}: location type "${type}" has no storage location kind`);
        continue;
      }
      const kind = LOCATION_KIND[type];
      if (kind === null) {
        const held = m.src.all('inventorystocks').some((s) => String(s.location) === String(loc._id) && s.status === 1 && Number(s.quantity) !== 0);
        if (held) m.problems.stop('org.locations', `${at}: a ${loc.locationType} location (Job Work, not on the platform) still holds stock`);
        else b.note(`${at}: not moved (a ${loc.locationType} location, Job Work; it holds no stock)`);
        continue;
      }
      const code = String(loc.locationCode || '').trim();
      if (!code) { m.problems.stop('org.locations', `${at}: no location code`); continue; }
      if (codes.has(code.toLowerCase())) { m.problems.stop('org.locations', `${at}: the code is also location ${codes.get(code.toLowerCase())}'s`); continue; }
      codes.set(code.toLowerCase(), String(loc._id));
      const id = m.id('inventorylocations', loc._id);
      const active = loc.status === 1 && loc.isActive !== false ? 1 : 0;
      b.row(storageLocations, { id, tenantId: m.tenantId, plantId: m.plantId, code, name: text(loc.fullName) ?? code, kind, status: active, createdAt: loc.createdAt ?? cfg.goLive });
      b.map('inventorylocations', loc._id, 'storage_locations', id);
    }
    // Every quarantine the current app made by itself (rejected goods) is one of the locations above
    b.note(`${codes.size} storage locations at plant ${cfg.plant.code}`);
    return b.build();
  },
};

/** Departments, designations, roles with their rights (the owner's rules added), users and their roles */
export const peopleStep: Step = {
  type: 'people',
  label: 'Departments, designations, roles, rights and users',
  plan: (m: Move) => {
    const b = m.builder('people', 'Departments, designations, roles, rights and users');
    const unique = (what: string, list: Doc[], key: (d: Doc) => string) => {
      const seen = new Map<string, Doc>();
      for (const d of list) {
        const k = key(d);
        const other = seen.get(k);
        if (other) m.problems.stop('people.unique', `${what} "${k}" is both ${other._id} and ${d._id}: the platform keeps one per name (case aside)`);
        seen.set(k, d);
      }
    };
    // Departments and designations (one per name on the platform; a deleted one is moved inactive)
    for (const [coll, table, label] of [['departments', departments, 'Department'], ['designations', designations, 'Designation']] as const) {
      const list = m.src.all(coll);
      unique(label, list, (d) => String(d.name ?? '').trim().toLowerCase());
      for (const d of list) {
        b.read += 1;
        const id = m.id(coll, d._id);
        const name = text(d.name);
        if (!name) { m.problems.stop('people.unique', `${label} ${d._id} has no name`); continue; }
        b.row(table, { id, tenantId: m.tenantId, name, status: d.status === 1 ? 1 : 0, createdBy: m.user(d.createdBy, `${label} ${name}`), createdAt: d.createdAt ?? m.cfg.goLive, updatedAt: d.updatedAt ?? d.createdAt ?? m.cfg.goLive });
        b.map(coll, d._id, coll, id);
        b.movedRecord(label.toUpperCase(), id, { collection: coll, id: String(d._id) }, m.user(d.createdBy, `${label} ${name}`), d.createdAt ?? null, d.status === 2 ? 'deleted there: inactive here' : undefined);
      }
    }

    // The departments the owner says to add (--add-department; the owner's rule mr.department 2026-10-31: an MR naming a
    // department the current app does not hold stops the move until the owner adds it or says which one it is): added,
    // active, only when an MR names it and the current app does not hold it
    const deptNames = new Set(m.src.all('departments').map((d) => String(d.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')));
    const wanted = new Set((m.cfg.addDepartments ?? []).map((n) => n.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()));
    const added = new Map<string, string>();
    for (const mr of m.src.all('materialrequisitions')) {
      const t = text(mr.requestingDepartment);
      if (mr.department || !t || m.src.byId('departments', t)) continue;
      const key = t.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (deptNames.has(key) || added.has(key) || !wanted.has(key)) continue;
      added.set(key, (m.cfg.addDepartments ?? []).find((n) => n.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim() === key) ?? key);
    }
    for (const [key, name] of added) {
      const id = m.id('department_added', key);
      b.row(departments, { id, tenantId: m.tenantId, name, status: 1, createdBy: null, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive });
      m.addedDepartments.set(key, id);
      b.note(`Department ${name}: added, as the owner said (MRs name it, the current app's departments do not hold it)`);
    }

    // Roles: their rights mapped (people.rights), then the owner's rules (people.added)
    const roleList = m.src.all('roles');
    unique('Role', roleList, (r) => String(r.roleName ?? '').trim().toLowerCase());
    for (const r of roleList) {
      b.read += 1;
      const name = text(r.roleName);
      if (!name) { m.problems.stop('people.unique', `Role ${r._id} has no name`); continue; }
      const mapped = mapRights(r.permissions ?? []);
      mapped.unknown.forEach((right) => m.problems.stop('people.rights', `Role ${name} holds "${right}", which the platform does not know and no rule renames or drops: say what it becomes`));
      const added = new Set(mapped.rights);
      const why: string[] = [];
      // Every role can open the Dispatch, Shipping Label and Certificate of Analysis screens today (their menu entries and routes check no right)
      SCREEN_RIGHTS_DISPATCH.forEach((x) => added.add(x));
      why.push('dispatch_*, shippingLabel_* and coa_* (every role opens those screens today)');
      // The pickers: users, items and suppliers on forms (lead decision 2026-10-31) and the masters the app shell loads
      // (lead decision 2026-11-01), departments and designations (S5b): open to anyone signed in today
      PICK_RIGHTS.forEach((x) => added.add(x));
      why.push(`${PICK_RIGHTS.join(', ')} (every role)`);
      if (ADMIN_ROLE_NAMES.includes(name.trim().toLowerCase())) {
        RIGHTS_BY_ROLE_NAME.forEach((x) => added.add(x));
        why.push(`${RIGHTS_BY_ROLE_NAME.join(', ')} (the current app lets ${name} in by its name)`);
      }
      if ((r.permissions ?? []).includes('inventorySettings_read')) { added.add('settings_read'); why.push('settings_read (it holds inventorySettings_read)'); }
      // Master › Units as the item master (migration 0191 gave the roles there then the same)
      const unitRights = unitRightsOf(added);
      if (unitRights.length) { unitRights.forEach((x) => added.add(x)); why.push(`${unitRights.join(', ')} (as its item rights)`); }
      // Item Attribute, Item Tax Template, GST HSN Code, Item Group, Price List and Item Price as the item (and product) master (0207–0212)
      const itemMasterRights = itemMasterRightsOf(added);
      if (itemMasterRights.length) { itemMasterRights.forEach((x) => added.add(x)); why.push(`${itemMasterRights.join(', ')} (as its item rights)`); }
      // Payment Terms as the supplier master (migration 0216)
      const paymentTermRights = paymentTermRightsOf(added);
      if (paymentTermRights.length) { paymentTermRights.forEach((x) => added.add(x)); why.push(`${paymentTermRights.join(', ')} (as its supplier rights)`); }
      // Machine Types as the machine master (migration 0215)
      const machineTypeRights = machineTypeRightsOf(added);
      if (machineTypeRights.length) { machineTypeRights.forEach((x) => added.add(x)); why.push(`${machineTypeRights.join(', ')} (as its machine rights)`); }
      // Holiday Lists as the machine master and the planner's (migration 0234)
      const holidayListRights = holidayListRightsOf(added);
      if (holidayListRights.length) { holidayListRights.forEach((x) => added.add(x)); why.push(`${holidayListRights.join(', ')} (as its machine or planning rights)`); }
      // Back-dating, Stock Entry and Stock Entry Type as the stock and stock adjustment rights (migrations 0229–0231)
      const stockRights = stockRightsOf(added);
      if (stockRights.length) { stockRights.forEach((x) => added.add(x)); why.push(`${stockRights.join(', ')} (as its stock and stock adjustment rights)`); }
      const isSuperAdmin = name.trim().toLowerCase() === 'super admin';
      const permissions = isSuperAdmin ? [] : [...added].sort();
      const id = m.id('roles', r._id);
      // The current app's Super Admin is the platform's all-rights role (its flag gives every right, not its name)
      b.row(roles, { id, tenantId: m.tenantId, name: isSuperAdmin ? 'Super Admin' : name, permissions, allRights: isSuperAdmin, status: r.status === 1 ? 1 : 0, createdAt: r.createdAt ?? m.cfg.goLive, updatedAt: r.updatedAt ?? r.createdAt ?? m.cfg.goLive });
      b.map('roles', r._id, 'roles', id);
      b.movedRecord('ROLE', id, { collection: 'roles', id: String(r._id) }, m.user(r.createdBy, `Role ${name}`), r.createdAt ?? null);
      if (isSuperAdmin) b.note(`Role ${name}: every right (the platform's Super Admin), nothing to map`);
      else {
        b.note(`Role ${name}: ${mapped.kept.length} kept, ${mapped.renamed.length} renamed (${mapped.renamed.map((x) => `${x.from} → ${x.to.join(' + ')}`).join('; ') || 'none'}), `
          + `${mapped.dropped.length} not carried (${mapped.dropped.map((x) => x.right).join(', ') || 'none'}); added: ${why.join('; ')}`);
      }
    }

    // Users: their password as its bcrypt hash; first login still to come → a change at the next login
    const userRoleRows: Record<string, unknown>[] = [];
    const userList = m.src.all('users');
    unique('User name', userList, (u) => String(u.userName ?? '').trim().toLowerCase());
    for (const u of userList) {
      b.read += 1;
      const at = `User ${u.userName ?? u._id} (${u._id})`;
      const userName = text(u.userName);
      if (!userName) { m.problems.stop('people.users', `${at}: no user name`); continue; }
      const hash = String(u.password ?? '');
      if (!BCRYPT.test(hash)) { m.problems.stop('people.passwords', `${at}: the stored password is not a bcrypt hash, so it can't be carried`); continue; }
      const id = m.id('users', u._id);
      // A department or designation the current app no longer has (deleted): none, noted (lead decision 2026-11-03)
      const known = (coll: string, v: unknown, what: string) => {
        if (!v) return null;
        if (!m.src.byId(coll, v)) { b.note(`${at}: its ${what} ${String(v)} is no longer in the current app: none`); return null; }
        return m.ref(coll, v, `${at}'s ${what}`);
      };
      const departmentId = known('departments', u.department, 'department');
      const designationId = known('designations', u.designation, 'designation');
      b.row(users, {
        id, tenantId: m.tenantId, userName, name: text(u.name) ?? userName, email: text(u.email)?.toLowerCase() ?? null, phone: text(u.number), departmentId, designationId,
        passwordHash: hash, mustChangePassword: u.isFirstLogin === true, extraPermissions: mapRights(u.extraPermissions ?? []).rights,
        revokedPermissions: mapRights(u.revokedPermissions ?? []).rights, status: u.status === 1 ? 1 : 0, tokenVersion: Math.max(1, Number(u.tokenVersion) || 1),
        createdBy: m.user(u.createdBy, `${at} (created by)`), createdAt: u.createdAt ?? m.cfg.goLive, updatedAt: u.updatedAt ?? u.createdAt ?? m.cfg.goLive,
      });
      b.map('users', u._id, 'users', id);
      [...mapRights(u.extraPermissions ?? []).unknown, ...mapRights(u.revokedPermissions ?? []).unknown]
        .forEach((right) => m.problems.stop('people.rights', `${at} has its own right "${right}", which the platform does not know and no rule renames or drops`));
      b.movedRecord('USER', id, { collection: 'users', id: String(u._id) }, m.user(u.createdBy, at), u.createdAt ?? null);
      for (const role of u.roles ?? []) {
        const roleId = m.ref('roles', role, `${at}'s role`);
        if (roleId) userRoleRows.push({ id: m.id('user_roles', `${u._id}:${role}`), tenantId: m.tenantId, userId: id, roleId, createdAt: u.createdAt ?? m.cfg.goLive });
      }
    }
    b.rows(userRoles, userRoleRows);
    return b.build();
  },
};

export { nameKey };

/**
 * The former users (Move.formerUsers): users the current app's records name but its users no longer hold, each an
 * inactive user "Former user <last 6 of the id>" that can't sign in (no password matches its hash), so every change
 * document still says who (rule people.who). Planned after every other step (they are found while planning) and
 * written before the people, who may name them too
 */
export const formerUsersPlan = (m: Move): Plan | null => {
  if (!m.formerUsers.size) return null;
  const b = m.builder('former_users', 'Former users (named by records, not in the current app\'s users)');
  for (const [oldId, named] of m.formerUsers) {
    b.read += 1;
    const id = m.id('users', oldId);
    const tag = oldId.slice(-6);
    b.row(users, {
      id, tenantId: m.tenantId, userName: `former-${tag}`, name: `Former user ${tag}`, email: null, phone: null, departmentId: null, designationId: null,
      // A bcrypt-shaped value no password gives: the user never signs in
      passwordHash: `$2b$10$${'.'.repeat(22)}${oldId.padEnd(31, '.').slice(0, 31)}`, mustChangePassword: false, extraPermissions: [], revokedPermissions: [],
      status: 0, tokenVersion: 1, createdBy: null, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive,
    });
    b.map('users', oldId, 'users', id);
    b.note(`Former user ${tag} (${oldId}): named by ${named.length} record${named.length === 1 ? '' : 's'} (${[...new Set(named.map((w) => w.split(' ')[0]))].join(', ')})`);
  }
  return b.build();
};

