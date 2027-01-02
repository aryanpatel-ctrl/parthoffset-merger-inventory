/**
 * Every route of every controller in src says who may call it, with exactly one of:
 *   @Public()                 no sign-in: login, password links, health, the public pages (the link is the key), Meta's
 *                             WhatsApp webhook (its verify token and signature are the key), test mode
 *   @RequirePermission(right) a right (several: any one), then checked by the service for the record's company / plant
 *   @SignedIn()               any signed-in user, no right (the current app's 'authenticated'): your own account, your
 *                             own inboxes, the organisation structure
 *   @RightInService('…')      the right depends on the record (a kind's, a document type's, an approval step's), so
 *                             the service or the controller's helper checks the right the marker describes
 * The code is read (the TypeScript parser), so a new route without one, or a new controller, fails here. The current
 * app's audit and report routes had no check at all; these never do. The routes without a named right are listed
 * here one by one: adding one is a decision, not an accident.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';

const SRC = path.resolve(__dirname, '..', '..', 'src');
const HTTP = /^(Get|Post|Put|Patch|Delete|All|Head|Options)\(/;
const MARKER = /^(Public|RequirePermission|SignedIn|RightInService)\(/;

type Route = { file: string; controller: string; route: string; method: string; access: string[] };

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));

const decoratorsOf = (node: ts.Node, sf: ts.SourceFile) => (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []).map((d) => d.expression.getText(sf));

/** Every class marked @Controller in src (in whatever file), with its path, its own markers and its routes */
const controllers = walk(SRC).flatMap((file) => {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: { file: string; name: string; path: string; markers: string[]; routes: Route[] }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isClassDeclaration(node)) {
      const decorators = decoratorsOf(node, sf);
      // A compat controller (src/compat/compat-http.ts) is a controller at /compat/admin/<its path>
      const controller = decorators.find((d) => d.startsWith('Controller(') || d.startsWith('CompatController('));
      if (controller) {
        const rel = path.relative(SRC, file);
        const own = controller.replace(/^(Compat)?Controller\(|\)$/g, '').replace(/['"`]/g, '');
        const at = controller.startsWith('Compat') ? `/compat/admin${own ? `/${own}` : ''}` : `/${own}`;
        const routes = node.members.filter(ts.isMethodDeclaration).flatMap((m) => {
          const ds = decoratorsOf(m, sf);
          const route = ds.find((d) => HTTP.test(d));
          return route ? [{ file: rel, controller: at, route, method: m.name.getText(sf), access: ds.filter((d) => MARKER.test(d)) }] : [];
        });
        out.push({ file: rel, name: node.name?.text ?? '?', path: at, markers: decorators.filter((d) => MARKER.test(d)), routes });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
});
const routes = controllers.flatMap((c) => c.routes);
const routesOf = (file: string) => routes.filter((r) => r.file === file);
/** "SignedIn() /admin Get('org/structure')": the marker without its words, the controller's path, the route */
const named = (r: Route) => `${(r.access[0] ?? 'none').replace(/\(.*$/s, '()')} ${r.controller} ${r.route}`;
const byMarker = (marker: string) => routes.filter((r) => r.access[0]?.startsWith(`${marker}(`)).map(named).sort();

describe('who may call each route', () => {
  test('every controller in src is read, with its routes', () => {
    const files = controllers.map((c) => c.file);
    for (const f of ['modules/auth/auth.controller.ts', 'core/core.controller.ts', 'core/workflow/workflow.controller.ts', 'integration/files/files.controller.ts',
      'modules/masters/production-masters.controller.ts', 'modules/process-steps/process-steps.controller.ts', 'modules/test-mode/test-mode.controller.ts']) expect(files).toContain(f);
    // Every *.controller.ts file holds a controller (none skipped by the reading above)
    const controllerFiles = walk(SRC).filter((f) => f.endsWith('.controller.ts')).map((f) => path.relative(SRC, f));
    expect(controllerFiles.filter((f) => !files.includes(f))).toEqual([]);
    expect(controllers.length).toBeGreaterThan(40);
    expect(routes.length).toBeGreaterThan(300);
    expect(routes.find((r) => r.method === 'changes' && r.file.endsWith('audit.controller.ts'))?.access).toEqual(['RequirePermission(DELETELOGS_READ)']);
  });

  test('no two routes answer the same method and path (the first registered would win silently)', () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const r of routes) {
      const verb = r.route.replace(/\(.*$/s, '').toUpperCase();
      const subs = [...r.route.matchAll(/['"`]([^'"`]*)['"`]/g)].map((m) => m[1]);
      for (const sub of subs.length ? subs : ['']) {
        const full = `${verb} ${`/${r.controller}/${sub}`.replace(/\/+/g, '/').replace(/\/$/, '').replace(/:[^/]+/g, ':p')}`;
        const where = `${r.file} ${r.method}`;
        if (seen.has(full)) twice.push(`${full}: ${seen.get(full)} and ${where}`);
        else seen.set(full, where);
      }
    }
    expect(twice).toEqual([]);
  });

  test('no marker on a controller class: the guard would read it for every route, so each route says it itself', () => {
    expect(controllers.filter((c) => c.markers.length).map((c) => `${c.file} ${c.name}: ${c.markers.join(', ')}`)).toEqual([]);
  });

  test('every route has exactly one of @Public(), @RequirePermission(), @SignedIn() or @RightInService()', () => {
    expect(routes.filter((r) => r.access.length !== 1).map((r) => `${r.file} ${r.route} ${r.method}: ${r.access.join(', ') || 'none'}`)).toEqual([]);
  });

  test('without sign-in: signing in and password links, health, the public pages (the link is the key), Meta\'s webhook (its signature is the key), test mode', () => {
    expect(byMarker('Public')).toEqual([
      "Public() / Get(['health', 'admin/health'])",
      "Public() /__test Get('allocation')", "Public() /__test Get('session')", "Public() /__test Post('job-card')", "Public() /__test Post('reset')",
      "Public() /admin/auth Post('first-time-change-password')", "Public() /admin/auth Post('forgot-password')", "Public() /admin/auth Post('login')",
      "Public() /admin/auth Post('refresh')", "Public() /admin/auth Post('reset-password')",
      "Public() /api/public/art-work Get(':company/:token')", "Public() /api/public/art-work Post(':company/:token/decision')",
      "Public() /api/public/operator Get(':company/:token')", "Public() /api/public/operator Get(':company/:token/picture/:key')", "Public() /api/public/operator Post(':company/:token/:action')",
      "Public() /api/public/process-step Get(':company/:token')", "Public() /api/public/process-step Post(':company/:token/response')",
      "Public() /api/public/purchase-order Get(':company/:token')", "Public() /api/public/purchase-order Get(':company/:token/pdf')",
      "Public() /api/public/supplier-quote Get(':company/:token')", "Public() /api/public/supplier-quote Post(':company/:token/decline')",
      "Public() /api/public/supplier-quote Post(':company/:token/extension-request')", "Public() /api/public/supplier-quote Post(':company/:token/quote')",
      "Public() /webhooks/whatsapp Get()", "Public() /webhooks/whatsapp Post()",
      // The current screens' sign-in, on the platform's (src/compat)
      "Public() /compat/admin/auth Post('first-time-change-password')", "Public() /compat/admin/auth Post('forgot-password')", "Public() /compat/admin/auth Post('login')",
      "Public() /compat/admin/auth Post('refresh')", "Public() /compat/admin/auth Post('reset-password')",
      // The client's ArtWork approval page and the vendor attachment link of the current screens (the link is the key; src/compat/orders)
      "Public() /compat/api/public Get('art-work/approval/:id')", "Public() /compat/api/public Post('art-work/approval/:id/submit')",
      "Public() /compat/api/public Get('art-work/raw/:fileId')", "Public() /compat/api/public Post('upload-feedback')",
      "Public() /compat/api/public Get('download-vendor-attachment/:modelName/:docId/:responseIndex')",
    ].sort());
    // Every route of a public page, and of a webhook, is public
    expect(routes.filter((r) => (r.controller.startsWith('/api/public') || r.controller.startsWith('/webhooks')) && r.access[0] !== 'Public()').map(named)).toEqual([]);
  });

  test("signed in, no right: your own account, your own inboxes (notifications, approvals waiting for you), the organisation structure, the forms' own settings", () => {
    expect(byMarker('SignedIn')).toEqual([
      "SignedIn() /admin Get('approvals/inbox')", "SignedIn() /admin Get('org/structure')",
      // The forms' own settings (FORM_SETTINGS, owner decision 2026-10-31), as the current app's GST, approval-rule and option lists
      "SignedIn() /admin Get('form-settings')", "SignedIn() /admin Get('form-settings/:key')",
      // The fixed list of operations (a code list like the units: the machines' and routings' forms, M0b)
      "SignedIn() /admin Get('operation-kinds')",
      "SignedIn() /admin/auth Delete('sessions/:id')", "SignedIn() /admin/auth Get('me')", "SignedIn() /admin/auth Get('sessions')",
      "SignedIn() /admin/auth Post('change-password')", "SignedIn() /admin/auth Post('logout')", "SignedIn() /admin/auth Post('logout-everywhere')",
      "SignedIn() /admin/notification Get('unread-count')", "SignedIn() /admin/notification Get()", "SignedIn() /admin/notification Patch(':id/read')",
      "SignedIn() /admin/notification Patch('read-all')",
      // The same through the current screens' paths (src/compat)
      "SignedIn() /compat/admin/auth Get('currentUser')", "SignedIn() /compat/admin/auth Post('logout')",
      "SignedIn() /compat/admin/notification Get()", "SignedIn() /compat/admin/notification Patch(':id/read')",
      "SignedIn() /compat/admin/notification Patch('read-all')",
      // Phase S2: the storage locations (the organisation structure), the inventory forms' settings (the form settings)
      // and whether WhatsApp is on (the send dialogs), as the platform's org/structure and form-settings
      "SignedIn() /compat/admin/inventory/locations Get('dropdown')", "SignedIn() /compat/admin/inventory/locations Get()",
      "SignedIn() /compat/admin/inventory/settings Get('approval-rules')", "SignedIn() /compat/admin/inventory/settings Get('company')", "SignedIn() /compat/admin/inventory/settings Get('enums')", "SignedIn() /compat/admin/inventory/settings Get('order-form')",
      "SignedIn() /compat/admin/inventory/settings Get('gst')", "SignedIn() /compat/admin/inventory/whatsapp Get('enabled')",
      // The Supplier, Client, RFQ and PO forms' Payment Terms box (0216): the active templates, the list settings/enums
      // already gives every form (they replaced its fixed payment terms)
      "SignedIn() /compat/admin/inventory/payment-terms-templates Get('options')",
      // The address forms' pincode lookup: the current app's 'not found' (the platform makes no outside calls)
      "SignedIn() /compat/admin Get('location/pincode/:pincode')",
      // The address forms' countries, India's states and the cities already used (system data, robustness check 2026-11-03)
      "SignedIn() /compat/admin Get('location/countries')", "SignedIn() /compat/admin Get('location/states/:country')",
      "SignedIn() /compat/admin Get('location/cities/:country/:state')",
      // S5b: a file uploaded before its record is saved (kept for its uploader for 24 hours; lead decision 2026-10-31)
      "SignedIn() /admin Post('files/staged')", "SignedIn() /compat/admin Post('upload')",
    ].sort());
  });

  test('a right that depends on the record, checked by the service: a kind\'s (options, tools, process steps), a document type\'s, an approval step\'s', () => {
    // The list and its Excel export: the kinds the user may read, each for its plants
    const steps = ['Get()', "Get('export')", "Get('counts')", "Get(':id')", "Get(':id/flow')", "Patch(':id')", 'Post()', "Post(':id/cancel')", "Post(':id/designer-action')", "Post(':id/discard-draft')", "Post(':id/done')",
      "Post(':id/make-new')", "Post(':id/register-tool')", "Post(':id/reinstate')", "Post(':id/reuse')", "Post(':id/send')"].map((r) => `RightInService() /admin/process-steps ${r}`);
    const options = ['Get()', "Get(':id')", "Patch(':id')", 'Post()', "Post(':id/status')"].map((r) => `RightInService() /admin/process-options ${r}`);
    const tools = ["Get('tools')", "Get('tools/:id')", "Patch('tools/:id')", "Post('tools')", "Post('tools/:id/status')"].map((r) => `RightInService() /admin ${r}`);
    const documents = ["Get('documents/:id/changes')", "Get('documents/:id/flow')", "Get('documents/:id/messages')", "Get('documents/:id/files')", "Post('documents/:id/files')",
      "Get('files/:fileId')", "Delete('files/:fileId')", "Get('approvals/document/:docId')", "Post('approvals/:requestId/decide')",
      // S5b: a staged upload attached when its document is saved
      "Post('documents/:id/files/staged/:fileId')",
      // Phase 1 (ERPNext plan): a document's timeline and its comments, with its history rights
      "Get('documents/:id/timeline')", "Post('documents/:id/comments')", "Delete('documents/:id/comments/:commentId')"].map((r) => `RightInService() /admin ${r}`);
    // The Job Sheet's "Send to process approval" of the current screens: the step kind's create right, as POST /admin/process-steps
    const compat = ["RightInService() /compat/admin/job-sheet-preparation Post('send-to-process-approval/:id')",
      // A document's trail on its display page (2026-11-08): its type's read rights, as /admin/documents/:id/flow and /changes
      "RightInService() /compat/admin/documents Get(':id/trail')",
      "RightInService() /compat/admin/documents Get(':id/timeline')", "RightInService() /compat/admin/documents Post(':id/comments')", "RightInService() /compat/admin/documents Delete(':id/comments/:commentId')",
      // Barcode scanning (2026-12-31): each match by its own read right (ScanService.resolve); a picture reads nothing
      "RightInService() /compat/admin/scan Get()", "RightInService() /compat/admin/scan Post('pictures')"];
    // Phase S2: an MR's, RFQ's or PO's files through the current screens' paths: the document's own rights (FilesService)
    const attachments = ["Get(':docType/:id')", "Post(':docType/:id')", "Get(':docType/:id/:attachmentId/download')", "Delete(':docType/:id/:attachmentId')"].map((r) => `RightInService() /compat/admin/inventory/attachments ${r}`);
    expect(byMarker('RightInService')).toEqual([...steps, ...options, ...tools, ...documents, ...compat, ...attachments, "RightInService() /compat/admin Post('custom-api/existingField')",
      // A certificate saved: coa_create for a new one, coa_update when its SOB, product and batch has a live one (the old team's save)
      'RightInService() /compat/admin/certificate-of-analysis Post()'].sort());
    // Each says what is checked: words, or a constant holding them
    expect(routes.filter((r) => r.access[0]?.startsWith('RightInService(') && !/^RightInService\((["'`].{20,}|[A-Z_]+\))/s.test(r.access[0])).map(named)).toEqual([]);
  });

  test("a record's change history: the document's or master's readers, or audit_read for the whole tenant; its flow and approvals: theirs too; settings, the user pickers and a quotation review: their rights", () => {
    const core = routesOf('core/core.controller.ts');
    expect(core.find((r) => r.route === "Get('documents/:id/changes')")?.access).toEqual([
      'RightInService("the document type\'s read right for its company and plant (DocumentType.readRights), a master\'s or record\'s read right (registerRecord: a batch\'s stock_read there …), or audit_read for the whole tenant")',
    ]);
    expect(core.find((r) => r.route === "Get('documents/:id/flow')")?.access).toEqual([
      'RightInService("the document type\'s read right for its company and plant (DocumentType.readRights), or audit_read for the whole tenant")',
    ]);
    expect(routesOf('core/workflow/workflow.controller.ts').find((r) => r.route === "Get('approvals/document/:docId')")?.access).toEqual([
      'RightInService("the document type\'s read right for its company and plant (DocumentType.readRights), audit_read for the whole tenant, the right to decide an approval of it waiting for you (its current step\'s right there, its _own on your own document), or a step of it you decided (that approval only)")',
    ]);
    expect(core.find((r) => r.route === "Get('settings/:key')")?.access).toEqual(["RequirePermission('settings_read')"]);
    expect(routesOf('modules/purchasing/purchasing.controller.ts').find((r) => r.route === "Get(':id')")?.access).toEqual(['RequirePermission(QR_READERS)']);
    expect(routesOf('modules/stock/reorder.controller.ts').find((r) => r.route === "Get('projected')")?.access).toEqual(['RequirePermission(PROJECTED_READERS)']);
    expect(routesOf('modules/users/users.controller.ts').find((r) => r.route === "Get('pick')")?.access).toEqual(["RequirePermission('user_pick')"]);
    // A process step's own flow route: its kind's right, or audit_read for the whole tenant (owner decision 2026-10-31)
    expect(routesOf('modules/process-steps/process-steps.controller.ts').find((r) => r.route === "Get(':id/flow')")?.access).toEqual(['RightInService(`${KIND_RIGHT}, or audit_read for the whole tenant`)']);
  });
});
