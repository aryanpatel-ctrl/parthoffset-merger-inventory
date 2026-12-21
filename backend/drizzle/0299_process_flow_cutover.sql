-- The final flow's cutover (owner 2026-12-15: "complete the setup on dev, then live"): the moment the final flow
-- (IPQC Request → QC → WIP Transfer) came on, per tenant. Entries made before it count as checked and handed on to the
-- next step, as before the flow, so jobs half-way on the floor do not stall. The moment: the tenant's first IPQC Request
-- or WIP Transfer (the flow was on from then), else now (the deploy). A value already set stays; System Settings ›
-- Production shows it.
INSERT INTO "settings" (tenant_id, company_id, plant_id, key, value)
SELECT t.id, NULL, NULL, 'manufacturing.process_qc_transfer_from',
       to_jsonb(to_char(coalesce(least((SELECT min(r.created_at) FROM "process_qc_requests" r WHERE r.tenant_id = t.id),
                                       (SELECT min(w.created_at) FROM "wip_transfers" w WHERE w.tenant_id = t.id)), now())
                        AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "settings" s WHERE s.tenant_id = t.id AND s.company_id IS NULL AND s.plant_id IS NULL
                    AND s.key = 'manufacturing.process_qc_transfer_from');
