import { useState } from "react";
import { Flex, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Text } from "@chakra-ui/react";
import { formatDateTime } from "../../../shared/doc/format";
import { StatusTabs } from "../../../shared/list/StatusParts";
import Scanners from "./Scanners";
import { Act, Grid, box, useDesk } from "./parts";

const TABS = { refused: { label: "Refused scans", color: "#F64E60" }, label: { label: "Labels printed", color: "#3699FF" }, again: { label: "Printed again", color: "#FFA800" }, scanners: { label: "Scanners", color: "#1BC5BD" } };
const LIMIT = 25;

/** What was scanned and refused, with why; every label printed, and the ones printed again; the scanners in use (owner 2027-01-01) */
export default function ScanRecordsDialog({ onClose }) {
  const [tab, setTab] = useState("refused");
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const [page, setPage] = useState(1);
  const { data, error } = useDesk(tab === "scanners" ? null : `/scan-records?kind=${tab}&q=${encodeURIComponent(asked)}&page=${page}&limit=${LIMIT}`);
  const rows = data?.data ?? [];
  const pages = Math.max(1, data?.pagination?.totalPages ?? 1);
  const refused = tab === "refused";
  const search = () => { setPage(1); setAsked(q.trim()); };
  return (
    <Modal isOpen onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay /><ModalContent data-testid="scan-records"><ModalHeader fontSize="1rem">Scan records</ModalHeader><ModalCloseButton />
        <ModalBody pb={5}>
          <Flex gap={3} mb={3} wrap="wrap" align="center">
            <StatusTabs tabs={TABS} tab={tab} onTab={(t) => { setTab(t); setPage(1); }} testId="scan-records-tabs" />
            {tab !== "scanners" && <><Input {...box} w="200px" value={q} placeholder="Code or person" aria-label="Code or person" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") search(); }} />
            <Act plain onClick={search}>Search</Act></>}
          </Flex>
          {tab === "scanners" ? <Scanners /> : rows.length > 0 ? <Grid testId="scan-records-list" head={refused ? ["Code", "Where", "Why", "By", "When"] : ["Code", "Label", "Print", "By", "When"]} rows={rows.map((r) => ({
            key: r.id, cells: [r.code, r.place || "-", refused ? r.reason : r.printNo > 1 ? `Reprint ${r.printNo - 1}` : "First", [r.by, r.scanner].filter(Boolean).join(", ") || "-", formatDateTime(r.scannedAt || r.at)],
          }))} /> : <Text fontSize="0.85rem" color="gray.500">{error || (data ? "None." : "Loading…")}</Text>}
          {tab !== "scanners" && pages > 1 && <Flex gap={2} mt={3} align="center" justify="flex-end" fontSize="0.8rem">
            <Act plain why={page > 1 ? "" : "This is the first page"} onClick={() => setPage((p) => p - 1)}>Newer</Act>{`${page} of ${pages}`}
            <Act plain why={page < pages ? "" : "This is the last page"} onClick={() => setPage((p) => p + 1)}>Older</Act>
          </Flex>}
        </ModalBody></ModalContent>
    </Modal>
  );
}
