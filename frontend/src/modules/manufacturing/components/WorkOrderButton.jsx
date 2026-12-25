import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";

/**
 * The approved Job Plan's one button to the next step (manufacturing step 2, owner 2026-12-24): its Work Order, opened
 * when it has one, else made (with its process orders and its draft MR). Nothing is made by itself
 */
export default function WorkOrderButton({ jobPlanId }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [live, setLive] = useState(undefined);
  useEffect(() => {
    if (!jobPlanId || !hasPermission("jobcardgenerate_read")) return undefined;
    let on = true;
    apiClient.get(`/work-order/by-job-plan/${jobPlanId}`).then((res) => on && setLive(res.data || null)).catch(() => on && setLive(null));
    return () => { on = false; };
  }, [jobPlanId, hasPermission]);
  if (!jobPlanId || !hasPermission("jobcardgenerate_read") || live === undefined) return null;
  const open = (id) => navigate(`/admin/work-order/view/${id}`);
  const style = { height: "1.5rem", fontSize: "0.75rem" };
  if (live) return <CustomButton onClick={() => open(live._id ?? live.id)} style={style} data-testid="open-work-order">Open Work Order</CustomButton>;
  const why = hasPermission("jobcardgenerate_create") ? "" : "You do not have the right to make a Work Order";
  const make = async () => {
    const res = await act(() => apiClient.post("/work-order", { jobPlanId }), "Work Order made", "Work Order not made");
    const made = res?.data;
    if (made) open(made._id ?? made.id);
  };
  return (
    <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
      <CustomButton onClick={make} isLoading={busy} isDisabled={!!why} style={style} data-testid="make-work-order">Create Work Order</CustomButton>
    </Tooltip>
  );
}
