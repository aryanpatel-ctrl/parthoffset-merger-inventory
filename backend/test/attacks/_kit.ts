/**
 * The attack runs' kit (phase S6): the routes as the running app registered them (every controller, the dynamic
 * ones too, with the marker each route carries), and a buying setup with the users an attacker would use: one with
 * no right, one with every read right, a Super Admin, and a second company (tenant "bravo") with its own Super Admin
 * and records. Each test file boots the app once; the data is made again before each test (buyingSetup truncates).
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import type supertest from 'supertest';
import { AccessService } from '../../src/core/authz/access.service';
import { DocumentService } from '../../src/core/documents/documents.service';
import { OrgService } from '../../src/core/org/org.service';
import { DbService } from '../../src/db/db.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { ItemsService } from '../../src/modules/masters/items.service';
import { SuppliersService } from '../../src/modules/masters/suppliers.service';
import { RIGHTS } from '../../src/modules/users/domain/permission-catalogue';
import { buyingSetup, gstin } from '../fixtures/purchasing';

const VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD'];

export interface LiveRoute {
  verb: string;
  path: string;
  controller: string;
  handler: string;
  isPublic: boolean;
  signedIn: boolean;
  rightInService: string | null;
  permission: string[];
}

const join = (...parts: string[]) => `/${parts.join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/** Every route of every controller the app registered, with its marker (read from the metadata the guard reads) */
export const liveRoutes = (app: INestApplication): LiveRoute[] => {
  const out: LiveRoute[] = [];
  const seen = new Set<unknown>();
  for (const mod of app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const cls = wrapper.metatype as (new (...a: unknown[]) => unknown) | undefined;
      if (!cls || seen.has(cls)) continue;
      seen.add(cls);
      const base = Reflect.getMetadata(PATH_METADATA, cls) as string | string[] | undefined;
      const bases = Array.isArray(base) ? base : [base ?? ''];
      const proto = cls.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const fn = proto[name];
        if (name === 'constructor' || typeof fn !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, fn) as string | string[] | undefined;
        const verb = Reflect.getMetadata(METHOD_METADATA, fn) as number | undefined;
        if (sub === undefined || verb === undefined) continue;
        const permission = Reflect.getMetadata('permission', fn) as string | string[] | undefined;
        for (const b of bases) {
          for (const s of Array.isArray(sub) ? sub : [sub]) {
            out.push({
              verb: VERBS[verb], path: join(b, s), controller: cls.name, handler: name,
              isPublic: !!Reflect.getMetadata('isPublic', fn), signedIn: !!Reflect.getMetadata('signedIn', fn),
              rightInService: (Reflect.getMetadata('rightInService', fn) as string | undefined) ?? null,
              permission: Array.isArray(permission) ? permission : permission ? [permission] : [],
            });
          }
        }
      }
    }
  }
  return out;
};

/** A route's path with its parameters filled: `fill(':id')` for each, or one value for all */
export const fillPath = (path: string, value: string | ((param: string) => string)) => path.replace(/:([A-Za-z_]+)/g, (_, p: string) => encodeURIComponent(typeof value === 'string' ? value : value(p)));

export const isReadRight = (p: string) => /_(read|pick)$/.test(p) || p === 'audit_read' || p === 'deletelogs_read';

/** Every right of the catalogue that only reads */
export const READ_RIGHTS = RIGHTS.map((r) => r.key).filter(isReadRight);

/**
 * The buying setup (tenant acme, test/fixtures/purchasing.ts) and, for the attacks:
 *   acme  zero (signed in, no right), reader (every read right), root (Super Admin)
 *   bravo another company with its own plant, store, paper item, supplier and an MR; root (Super Admin), nita (buyer)
 */
export const attackSetup = async (app: INestApplication, owner: Pool, http: () => supertest.Agent) => {
  const s = await buyingSetup(app, owner, http);
  const db = app.get(DbService);
  const hash = await bcrypt.hash('pw', 4);
  const login = async (userName: string, company: string) => {
    const res = await http().post('/admin/auth/login').send({ userName, password: 'pw', company });
    if (!res.body.accessToken) throw new Error(`login ${company}/${userName}: ${JSON.stringify(res.body)}`);
    return { access: res.body.accessToken as string, refresh: res.body.refreshToken as string };
  };
  const addUser = async (tenantId: string, userName: string, role: { name: string; permissions: string[]; allRights?: boolean } | null, plantId: string | null) => {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash, email) values ($1, $2, $2, $3, $4) returning id`,
      [tenantId, userName, hash, `patelaryan2707+${userName}@gmail.com`])).rows;
    if (role) {
      const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions, all_rights) values ($1, $2, $3, $4) returning id`, [tenantId, role.name, role.permissions, !!role.allRights])).rows;
      if (role.allRights) await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, id, roleId]);
      else await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    }
    return id as string;
  };
  const acme = s.t;
  const ids = {
    zero: await addUser(acme.tenantId, 'zero', null, null),
    reader: await addUser(acme.tenantId, 'reader', { name: 'Reader', permissions: READ_RIGHTS }, acme.ahd),
    root: await addUser(acme.tenantId, 'root', { name: 'Super Admin', permissions: [], allRights: true }, null),
  };
  const tokens = { zero: await login('zero', 'acme'), reader: await login('reader', 'acme'), root: await login('root', 'acme') };

  const [{ id: bravoId }] = (await owner.query(`insert into tenants (code, name) values ('bravo', 'Bravo') returning id`)).rows;
  const bravo = await db.inContext({ tenantId: bravoId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'BRV', name: 'Bravo Boxes', legalName: 'Bravo Boxes Pvt Ltd', gstin: gstin('24AAACB5678B1Z') });
    const plant = await org.createPlant(ctx, { companyId: c.id, code: 'SRT', name: 'Surat' });
    const store = await org.createStorageLocation(ctx, { plantId: plant.id, code: 'STORE', name: 'Bravo store' });
    const paper = (await app.get(ItemsService).create(ctx, { itemType: 'paper', hsnCode: '4810', gstRate: 12, attributes: { quality: 'Duplex', gsm: 350, mill: 'JK', widthIn: 20, lengthIn: 30 } })).id;
    const supplier = (await app.get(SuppliersService).create(ctx, { name: 'Bravo Paper Co', gstin: gstin('24AABCB9999C1Z'), city: 'Surat', itemTypes: ['paper'] })).id;
    return { tenantId: bravoId as string, companyId: c.id, plant: plant.id, store: store.id, paper, supplier };
  });
  const bravoIds = {
    root: await addUser(bravoId, 'root', { name: 'Super Admin', permissions: [], allRights: true }, null),
    nita: await addUser(bravoId, 'nita', { name: 'Buyer', permissions: ['materialRequisition_create', 'materialRequisition_read', 'materialRequisition_update', 'rfq_create', 'rfq_read', 'purchaseOrder_read'] }, bravo.plant),
  };
  const bravoTokens = { root: await login('root', 'bravo'), nita: await login('nita', 'bravo') };
  const bravoMr = await db.inContext({ tenantId: bravoId, userId: bravoIds.nita }, async (ctx) => {
    const jobId = randomUUID();
    await app.get(DocumentService).register(ctx, { id: jobId, docType: 'TJOB', companyId: bravo.companyId, plantId: bravo.plant });
    return app.get(MrService).create(ctx, { mrType: 'job', plantId: bravo.plant, jobDocId: jobId, lines: [{ itemId: bravo.paper, quantity: 1000 }] });
  });
  return {
    ...s,
    acme: { ...acme, extra: ids, tokens },
    bravo: { ...bravo, users: bravoIds, tokens: bravoTokens, mr: bravoMr },
    login,
  };
};

export type AttackSetup = Awaited<ReturnType<typeof attackSetup>>;

/** The status and message of an answer, for one-line expectations */
export const said = (res: supertest.Response) => [res.status, res.body?.message];
