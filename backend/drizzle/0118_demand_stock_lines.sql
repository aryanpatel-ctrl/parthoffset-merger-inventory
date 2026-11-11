-- Final flow cutover (2026-11-08): a Job Material Demand made before demands held stock (step 10, before 0116) has its
-- lines only in job_material_demand_lines, so planning, holds and Material Issue don't see it. Each such open demand gets
-- the lines MrService.syncDemand would give it: one per item, in the item's stock unit, approved as calculated. Not for a
-- job that still asks on its old MR (it finishes the old way), nor for a cancelled or closed demand. Its required date is
-- set the next time the Job Card is planned again.
insert into material_requisitions (id, tenant_id, company_id, plant_id, mr_type, system_demand, job_doc_id, requested_by, submitted_at)
select d.id, d.tenant_id, d.company_id, d.plant_id, 'job', true, d.card_id, d.created_by, now()
from job_material_demands d
join documents doc on doc.id = d.id
where doc.status = 'approved'
  and not exists (select 1 from material_requisitions m where m.id = d.id)
  and not exists (
    select 1 from material_requisitions o join documents od on od.id = o.id
    where o.job_doc_id = d.card_id and o.mr_type = 'job' and not o.system_demand and od.status <> 'cancelled'
  );
--> statement-breakpoint
insert into mr_lines (tenant_id, mr_id, line_no, item_id, specification, quantity, entry_quantity, entry_uom, hsn_code, decision, approved_qty, decided_at)
select x.tenant_id, x.demand_id, row_number() over (partition by x.demand_id order by x.first_line), x.item_id, x.specification, x.quantity, x.quantity, i.stock_uom, i.hsn_code, 'approved', x.quantity, now()
from (
  select l.tenant_id, l.demand_id, l.item_id, min(l.line_no) as first_line,
    ceil(sum(l.required_stock) * 1000 - 0.000000001) / 1000 as quantity,
    left(string_agg(case when l.order_number is not null then l.order_number || ': ' || l.how else l.how end, '; ' order by l.line_no), 500) as specification
  from job_material_demand_lines l
  join material_requisitions m on m.id = l.demand_id and m.system_demand
  where not exists (select 1 from mr_lines e where e.mr_id = l.demand_id)
  group by l.tenant_id, l.demand_id, l.item_id
) x
join items i on i.id = x.item_id;
