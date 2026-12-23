/**
 * The browser tests' order and production seeds on the platform (phase S3), the current app's control endpoints
 * (main:backend/scripts/e2e-server.js) through the platform's own services, in the seeded tenant, as its Super Admin:
 *
 *   POST /seed-order-masters → { client: { id, name }, product: { id, name }, box, artCard, email, p186, millA: { id, name }, millB }
 *        the masters a sales order needs: client Mehta Pharma Pvt Ltd (office in Ahmedabad), its product Paracetamol
 *        500 mg Carton (category Box, 300 GSM), paper type Art Card (allowed for Box), the order mode EMail (the
 *        standard one), the paper Art Card - 300 GSM - ITC 23 x 36, CMYK process inks (in the master, not set as production.process_inks: the Job Card's MR asks its paper alone, as the current app's seed)
 *        and Pantone 186 C, the lamination Gloss Thermal and the pesting Side+Bottom, two paper suppliers (Mill One Papers, Mill Two Papers); made once, found again after
 *   POST /seed-job-card { sheets? } → { id, jobCardNo }
 *        a real Job Card through the order flow: an order of `sheets` (default 1000) → its SOB (front CMYK) → its
 *        ArtWork approved by us (NVZ No, a design image) → a Job Sheet on the Art Card paper (UPS 1, no wastage, cut 1:
 *        the card's paper sheets are `sheets`) → complete → the card, numbered JC-E2E-<n> as the current app's
 *   POST /seed-floor-job { sheets? } → { id, jobCardNo, press, otherPress, productId }
 *        an open card ready to release: two presses and a finishing bench, a
 *        routing of five steps, the Job Sheet on the first press, its plate done, its MR approved, its paper in stock
 *   POST /set-machine-status { name, status }: a machine taken out of use or back
 *   POST /job-in-process { id, paper? }: a floor job submitted (Send for material issue) and its draft issue issued with
 *        `paper` sheets of its paper (Confirm Issue), its other lines as drafted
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
    cards: get('./dist/modules/production/job-card.service.js', 'JobCardService'),
    machines: get('./dist/modules/masters/machines.service.js', 'MachinesService'),
    routings: get('./dist/modules/masters/routings.service.js', 'RoutingsService'),
    steps: get('./dist/modules/process-steps/process-steps.service.js', 'ProcessStepsService'),
    mrs: get('./dist/modules/stock/mr.service.js', 'MrService'),
    ledger: get('./dist/modules/stock/stock-ledger.service.js', 'StockLedgerService'),
    docs: get('./dist/core/documents/documents.service.js', 'DocumentService'),
    opTypes: get('./dist/modules/masters/operation-types.service.js', 'OperationTypesService'),
    jobs: get('./dist/modules/manufacturing/production-job.service.js', 'ProductionJobService'),
    issues: get('./dist/modules/stock/material-issue.service.js', 'MaterialIssueService'),
  };
  const L = legacyId;
  const named = (list, name) => list.data.find((r) => String(r.name).trim().toLowerCase() === name.toLowerCase());
  const found = async (service, ctx, name, query = {}) => named(await service.list(ctx, { q: name, status: 'all', limit: '200', ...query }), name);
  let cards = 0;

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

  return {
    'POST /seed-order-masters': async () => asAdmin(async (ctx) => {
      const m = await masters(ctx);
      return {
        client: { id: L(m.client.id), name: m.client.name }, product: { id: L(m.product.id), name: m.product.name }, box: L(m.box.id), artCard: L(m.artCard.id),
        email: L(m.email.id), p186: L(m.p186.id), millA: { id: L(m.millA.id), name: m.millA.name }, millB: { id: L(m.millB.id), name: m.millB.name },
      };
    }),
    'POST /seed-job-card': async ({ sheets, dieCut } = {}) => asAdmin(async (ctx, who) => {
      const m = await masters(ctx);
      const quantity = Number(sheets) || 1000;
      const plants = await ctx.tx.execute(requirePlatform('drizzle-orm').sql`select id from plants order by code limit 1`);
      const plantId = plants.rows[0].id;
      const [order] = await svc.orders.create(ctx, { plantId, orderModeId: m.email.id, clientId: m.client.id, productId: m.product.id, paperTypeId: m.artCard.id, quantity, artworkNumber: `AW-E2E-${cards + 1}` });
      const { sob } = await svc.flow.completeOrder(ctx, order.id);
      await svc.sobs.update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [] }, ...(dieCut ? { dieCut: true } : {}) });
      await svc.flow.completeSob(ctx, sob.id);
      const aw = await svc.artworks.openOfSob(ctx, sob.id);
      await svc.artworks.update(ctx, aw.id, { nvz: ['No'] });
      await svc.artworks.approveInternal(ctx, aw.id, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/e2e-artwork.jpg', note: 'Approved for the browser tests' });
      const sheet = await svc.sheets.create(ctx, {
        plantId, paperItemId: m.paper.id, paperCut: 1, wastage: 0, jobSize: '23 x 36', frontImageUrl: 'https://res.cloudinary.com/demo/image/upload/e2e-front.jpg',
        rows: [{ artworkId: aw.id, ups: 1, productionQty: quantity }],
      });
      await svc.sheets.complete(ctx, sheet.id, { withoutPdfReason: 'E2E seed: no imposed PDF, inks at 1 Kg a colour' });
      cards += 1;
      const card = await svc.cards.generate(ctx, { jobSheetId: sheet.id, number: `JC-E2E-${cards}` });
      void who;
      return { id: L(card.id), jobCardNo: card.number, sheetId: L(sheet.id) };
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
    'POST /seed-floor-job': async ({ sheets, noPress, floorGlue, noFloorSupply } = {}) => asAdmin(async (ctx, who) => {
      const { sql } = requirePlatform('drizzle-orm');
      const m = await masters(ctx);
      const quantity = Number(sheets) || 1000;
      const [{ id: plantId }] = (await ctx.tx.execute(sql`select id from plants order by code limit 1`)).rows;
      const [{ id: storageLocationId }] = (await ctx.tx.execute(sql`select id from storage_locations where plant_id = ${plantId} and kind = 'store' order by code limit 1`)).rows;
      const press = await svc.machines.create(ctx, { name: 'Heidelberg E2E', machineType: 'Printing', operationKinds: ['printing'], maxColours: 6, speedPerHour: 8000, makeReadyMinutes: 30 });
      const otherPress = await svc.machines.create(ctx, { name: 'Komori E2E', machineType: 'Printing', operationKinds: ['printing'], maxColours: 6, speedPerHour: 4000, makeReadyMinutes: 60 });
      const bench = await svc.machines.create(ctx, { name: 'Finishing Bench E2E', machineType: 'Finishing', operationKinds: ['guillotine', 'pasting', 'folding', 'packing'], speedPerHour: 6000, makeReadyMinutes: 10 });
      const step = (operation) => ({ operation, workCentreId: bench.id, required: true });
      // Its routing always pastes: the glue is typed on its Job Card (owner 2026-11-17), 2.5 Kg per 1,000 pieces
      // floorGlue (owner 2026-11-23): the glue a Floor item, kept on the Production Floor, used at its step (in the store only, at first)
      const glue = await svc.items.create(ctx, { itemType: 'other', name: `Carton Glue E2E ${Date.now() % 100000}`, stockUom: 'Kg', ...(floorGlue ? { stockSection: 'floor' } : {}) });
      if (floorGlue) {
        const [floor] = (await ctx.tx.execute(sql`select id from storage_locations where plant_id = ${plantId} and kind = 'production' limit 1`)).rows;
        if (!floor) await svc.org.createStorageLocation(ctx, { plantId, code: 'FLOOR', name: 'Production Floor (floor stock)', kind: 'production' });
      }
      // noFloorSupply: sending the job to production asks the store for nothing (the spec asks by hand)
      await svc.settings.set(ctx, 'manufacturing.floor_supply_on_submit', !noFloorSupply);
      // This factory keeps its glue as Other: its Process Master says pasting needs Other (owner 2026-11-19, a setting)
      await svc.opTypes.setNeeds(ctx, 'pasting', { materials: ['other'] });
      await svc.ledger.post(ctx, { lines: [{ movementType: 'opening', itemId: glue.id, storageLocationId, quantity: 100, rate: 1 }] });
      await svc.routings.create(ctx, who, { categoryId: m.box.id, plantId, steps: [{ operation: 'printing' }, step('guillotine'), step('pasting'), step('folding'), step('packing')] });
      const [order] = await svc.orders.create(ctx, { plantId, orderModeId: m.email.id, clientId: m.client.id, productId: m.product.id, paperTypeId: m.artCard.id, quantity, artworkNumber: `AWF-${Date.now() % 100000000}` });
      const { sob } = await svc.flow.completeOrder(ctx, order.id);
      await svc.sobs.update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [] } });
      await svc.flow.completeSob(ctx, sob.id);
      const aw = await svc.artworks.openOfSob(ctx, sob.id);
      await svc.artworks.update(ctx, aw.id, { nvz: ['No'] });
      await svc.artworks.approveInternal(ctx, aw.id, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/e2e-artwork.jpg', note: 'Approved for the browser tests' });
      const sheet = await svc.sheets.create(ctx, {
        plantId, paperItemId: m.paper.id, paperCut: 1, wastage: 0, jobSize: '23 x 36', machineId: noPress ? undefined : press.id, frontImageUrl: 'https://res.cloudinary.com/demo/image/upload/e2e-front.jpg',
        rows: [{ artworkId: aw.id, ups: 1, productionQty: quantity }],
      });
      await svc.sheets.complete(ctx, sheet.id, { withoutPdfReason: 'E2E seed: no imposed PDF, inks at 1 Kg a colour' });
      cards += 1;
      const card = await svc.cards.generate(ctx, { jobSheetId: sheet.id, number: `JC-E2E-${cards}` });
      await svc.cards.addMaterial(ctx, card.id, { itemId: glue.id, quantity: Math.ceil(quantity * 2.5) / 1000, remark: 'Pasting' });
      const plate = await svc.steps.makeFromSheet(ctx, { jobSheetId: sheet.id, kind: 'printing_plate' });
      await ctx.tx.execute(sql`update documents set status = 'done' where id = ${plate.steps[0].id}`);
      // The job's demand: made with the card and approved, it holds the stock as it comes. With its MR made from Material
      // Planning: made by the Job Card's Create MR (production.demand_on_button on) it has none yet: the spec makes it
      await svc.cards.demandOf(ctx, card.id).catch((e) => { if (!/has no MR yet/.test(e?.message || '')) throw e; });
      await svc.ledger.post(ctx, { lines: [{ movementType: 'opening', itemId: m.paper.id, storageLocationId, quantity: quantity * 2, rate: 1 }] });
      return { id: L(card.id), jobCardNo: card.number, press: L(press.id), otherPress: L(otherPress.id), productId: L(m.product.id) };
    }),
    // A job taken to the stage a spec works from, through its real status moves (submitted: material goes to it, F3;
    // backend/docs/manufacturing-erp-flow.md)
    'POST /job-card-stage': async ({ id, stage }) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id: uuid }] = (await ctx.tx.execute(sql`select id from job_cards where replace(id::text, '-', '') like ${`${id}%`}`)).rows;
      // submitted: as Submit to Production leaves it (its check and Operation Cards are F2's own tests)
      const route = { submitted: ['submit'] }[stage];
      if (!route) throw new Error(`No stage ${stage}`);
      for (const action of route) await svc.docs.transition(ctx, { id: uuid, action }); // eslint-disable-line no-await-in-loop
      return { ok: true };
    }),
    // A floor job sent for material issue and its paper issued (`paper` sheets; the rest of its draft issue as made),
    // as Send for material issue and Issue Material › Confirm Issue do: for the specs about what comes after (owner
    // 2026-12-22: the screens of those two steps are tested once, in production-jobs.spec.js, not in every spec)
    'POST /job-in-process': async ({ id, paper }) => asAdmin(async (ctx, who) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id: uuid }] = (await ctx.tx.execute(sql`select id from job_cards where replace(id::text, '-', '') like ${`${id}%`}`)).rows;
      await svc.jobs.submit(ctx, uuid, { reason: 'the client takes what comes' });
      const [draft] = (await ctx.tx.execute(sql`select mi.id from material_issues mi join material_requisitions m on m.id = mi.mr_id join documents d on d.id = mi.id
        where m.job_doc_id = ${uuid} and d.status = 'draft' order by d.created_at limit 1`)).rows;
      if (!draft) throw new Error('The job has no draft Material Issue after Send for material issue');
      const slip = await svc.issues.get(ctx, draft.id);
      const lines = slip.lines.map((l) => ({ mrLineId: l.mrLineId, quantity: paper && l.itemType === 'paper' ? Number(paper) : l.quantity }));
      await svc.issues.update(ctx, draft.id, { mrId: slip.mrId, issuedTo: who.userId, lines }, who);
      await svc.issues.issue(ctx, draft.id, who);
      return { issueId: L(draft.id) };
    }),
    // An Operation Card's step done outside (job work): a job worker and its outside work centre, the card put on it
    'POST /make-outside': async ({ opcId }) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id }] = (await ctx.tx.execute(sql`select id from operation_cards where replace(id::text, '-', '') like ${`${opcId}%`}`)).rows;
      const [{ operation }] = (await ctx.tx.execute(sql`select operation from operation_cards where id = ${id}`)).rows;
      const n = Date.now() % 100000;
      const worker = await svc.suppliers.create(ctx, { name: `Shree Job Works E2E ${n}`, gstRegistrationType: 'unregistered', roles: ['job_work'] });
      const centre = await svc.machines.create(ctx, { name: `Shree Job Works E2E ${n} (job work)`, machineType: 'Job work', supplierId: worker.id, operationKinds: [operation] });
      await ctx.tx.execute(sql`update operation_cards set outside = true, supplier_id = ${worker.id}, machine_id = ${centre.id} where id = ${id}`);
      return { supplierName: worker.name };
    }),
    'POST /set-machine-status': async ({ name, status }) => asAdmin(async (ctx) => {
      const { sql } = requirePlatform('drizzle-orm');
      const [{ id }] = (await ctx.tx.execute(sql`select id from machines where name = ${name}`)).rows;
      await svc.machines.setStatus(ctx, id, status, 'For the browser test');
      return { ok: true };
    }),
  };
};
