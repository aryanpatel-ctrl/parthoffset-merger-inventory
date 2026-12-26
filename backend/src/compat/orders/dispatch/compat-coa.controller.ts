import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { assertCan, Principal, scopesFor } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { DocumentService } from '../../../core/documents/documents.service';
import { Auth, RequirePermission, RightInService } from '../../../modules/auth/auth.guard';
import { CertificateOfAnalysisService, COA, CoaAuthorize, COA_UPDATE } from '../../../modules/dispatch/certificate-of-analysis.service';
import { DSP } from '../../../modules/dispatch/dispatch.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'coa_read';
const CREATE = 'coa_create';
const UPDATE = 'coa_update';
const CANCEL = 'coa_delete';
const NOT_FOUND = 'Certificate of Analysis not found';
type Body = Record<string, unknown> | undefined;
type Coa = Awaited<ReturnType<CertificateOfAnalysisService['get']>>;

/** A certificate as the old team's CertificateOfAnalysis document (its list rows and its saved one) */
const oldCoa = (c: Coa) => ({
  _id: c.id, id: c.id, number: c.number, sobNo: c.sobNo, client: c.clientName, poNo: c.poNo || '-', poDate: c.poDate ?? '', productName: c.productName,
  batchNo: c.batchNo || '-', dispatchQty: c.quantity ?? '-', challanNo: c.challanNo ?? '-', date: c.coaDate ?? '', challanDate: c.coaDate ?? null,
  status: c.status === 'cancelled' ? 'Cancelled' : 'Completed', coaData: c.coaData, dispatchId: c.dispatchId, dispatchNo: c.dispatchNo,
  cancelReason: c.cancelReason, createdAt: c.createdAt, updatedAt: c.updatedAt,
});

/**
 * The old team's Certificate of Analysis (2026-12-21) over the platform's certificates (CertificateOfAnalysisService),
 * read with coa_read, made with coa_create, changed with coa_update, cancelled with coa_delete, at the SOB's plant:
 *   GET    /certificate-of-analysis                      the saved ones (?search= or ?q=, ?sort=, ?client=, ?status=all|cancelled, paging)
 *   GET    /certificate-of-analysis/dispatched-products  the dispatched product lines without one (the old /dispatch/dispatched-products)
 *   GET    /certificate-of-analysis/details              what one says, read only (the old /dispatch/certificate-of-analysis-details):
 *                                                        ?dispatchId=&sobNo=&productName=&batchNo=
 *   GET    /certificate-of-analysis/sob-options          the SOBs one may be made from before they go (a completed Job Sheet)
 *   GET    /certificate-of-analysis/:id                  one
 *   POST   /certificate-of-analysis                      saved: { sobNo, productName, batchNo, dispatchQty, challanNo, date, coaData,
 *                                                        dispatchId? }; one of that dispatch, SOB, product and batch already: changed
 *   PUT    /certificate-of-analysis/:id                  changed: { dispatchQty, challanNo, date, coaData }
 *   POST   /certificate-of-analysis/:id/cancel           cancelled: { reason }
 *   DELETE /certificate-of-analysis/:id                  cancelled the same (never deleted): { reason } or ?reason=
 */
@CompatController('certificate-of-analysis')
export class CompatCoaController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly coas: CertificateOfAnalysisService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = listAsk(query, 'status');
    const { page, limit } = oldPaging(query, 10);
    const out = await readAs(this.db, who, (ctx) => this.coas.list(ctx, {
      q: ask.q ?? undefined, sort: ask.sort ?? undefined, client: textOf(query.client) || undefined, status: ask.status || undefined, page, limit,
    }, scopesFor(who, READ)));
    return oldOk('Certificates of Analysis fetched successfully', mongoIds({ data: out.data.map(oldCoa), pagination: out.pagination }));
  }

  @Get('dispatched-products')
  @RequirePermission(READ)
  async dispatchedProducts(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 10);
    const out = await readAs(this.db, who, (ctx) => this.coas.dispatchedProducts(ctx, {
      q: textOf(query.search) || textOf(query.q) || undefined, client: textOf(query.client) || undefined, status: textOf(query.status) || undefined,
      fromDate: textOf(query.fromDate) || undefined, page, limit,
    }, scopesFor(who, READ)));
    return oldOk('Dispatched products fetched successfully', mongoIds(out));
  }

  /** The SOB a body or query names: its id (legacy or full), else its number */
  private async sobOf(ctx: Ctx, given: Body) {
    const id = textOf(given?.sobId) || textOf(given?.sob);
    if (id) return docOfType(ctx, id, 'SOB', 'SOB not found');
    const number = textOf(given?.sobNo).trim();
    if (!number || number === '-') return null;
    const found = await this.coas.sobByNumber(ctx, number);
    if (!found) throw new CompatError(404, `SOB ${number} not found`);
    return found;
  }

  /** The dispatch a body or query names (legacy or full id), if any */
  private async dispatchOf(ctx: Ctx, given: unknown) {
    const id = textOf(given);
    return id && id !== '-' ? docOfType(ctx, id, DSP, 'Dispatch not found') : null;
  }

  @Get('details')
  @RequirePermission(READ)
  async details(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const sobId = await this.sobOf(ctx, query);
      const dispatchId = await this.dispatchOf(ctx, query.dispatchId);
      if (!sobId && !dispatchId) throw new CompatError(422, 'Say which dispatch or SOB the certificate is for');
      const d = await this.coas.details(ctx, { dispatchId, sobId, productName: textOf(query.productName) || null, batchNo: textOf(query.batchNo) || null });
      assertCan(who, READ, { companyId: d.companyId, plantId: d.plantId }, `see the certificate of ${d.sobNo}`);
      const { companyId: _c, plantId: _p, ...shown } = d;
      return shown;
    });
    return oldOk('Certificate of Analysis details fetched successfully', mongoIds(out));
  }

  @Get('sob-options')
  @RequirePermission(READ)
  async sobOptions(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, (ctx) => this.coas.sobOptions(ctx, { q: textOf(query.search) || textOf(query.q) || undefined }, scopesFor(who, READ)));
    return oldOk('SOBs fetched successfully', mongoIds(out));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const c = await readAs(this.db, who, async (ctx) => this.coas.get(ctx, await ownedDoc(this.docs, ctx, who, id, COA, READ, NOT_FOUND)));
    return oldOk('Certificate of Analysis fetched successfully', mongoIds(oldCoa(c)));
  }

  /** The body's invoice number, date, quantity and what it prints */
  private change(body: Body) {
    const given = (k: string) => (body && k in body ? body[k] : undefined);
    return { challanNo: given('challanNo') as string | null | undefined, coaDate: given('date') as string | null | undefined, quantity: given('dispatchQty') as string | null | undefined, coaData: given('coaData') };
  }

  @Post()
  @HttpCode(201)
  @RightInService('coa_create for a new certificate, coa_update when one of its dispatch, SOB, product and batch is live: at the SOB\'s plant')
  async create(@Auth() who: Principal, @Body() body: Body) {
    const saved = await runAs(this.db, who, async (ctx) => {
      const sobId = await this.sobOf(ctx, body);
      if (!sobId) throw new CompatError(422, 'Say which SOB the certificate is for (sobNo)');
      const coaData = body?.coaData as Record<string, unknown> | undefined;
      const dispatchId = await this.dispatchOf(ctx, body?.dispatchId ?? coaData?.dispatchId);
      // A new one needs coa_create, a change of the live one coa_update, at the SOB's plant
      const authorize: CoaAuthorize = (org, right) => {
        if (right === COA_UPDATE) assertCan(who, UPDATE, org, 'change a Certificate of Analysis');
        else assertCan(who, CREATE, org, 'make a Certificate of Analysis');
      };
      return this.coas.save(ctx, { sobId, dispatchId, productName: textOf(body?.productName) || null, batchNo: textOf(body?.batchNo) || null, ...this.change(body) }, authorize);
    });
    return oldOk(`${saved.number} ${saved.saved === 'created' ? 'saved' : 'updated'}`, mongoIds(oldCoa(saved)));
  }

  @Put(':id')
  @RequirePermission(UPDATE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.coas.update(ctx, await ownedDoc(this.docs, ctx, who, id, COA, UPDATE, NOT_FOUND), this.change(body)));
    return oldOk(`${done.number} updated`, mongoIds(oldCoa(done)));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(CANCEL)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.coas.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, COA, CANCEL, NOT_FOUND), body?.reason));
    return oldOk(`${done.number} is cancelled`, mongoIds(oldCoa(done)));
  }

  /** The old team's delete: a cancel with its reason (a certificate is never deleted) */
  @Delete(':id')
  @RequirePermission(CANCEL)
  async remove(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body, @Query('reason') reason?: string) {
    const done = await runAs(this.db, who, async (ctx) => this.coas.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, COA, CANCEL, NOT_FOUND), body?.reason ?? reason));
    return oldOk(`${done.number} is cancelled`, mongoIds(oldCoa(done)));
  }
}
