import { useCallback, useEffect, useState } from "react";
import { HStack, Tag, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { FieldSection } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { CapaCloseDialog, CapaFormDialog, capaStart } from "../../manufacturing/components/CapaDialogs";
import { capaColour } from "../../manufacturing/woWords";
import { Act, Grid } from "../pallets/parts";

/**
 * The complaints raised with the supplier from this purchase return (owner 2027-01-01): what was wrong, its cause, what
 * the supplier corrects, and how it was checked. The same records as the CAPA page. `start`: the form opened by the
 * page's own button
 */
export default function SupplierComplaints({ returnId, start, onClose, may }) {
  const [rows, setRows] = useState([]);
  const [edit, setEdit] = useState(null);
  const [closing, setClosing] = useState(null);
  const load = useCallback(() => apiClient.get(`/capa/returns/${returnId}`).then((res) => setRows(res?.data || [])).catch(() => setRows([])), [returnId]);
  useEffect(() => { load(); }, [load]);
  const shut = () => { setEdit(null); onClose(); };
  return (
    <>
      {rows.length > 0 && (
        <FieldSection label="Supplier complaints" id="pr-complaints">
          <Grid testId="pr-complaints" head={["Complaint", "Problem", "Root cause", "Correction", "Due", "Where it stands", ""]} rows={rows.map((r) => ({
            key: r._id, cells: [
              <b key="n">{r.number}</b>, r.problem, r.rootCause || "-", <Text key="c" whiteSpace="pre-line">{[r.corrective, r.preventive].filter(Boolean).join("\n") || "-"}</Text>, r.dueDate ? formatDate(r.dueDate) : "-",
              <Tag key="s" size="sm" variant="solid" bg={capaColour(r.overdue ? "overdue" : r.status)} color="white" title={r.closeNote || ""}>{r.overdue ? "Overdue" : r.statusWord}</Tag>,
              may && r.status === "open" ? (
                <HStack key="a" spacing={2} justify="flex-end">
                  <Act plain onClick={() => setEdit(capaStart(r))} testId="complaint-edit">Edit</Act>
                  <Act why={r.doneWhy ? `Done once ${r.doneWhy} is written` : ""} onClick={() => setClosing({ row: r, to: "done" })} testId="complaint-done">Done</Act>
                  <Act plain onClick={() => setClosing({ row: r, to: "cancel" })} testId="complaint-cancel">Cancel</Act>
                </HStack>
              ) : "",
            ],
          }))} />
        </FieldSection>
      )}
      <CapaFormDialog start={edit || start} onClose={shut} onSaved={() => { shut(); load(); }} />
      <CapaCloseDialog closing={closing} onClose={() => setClosing(null)} onSaved={() => { setClosing(null); load(); }} />
    </>
  );
}
