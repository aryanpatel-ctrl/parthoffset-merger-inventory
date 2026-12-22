/**
 * Phase S2, po: the browser tests' control endpoints of the purchase orders (main:backend/scripts/e2e-server.js's of the
 * same names). Loaded by ../e2e-s2-control.mjs (kit described there).
 *
 *   POST /age-po { poId (legacy id), days = 3 } → { ok: true }: the PO's delivery date (and its lines') moved `days` into the past (as
 *   time passing would: the test-time "time passes" helper, written straight to the PO row)
 */
export const handlers = (kit) => {
  const { eq } = kit.requirePlatform('drizzle-orm');
  const istDay = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return {
    'POST /age-po': async (body = {}) => {
      const days = Number(body.days ?? 3);
      await kit.asAdmin(async (ctx) => {
        const id = await kit.platformId(ctx.tx, kit.schema.purchaseOrders, body.poId, 'Purchase Order not found');
        const day = istDay(new Date(Date.now() - days * 864e5));
        await ctx.tx.update(kit.schema.purchaseOrders).set({ deliveryDate: day, updatedAt: new Date() }).where(eq(kit.schema.purchaseOrders.id, id));
        // Its lines too: a line's own delivery date comes first in "overdue" (report 2026-12-01 item 18)
        await ctx.tx.update(kit.schema.poLines).set({ deliveryDate: day }).where(eq(kit.schema.poLines.poId, id));
      });
      return { ok: true };
    },
  };
};
