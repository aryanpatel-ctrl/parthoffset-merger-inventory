-- A Job Material Demand in its Job Card's document flow (ERP deep dive 2026-12-22, finding 7.1): until now a demand was
-- registered with no link from its Job Card, so the card's flow did not show its MR, or the RFQ, PO and GRN made from it.
-- New demands are linked when made (job-demand.service.ts); this links those made before. The relation is passive
-- (production.module.ts registerPassiveLink): the job's buying is shown, never waited for by a cancel above it.
INSERT INTO "document_links" ("tenant_id", "from_id", "to_id", "relation")
SELECT d."tenant_id", d."card_id", d."id", 'material_demand'
FROM "job_material_demands" d
JOIN "documents" c ON c."id" = d."card_id"
ON CONFLICT DO NOTHING;
