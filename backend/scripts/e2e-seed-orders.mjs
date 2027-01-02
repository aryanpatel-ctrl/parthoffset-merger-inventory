/**
 * The browser tests' order and production seeds on the platform (phase S3), the current app's control endpoints
 * (main:backend/scripts/e2e-server.js) through the platform's own services, in the seeded tenant, as its Super Admin:
 *
 *   POST /seed-order-masters → { client: { id, name }, product: { id, name }, box, artCard, email, p186, millA: { id, name }, millB }
 *        the masters a sales order needs: client Mehta Pharma Pvt Ltd (office in Ahmedabad), its product Paracetamol
 *        500 mg Carton (category Box, 300 GSM), paper type Art Card (allowed for Box), the order mode EMail (the
 *        standard one), the paper Art Card - 300 GSM - ITC 23 x 36, CMYK process inks (in the master, not set as production.process_inks)
 *        and Pantone 186 C, the lamination Gloss Thermal and the pesting Side+Bottom, two paper suppliers (Mill One Papers, Mill Two Papers); made once, found again after
 *   POST /seed-job-sheet { sheets?, dieCut? } → { id, jobSheetNo }
 *        a complete Job Sheet through the order flow: an order of `sheets` (default 1000) → its SOB (front CMYK) → its
 *        ArtWork approved by us and locked → a Job Sheet on the Art Card paper (UPS 1, no wastage, cut 1: its paper
 *        sheets are `sheets`) → complete. Manufacturing after the Job Sheet is being built again (2026-12-24): no seed
 *        goes past it
 *   POST /seed-other-paper, POST /seed-incoming: a paper of the same Paper Type with stock; an open PO for an item
 *   POST /set-machine-status { name, status }: a machine taken out of use or back
 *
 * Every id answered is a 24-hex legacy id (src/compat/compat-ids.ts). Only the owner's email addresses.
 */
export const orderSeeds = ({ requirePlatform, app, asAdmin, legacyId }) => {
  const get = (path, name) => app.get(requirePlatform(path)[name], { strict: false });
  const svc = {
    paperTypes: get('./dist/modules/masters/paper-types.service.js', 'PaperTypesService'),
    categories: get('./dist/modules/masters/categories.service.js', 'CategoriesService'),
    orderModes: get('./dist/modules/masters/order-modes.service.js', 'OrderModesService'),
    clients: get('./dist/modules/masters/clients.service.js', 'ClientsService'),
    products: get('./dist/modules/masters/products.service.js', 'ProductsService'),
    items: get('./dist/modules/masters/items.service.js', 'ItemsService'),
    suppliers: get('./dist/modules/masters/suppliers.service.js', 'SuppliersService'),
    options: get('./dist/modules/masters/process-options.service.js', 'ProcessOptionsService'),
    settings: get('./dist/core/settings/settings.service.js', 'SettingsService'),
    org: get('./dist/core/org/org.service.js', 'OrgService'),
    suppliers: get('./dist/modules/masters/suppliers.service.js', 'SuppliersService'),
    directPo: get('./dist/modules/purchasing/direct-po.service.js', 'DirectPoService'),
    pos: get('./dist/modules/purchasing/po.service.js', 'PoService'),
    orders: get('./dist/modules/sales/orders.service.js', 'OrdersService'),
    flow: get('./dist/modules/sales/order-flow.service.js', 'OrderFlowService'),
    sobs: get('./dist/modules/sales/sob.service.js', 'SobService'),
    artworks: get('./dist/modules/artwork/artwork.service.js', 'ArtworkService'),
    sheets: get('./dist/modules/production/job-sheet.service.js', 'JobSheetService'),
    machines: get('./dist/modules/masters/machines.service.js', 'MachinesService'),
    ledger: get('./dist/modules/stock/stock-ledger.service.js', 'StockLedgerService'),
    plans: get('./dist/modules/manufacturing/job-plan.service.js', 'JobPlanService'),
    wos: get('./dist/modules/manufacturing/work-order.service.js', 'WorkOrderService'),
  };
  const L = legacyId;
  const named = (list, name) => list.data.find((r) => String(r.name).trim().toLowerCase() === name.toLowerCase());
  const found = async (service, ctx, name, query = {}) => named(await service.list(ctx, { q: name, status: 'all', limit: '200', ...query }), name);
  let seeded = 0;

  /**
   * Approved and locked as a prepress lead would (Rev3 §01 steps 03-05): every prepress check done, approved by us, then
   * locked with a link to the client's approval; the Job Sheet completes only on a locked ArtWork
   */
  const approveAndLock = async (ctx, id) => {
    const { checks } = await svc.artworks.prepress(ctx, id);
    await svc.artworks.setChecks(ctx, id, { checks: Object.fromEntries(checks.map((c) => [c.key, true])) });
    await svc.artworks.approveInternal(ctx, id, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/e2e-artwork.jpg', note: 'Approved for the browser tests' });
    await svc.artworks.lock(ctx, id, { evidence: 'https://mail.example/e2e-client-approval', note: 'Seeded for the browser tests' });
  };

  /** The masters, once per seeded database (found by name after) */
  const masters = (ctx) => (async () => {
    const artCard = (await found(svc.paperTypes, ctx, 'Art Card')) ?? await svc.paperTypes.create(ctx, { name: 'Art Card' });
    // A box's Process Selection (owner 2026-11-21: set on the category, never read from its name)
    const box = (await found(svc.categories, ctx, 'Box')) ?? await svc.categories.create(ctx, { name: 'Box', paperTypeIds: [artCard.id], processForm: 'box' });
    const email = (await found(svc.orderModes, ctx, 'EMail')) ?? await svc.orderModes.create(ctx, { name: 'EMail' });
    const client = (await found(svc.clients, ctx, 'Mehta Pharma Pvt Ltd')) ?? await svc.clients.create(ctx, {
      name: 'Mehta Pharma Pvt Ltd', email: 'patelaryan2707+mehta-pharma@gmail.com',
      addresses: [{ kind: 'office', address: 'Mehta Pharma, Ahmedabad', country: 'India', state: 'Gujarat', city: 'Ahmedabad', district: 'Ahmedabad', pincode: '380001' }],
    });
    const product = (await found(svc.products, ctx, 'Paracetamol 500 mg Carton')) ?? await svc.products.create(ctx, {
      name: 'Paracetamol 500 mg Carton', categoryId: box.id, clientId: client.id, gsm: 300, size: '125 x 60 x 70', rate: 2.5,
    });
    const papers = await svc.items.list(ctx, { type: 'paper', q: 'Art Card', status: 'all', limit: '200' });
    const paper = papers.data.find((p) => /300 GSM/.test(p.name) && /ITC/.test(p.name))
      ?? await svc.items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } });
    const ink = async (name) => {
      const list = await svc.items.list(ctx, { type: 'ink', q: name, status: 'all', limit: '200' });
      return named(list, name) ?? await svc.items.create(ctx, { itemType: 'ink', name });
    };
    const [c, m, y, k] = [await ink('Process Cyan'), await ink('Process Magenta'), await ink('Process Yellow'), await ink('Process Black')];
    // No process inks set (S5c): the seeded Job Card's MR asks its paper alone, as the current app's seeded Job Card
    // (paper only; the forward-back ladder and the journeys decide that one line). The inks stay in the master
    void [c, m, y, k];
    const p186 = await ink('Pantone 186 C');
    const mill = async (name, tag) => (await found(svc.suppliers, ctx, name)) ?? await svc.suppliers.create(ctx, {
      name, gstRegistrationType: 'unregistered', country: 'India', state: 'Gujarat', city: 'Ahmedabad', phone: '9876543210',
      email: `patelaryan2707+${tag}@gmail.com`, itemTypes: ['paper'],
    });
    // The lamination the SOB names (the current app keeps its name; the platform its production option)
    for (const [kind, name, role] of [['lamination', 'Gloss Thermal', 'finish'], ['pesting', 'Side+Bottom', null]]) {
      if (!(await found(svc.options, ctx, name, { kind }))) await svc.options.create(ctx, { kind, name, role }); // eslint-disable-line no-await-in-loop
    }
    const millA = await mill('Mill One Papers', 'mill-one');
    const millB = await mill('Mill Two Papers', 'mill-two');
    return { artCard, box, email, client, product, paper, p186, millA, millB };
  })();

  /** A complete Job Sheet of `quantity` sheets, from its order to the sheet */
  const jobSheet = async (ctx, { sheets, dieCut } = {}) => {
    const m = await masters(ctx);
    const quantity = Number(sheets) || 1000;
    const plants = await ctx.tx.execute(requirePlatform('drizzle-orm').sql`select id from plants order by code limit 1`);
    const plantId = plants.rows[0].id;
    const [order] = await svc.orders.create(ctx, { plantId, orderModeId: m.email.id, clientId: m.client.id, productId: m.product.id, paperTypeId: m.artCard.id, quantity, artworkNumber: `AW-E2E-${seeded + 1}` });
    const { sob } = await svc.flow.completeOrder(ctx, order.id);
    await svc.sobs.update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [] }, ...(dieCut ? { dieCut: true } : {}) });
    await svc.flow.completeSob(ctx, sob.id);
    const aw = await svc.artworks.openOfSob(ctx, sob.id);
    await svc.artworks.update(ctx, aw.id, { nvz: ['No'] });
    await approveAndLock(ctx, aw.id);
    const sheet = await svc.sheets.create(ctx, {
      plantId, paperItemId: m.paper.id, paperCut: 1, wastage: 0, jobSize: '23 x 36', frontImageUrl: 'https://res.cloudinary.com/demo/image/upload/e2e-front.jpg',
      rows: [{ artworkId: aw.id, ups: 1, productionQty: quantity }],
    });
    await svc.sheets.complete(ctx, sheet.id, { withoutPdfReason: 'E2E seed: no imposed PDF, inks at 1 Kg a colour' });
    seeded += 1;
    return svc.sheets.get(ctx, sheet.id);
  };

  return {
    'POST /seed-order-masters': async () => asAdmin(async (ctx) => {
      const m = await masters(ctx);
      return {
        client: { id: L(m.client.id), name: m.client.name }, product: { id: L(m.product.id), name: m.product.name }, box: L(m.box.id), artCard: L(m.artCard.id), paper: { id: L(m.paper.id), name: m.paper.name },
        email: L(m.email.id), p186: L(m.p186.id), millA: { id: L(m.millA.id), name: m.millA.name }, millB: { id: L(m.millB.id), name: m.millB.name },
      };
    }),
    'POST /seed-job-sheet': async (body) => asAdmin(async (ctx) => {
      const done = await jobSheet(ctx, body);
      return { id: L(done.id), jobSheetNo: done.number };
    }),
    // A paper of the same Paper Type as the given one, bigger, with stock in the main plant's store (owner 2026-11-23:
    // Review › Stock ▸ lists the other papers of a line's Paper Type); the given paper gets a Paper Type when it has none
    'POST /seed-other-paper': async ({ itemId, quantity = 600 } = {}) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id }] = (await ctx.tx.execute(sql`select id from items where replace(id::text, '-', '') like ${`${itemId}%`}`)).rows;
      const [item] = (await ctx.tx.execute(sql`select attributes, paper_type_id from items where id = ${id}`)).rows;
      let typeId = item.paper_type_id;
      if (!typeId) {
        typeId = (await ctx.tx.execute(sql`select id from paper_types order by created_at limit 1`)).rows[0].id;
        await ctx.tx.execute(sql`update items set paper_type_id = ${String(typeId)}::uuid where id = ${id}`);
      }
      const a = item.attributes || {};
      const other = await svc.items.create(ctx, { itemType: 'paper', attributes: { quality: a.quality || 'Art Card', gsm: a.gsm || 300, mill: 'E2E Mill', widthIn: (Number(a.widthIn) || 23) + 2, lengthIn: (Number(a.lengthIn) || 36) + 2 }, paperTypeId: String(typeId) });
      const [{ id: plantId }] = (await ctx.tx.execute(sql`select id from plants order by code limit 1`)).rows;
      const [{ id: storageLocationId }] = (await ctx.tx.execute(sql`select id from storage_locations where plant_id = ${plantId} and kind = 'store' order by code limit 1`)).rows;
      await svc.ledger.post(ctx, { lines: [{ movementType: 'opening', itemId: other.id, storageLocationId, quantity, rate: 1 }] });
      return { id: L(other.id), name: other.name };
    }),
    // An MR made for stock turned into a job's own (its job: a Job Sheet), as Review sees it: only a job's MR chooses
    // stock and another paper (owner 2027-01-01: who signs for another paper)
    'POST /mr-for-job': async ({ mrId } = {}) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const sheet = await jobSheet(ctx, {});
      await ctx.tx.execute(sql`update material_requisitions set mr_type = 'job', job_doc_id = ${sheet.id}::uuid, purpose_reason_id = null where replace(id::text, '-', '') like ${`${mrId}%`}`);
      return { ok: true };
    }),
    // Another plant with its own store
    'POST /seed-plant': async ({ name = 'Second plant' } = {}) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id: companyId }] = (await ctx.tx.execute(sql`select id from companies order by created_at limit 1`)).rows;
      const plant = await svc.org.createPlant(ctx, { companyId, code: 'P2', name });
      const store = await svc.org.createStorageLocation(ctx, { plantId: plant.id, code: 'P2S', name: `${name} store`, kind: 'store' });
      return { id: L(plant.id), name, store: store.name };
    }),
    // An open PO for an item, due in so many days, promised to an MR line (none: free, bought for stock), sent to the
    // supplier (owner 2026-11-23: Review › Stock ▸ "Coming in")
    'POST /seed-incoming': async ({ itemId, mrLineId = null, quantity = 500, days = 3 } = {}) => asAdmin(async (ctx, who) => {
      const { sql } = requirePlatform('drizzle-orm');
      const idOf = async (table, v) => (await ctx.tx.execute(sql`select id from ${sql.raw(table)} where replace(id::text, '-', '') like ${`${v}%`}`)).rows[0]?.id;
      const item = await idOf('items', itemId);
      const line = mrLineId ? await idOf('mr_lines', mrLineId) : null;
      const [{ id: plantId }] = (await ctx.tx.execute(sql`select id from plants order by code limit 1`)).rows;
      const [{ time_zone: tz }] = (await ctx.tx.execute(sql`select c.time_zone from companies c join plants p on p.company_id = c.id where p.id = ${plantId}`)).rows;
      const today = new Date().toLocaleDateString('en-CA', { timeZone: tz });
      const due = new Date(Date.parse(`${today}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
      const [had] = (await ctx.tx.execute(sql`select id from suppliers where name = 'E2E Incoming Supplier' limit 1`)).rows;
      const supplierId = had?.id ?? (await svc.suppliers.create(ctx, { name: 'E2E Incoming Supplier', gstRegistrationType: 'unregistered', country: 'India', state: 'Gujarat', city: 'Ahmedabad', itemTypes: ['paper', 'ink', 'films', 'packing', 'other'] })).id;
      const draft = await svc.directPo.create(ctx, undefined, { supplierId, plantId, deliveryDate: due, modeOfTransport: 'road', lines: [{ itemId: item, quantity, rate: 4, gstPercent: 12 }] });
      if (line) await ctx.tx.execute(sql`update po_lines set mr_line_id = ${line} where po_id = ${draft.id}`);
      const po = await svc.pos.send(ctx, draft.id, 'manual', who);
      return { id: L(draft.id), number: po.number };
    }),
    'POST /set-machine-status': async ({ name, status }) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id }] = (await ctx.tx.execute(sql`select id from machines where name = ${name}`)).rows;
      await svc.machines.setStatus(ctx, id, status, 'For the browser test');
      return { ok: true };
    }),
  };
};
