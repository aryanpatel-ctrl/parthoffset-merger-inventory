-- Final flow cutover (2026-11-08): a Job Material Demand given its stock lines by 0118 has no required date, so Material
-- Planning can't say when it is needed or when to order. It takes the date the Job Card is planned with
-- (JobCardService.deliveryOf): the earliest delivery of its orders, order date plus days to deliver. Only a demand with
-- no date yet; the next planning of its Job Card keeps it up to date from then on.
update material_requisitions m
set required_by = d.day, updated_at = now()
from (
  select r.card_id, min(o.order_date + o.etc_days) as day
  from job_card_rows r join orders_received o on o.id = r.order_id
  group by r.card_id
) d
where m.system_demand and m.required_by is null and m.job_doc_id = d.card_id;
