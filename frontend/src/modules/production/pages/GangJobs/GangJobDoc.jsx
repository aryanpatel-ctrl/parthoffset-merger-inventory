/**
 * One Gang Job, in the old forms' look (owner 2026-11-10: the employees know the old screens; the Gang Job, the one new
 * step, looks like them): its sheet's print facts as read-only fields, its checks, each product's stream, the Job Cards
 * made from it, and the actions in the buttons row under it: Send for Approval, Approve, Send Back, Take Back, Make Job
 * Cards, Cancel. A Gang Job is the decision that the products on one complete Job Sheet share one print run.
 */
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Box, Grid, Link, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { Helmet } from "react-helmet";
import apiClient from "../../../../api/client";
import { usePermission } from "../../../../hooks/usePermission";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { getIndicator, ReasonDialog } from "../../../../shared/doc";
import DocLoading from "../../../../shared/doc/DocLoading";
import DocNotFound from "../../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../../shared/doc/format.js";
import { ChangeHistory, useDocTrail } from "../../../order/components/DocTrail";

const small = { height: "1.5rem", fontSize: "0.75rem" };
const heading = { fontWeight: "bold", fontSize: "md", color: "#275B9B", mb: 2, mt: 2 };
const STATE_COLOR = { fail: "red", warn: "#B7791F", ok: "#1BC5BD" };
// The old lists' status colours: a word in colour
const STATUS_COLOR = { draft: "#B7791F", pending_approval: "#275B9B", approved: "#1BC5BD", cancelled: "red" };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A read-only field, as the old forms show one */
const Field = ({ label, value, testId }) => (
  <Box data-testid={testId}>
    <CustomFormLabel>{label}</CustomFormLabel>
    <CustomInput value={value ?? "-"} isReadOnly style={{ height: "1.75rem", fontSize: "0.75rem" }} />
  </Box>
);

export default function GangJobDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [asking, setAsking] = useState(null);
  const { doc: job, error: failed, reload } = useFlowDoc(`/gang-jobs/${id}`);
  const { busy, act } = useDocAction();
  const { trail } = useDocTrail(id);

  if (failed) return <DocNotFound name="Gang Job" backTo="/admin/gang-jobs" backLabel="Back to the Gang Jobs" error={failed} onRetry={reload} />;
  if (!job) return <DocLoading name="Gang Job" />;

  const mayChange = hasPermission("jobSheetPreparation_update");
  const mayDecide = hasPermission("gangJob_approve") && !!job.waiting?.mayDecide;
  const mayCard = hasPermission("jobcardgenerate_create");
  const checks = job.checks || [];
  const fails = checks.filter((c) => c.state === "fail");
  const printRun = job.cards?.[0];
  const word = getIndicator("gangJob", job)?.label || job.status;
  const post = (path, body, done, failedWords = "Not saved") => act(() => apiClient.post(`/gang-jobs/${id}/${path}`, body), done, failedWords);

  const makeCards = async () => {
    const made = await act(() => apiClient.post(`/job-sheet-preparation/create-job-card/${job.sheetId}`, {}), `${job.number}: its Job Cards are made`, "Not made");
    const cardId = made?.data?.jobCard?._id;
    if (cardId) navigate(`/admin/job-card-generate/view/${cardId}`);
  };
  // A refusal is said inside the dialog, with what was typed kept (rethrow), not as a toast behind it
  const answer = async (reason) => {
    if (asking === "reject") await act(() => apiClient.post(`/gang-jobs/${id}/decide`, { decision: "reject", comment: reason }), `${job.number} is sent back`, "Not sent back", { rethrow: true });
    else await act(() => apiClient.post(`/gang-jobs/${id}/cancel`, { reason }), `${job.number} is cancelled`, "Not cancelled", { rethrow: true });
    setAsking(null);
  };

  const draft = job.status === "draft";
  const waiting = job.status === "pending_approval";
  const approved = job.status === "approved";
  const cancelled = job.status === "cancelled";
  // What stops it or what is next, in one line under the title
  const said = cancelled ? { color: "red", text: job.cancelReason ? `Cancelled: ${job.cancelReason}` : "Cancelled" }
    : draft && fails.length ? { color: "red", text: `${plural(fails.length, "check fails", "checks fail")}, so it can't go for approval. Fix ${fails.length === 1 ? "it" : "them"} on Job Sheet ${job.sheetNumber}.` }
      : waiting ? { color: "#275B9B", text: mayDecide ? `Waiting for your decision${job.waiting?.step ? ` (${job.waiting.step})` : ""}.` : `Waiting for ${job.waiting?.step || "approval"}.` }
        : approved && !printRun ? { color: "#275B9B", text: "Approved: make its Job Cards, one print run and one card for each product." }
          : null;
  const pdfs = [job.frontPdf && `front ${job.frontPdf.fileName}`, job.backPdf && `back ${job.backPdf.fileName}`].filter(Boolean);

  return (
    <>
      <Helmet><title>{`${job.number} | Parthoffset`}</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <Box w="100%" data-testid="gang-doc">
            <Text fontWeight="bold" fontSize="lg" color="#275B9B">
              {`Gang Job ${job.number} `}
              <Text as="span" fontSize="sm" fontWeight={500} color={STATUS_COLOR[job.status] || "gray"} data-testid="gang-state">{word}</Text>
            </Text>
            <Text fontSize="xs" color="gray.600" mb={2}>{`${plural(job.streams?.length || 0, "product", "products")} on Job Sheet ${job.sheetNumber}`}</Text>
            {said && <Text fontSize="sm" color={said.color} mb={2} data-testid="gang-said">{said.text}</Text>}
            <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)", lg: "repeat(6, 1fr)" }} gap={3} data-testid="gang-facts">
              <Box>
                <CustomFormLabel>Job Sheet</CustomFormLabel>
                <Link fontSize="sm" color="blue.600" href={`/admin/job-sheet-preparation/view/${job.sheetId}`} onClick={(e) => { e.preventDefault(); navigate(`/admin/job-sheet-preparation/view/${job.sheetId}`); }}>{job.sheetNumber}</Link>
              </Box>
              <Field label="Paper" value={job.paperName} />
              <Field label="Press" value={job.machineName || "Not chosen"} />
              <Field label="Good Sheets Needed" value={formatNumber(job.sheetQuantity)} />
              <Field label="Sheets From Store" value={formatNumber(job.paperSheets)} />
              <Field label="Products" value={formatNumber(job.streams?.length)} />
            </Grid>
            <Text fontSize="xs" color="gray.600" mt={2}>{pdfs.length ? `Imposed PDF: ${pdfs.join(", ")}` : "No imposed PDF yet"}</Text>
          </Box>
        </SectionLayout>

        <SectionLayout>
          <Box w="100%" data-testid="gang-checks">
            <Text {...heading}>Checks</Text>
            <Table size="sm">
              <Thead><Tr><Th fontSize="10px">Check</Th><Th fontSize="10px">Result</Th><Th fontSize="10px">Notes</Th></Tr></Thead>
              <Tbody>
                {checks.map((c) => (
                  <Tr key={c.key} data-testid={`check-${c.key}`}>
                    <Td fontSize="xs">{c.label}</Td>
                    <Td fontSize="xs" color={STATE_COLOR[c.state]} fontWeight={500}>{c.state === "fail" ? "Fails" : c.state === "warn" ? "Warning" : "Passes"}</Td>
                    <Td fontSize="xs">{(c.notes || []).join(" · ") || "-"}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        </SectionLayout>

        <SectionLayout>
          <Box w="100%" overflowX="auto" data-testid="gang-streams">
            <Text {...heading}>{`Products (${job.streams?.length || 0})`}</Text>
            <Table size="sm">
              <Thead><Tr><Th fontSize="10px">Product</Th><Th fontSize="10px">Order</Th><Th fontSize="10px">ArtWork</Th><Th fontSize="10px" isNumeric>UPS</Th><Th fontSize="10px" isNumeric>Planned</Th><Th fontSize="10px" isNumeric>Comes off the press</Th><Th fontSize="10px">Its steps after printing</Th></Tr></Thead>
              <Tbody>
                {(job.streams || []).map((st) => (
                  <Tr key={st.orderNumber}>
                    <Td fontSize="xs">{st.productName}</Td>
                    <Td fontSize="xs">{st.orderNumber}</Td>
                    <Td fontSize="xs">{st.artworkNumber}</Td>
                    <Td fontSize="xs" isNumeric>{st.ups}</Td>
                    <Td fontSize="xs" isNumeric>{formatNumber(st.productionQty)}</Td>
                    <Td fontSize="xs" isNumeric>{formatNumber(st.outputQty)}</Td>
                    <Td fontSize="xs">{st.steps.join(" → ")}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        </SectionLayout>

        {!!job.cards?.length && (
          <SectionLayout>
            <Box w="100%" fontSize="sm" data-testid="gang-cards">
              <Text {...heading}>Job Cards</Text>
              <Text>
                {"Print run: "}
                {(job.cards || []).map((c, i) => (
                  <span key={c._id}>{i ? ", " : ""}<Link color="blue.600" href={`/admin/job-card-generate/view/${c._id}`} onClick={(e) => { e.preventDefault(); navigate(`/admin/job-card-generate/view/${c._id}`); }}>{c.number}</Link></span>
                ))}
              </Text>
              {!!job.productCards?.length && <Text color="gray.600">{`Job Cards: ${job.productCards.map((c) => c.number).join(", ")}`}</Text>}
            </Box>
          </SectionLayout>
        )}

        {job.notes && (
          <SectionLayout>
            <Box w="100%">
              <Text {...heading}>Notes</Text>
              <Text fontSize="sm">{job.notes}</Text>
            </Box>
          </SectionLayout>
        )}

        <SectionLayout>
          <Box w="100%">
            <Text {...heading}>History</Text>
            <ChangeHistory trail={trail} />
          </Box>
        </SectionLayout>

        <ButtonsLayout>
          {draft && mayChange && (
            <CustomButton style={small} onClick={() => post("submit", {}, `${job.number} is sent for approval`, "Not sent")} isLoading={busy} isDisabled={fails.length > 0}>
              Send for Approval
            </CustomButton>
          )}
          {waiting && mayDecide && (
            <CustomButton style={small} onClick={() => post("decide", { decision: "approve" }, `${job.number} is approved`, "Not approved")} isLoading={busy}>
              Approve
            </CustomButton>
          )}
          {waiting && mayDecide && <CustomButton style={small} designType={2} onClick={() => setAsking("reject")}>Send Back</CustomButton>}
          {waiting && mayChange && (
            <CustomButton style={small} designType={2} onClick={() => post("recall", {}, `${job.number} is back to draft`, "Not taken back")} isDisabled={busy}>
              Take Back
            </CustomButton>
          )}
          {approved && !printRun && mayCard && <CustomButton style={small} onClick={makeCards} isLoading={busy}>Make Job Cards</CustomButton>}
          {approved && printRun && (
            <CustomButton style={small} onClick={() => navigate(`/admin/job-card-generate/view/${printRun._id}`)}>{`Open ${printRun.number}`}</CustomButton>
          )}
          {!cancelled && mayChange && <CustomButton style={small} designType={2} onClick={() => setAsking("cancel")}>Cancel Gang Job</CustomButton>}
          <CustomButton style={small} designType={3} onClick={() => navigate("/admin/gang-jobs")}>Close</CustomButton>
        </ButtonsLayout>
      </FormLayout>
      <ReasonDialog
        isOpen={!!asking} title={asking === "reject" ? `Send ${job.number} back?` : `Cancel ${job.number}?`} minLength={3}
        prompt={asking === "reject" ? "It goes back to draft so its Job Sheet can change. Say what to fix." : "Its Job Sheet can then be reopened. Say why."}
        placeholder={asking === "reject" ? "What is to fix?" : "Why is it cancelled?"} confirmLabel={asking === "reject" ? "Send back" : "Cancel it"} closeLabel="Keep it"
        colorScheme={asking === "reject" ? "blue" : "red"} onConfirm={answer} onClose={() => setAsking(null)}
      />
    </>
  );
}
