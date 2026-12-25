import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";

/**
 * The Job Sheet's one button to the next step (manufacturing step 1, owner 2026-12-24): a completed sheet's Job Plan,
 * opened when it has one, else made as a draft. Not complete yet: greyed, the hover says why. Nothing is made by itself
 */
export default function JobPlanButton({ jobSheetId, complete }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [live, setLive] = useState(undefined);
  useEffect(() => {
    if (!jobSheetId || !hasPermission("jobcardgenerate_read")) return undefined;
    let on = true;
    apiClient.get(`/job-plan/by-job-sheet/${jobSheetId}`).then((res) => on && setLive(res.data || null)).catch(() => on && setLive(null));
    return () => { on = false; };
  }, [jobSheetId, hasPermission]);
  if (!jobSheetId || !hasPermission("jobcardgenerate_read") || live === undefined) return null;
  const open = (id) => navigate(`/admin/job-plan/view/${id}`);
  if (live) {
    return <CustomButton onClick={() => open(live._id ?? live.id)} style={{ height: "1.5rem", fontSize: "0.75rem" }} data-testid="open-job-plan">Open Job Plan</CustomButton>;
  }
  const mayMake = hasPermission("jobcardgenerate_create");
  const why = !complete ? "Complete the Job Sheet first" : !mayMake ? "You do not have the right to make a Job Plan" : "";
  const make = async () => {
    const res = await act(() => apiClient.post("/job-plan", { jobSheetId }), "Job Plan made", "Job Plan not made");
    const made = res?.data;
    if (made) open(made._id ?? made.id);
  };
  return (
    <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
      <CustomButton onClick={make} isLoading={busy} isDisabled={!!why} style={{ height: "1.5rem", fontSize: "0.75rem" }} data-testid="make-job-plan">Make Job Plan</CustomButton>
    </Tooltip>
  );
}
