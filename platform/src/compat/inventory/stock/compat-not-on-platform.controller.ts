import { Delete, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { RequirePermission } from '../../../modules/auth/auth.guard';
import { CompatController, CompatError, oldOk } from '../../compat-http';

/**
 * The current app's stock transfer and material issue DOCUMENTS (StockTransfer: draft → submitted → cancelled;
 * MaterialIssue: a job card's issue slip with its returns) are not on the platform: it moves stock between locations
 * by a direct transfer posting (POST /admin/stock/postings) and issues to an MR line (POST
 * /admin/material-requisitions/:id/issue), neither of them a document with a number, a draft, returns or a cancel.
 * Nothing is invented here (docs/compat-routes.md, brief rule 1): the lists the screens load answer what is TRUE (the
 * platform has none of these documents: an empty list, zero counts), one of them is not found, and every change is
 * refused with 400 "<feature> is not on the platform yet". Rights: the platform's for the same work (the current
 * keys read in through rights-map.ts: materialIssue_read / stockTransfer_read → stock_read, their changes → stock_post).
 */
const emptyPage = (q: Record<string, unknown>) => {
  const page = Math.max(1, Math.floor(Number(q.page) || 1));
  const limit = Math.max(1, Math.floor(Number(q.limit) || 10));
  return { data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: page > 1 } };
};
const zeroCounts = (statuses: string[]) => ({ total: 0, byStatus: Object.fromEntries(statuses.map((s) => [s, 0])) });

const TRANSFERS = 'Stock transfers are not on the platform yet: stock moves between locations by a transfer posting there';
const ISSUES = 'Material issue is not on the platform yet: stock is issued to an MR line there';

@CompatController('inventory/stock-transfers')
export class CompatStockTransfersController {
  @Get()
  @RequirePermission('stock_read')
  async list(@Query() q: Record<string, unknown>) {
    return oldOk('Stock transfers', emptyPage(q || {}));
  }

  @Get('counts')
  @RequirePermission('stock_read')
  async counts() {
    return oldOk('Stock transfer counts', zeroCounts(['draft', 'submitted', 'cancelled']));
  }

  @Get(':id')
  @RequirePermission('stock_read')
  async get() {
    throw new CompatError(404, 'Stock transfer not found');
  }

  @Post()
  @RequirePermission('stock_post')
  async create() {
    throw new CompatError(400, TRANSFERS);
  }

  @Put(':id')
  @RequirePermission('stock_post')
  async update() {
    throw new CompatError(400, TRANSFERS);
  }

  @Delete(':id')
  @RequirePermission('stock_post')
  async remove() {
    throw new CompatError(400, TRANSFERS);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('stock_post')
  async submit() {
    throw new CompatError(400, TRANSFERS);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('stock_post')
  async cancel() {
    throw new CompatError(400, TRANSFERS);
  }
}

@CompatController('inventory/material-issue')
export class CompatMaterialIssueController {
  @Get()
  @RequirePermission('stock_read')
  async list(@Query() q: Record<string, unknown>) {
    return oldOk('Material issues fetched successfully', emptyPage(q || {}));
  }

  @Get('stats')
  @RequirePermission('stock_read')
  async stats() {
    return oldOk('Material issue stats', { total: 0, draft: 0, issued: 0, partialReturn: 0, returned: 0, todayCount: 0, pendingReturn: 0 });
  }

  @Get('counts')
  @RequirePermission('stock_read')
  async counts() {
    return oldOk('Material issue counts', zeroCounts(['draft', 'issued', 'partially_returned', 'returned', 'cancelled']));
  }

  @Get(':id')
  @RequirePermission('stock_read')
  async get() {
    throw new CompatError(404, 'Material Issue not found');
  }

  @Post()
  @RequirePermission('stock_post')
  async create() {
    throw new CompatError(400, ISSUES);
  }

  @Put(':id')
  @RequirePermission('stock_post')
  async update() {
    throw new CompatError(400, ISSUES);
  }

  @Delete(':id')
  @RequirePermission('stock_post')
  async remove() {
    throw new CompatError(400, ISSUES);
  }

  @Post(':id/amend')
  @RequirePermission('stock_post')
  async amend() {
    throw new CompatError(400, ISSUES);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('stock_post')
  async cancel() {
    throw new CompatError(400, ISSUES);
  }

  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermission('stock_post')
  async issue() {
    throw new CompatError(400, ISSUES);
  }

  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission('stock_post')
  async recordReturn() {
    throw new CompatError(400, ISSUES);
  }

  @Post(':id/returns/:returnIndex/cancel')
  @HttpCode(200)
  @RequirePermission('stock_post')
  async cancelReturn() {
    throw new CompatError(400, ISSUES);
  }
}
