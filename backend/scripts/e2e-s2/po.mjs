/**
 * Phase S2, po: the browser tests' control endpoints of the purchase orders (main:backend/scripts/e2e-server.js's of the
 * same names). Loaded by ../e2e-s2-control.mjs (kit described there).
 *
 *   POST /age-po { poId (legacy id), days = 3 } → { ok: true }: the PO's delivery date moved `days` into the past (as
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
        await ctx.tx.update(kit.schema.purchaseOrders).set({ deliveryDate: istDay(new Date(Date.now() - days * 864e5)), updatedAt: new Date() }).where(eq(kit.schema.purchaseOrders.id, id));
      });
      return { ok: true };
    },
  };
};
