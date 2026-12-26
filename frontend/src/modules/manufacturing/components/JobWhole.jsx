import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Box, HStack, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Progress, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { docPageOf, docTypeName, DOC_TYPE_ORDER } from "../../../shared/doc/docPages";
import { usePermission } from "../../../hooks/usePermission";
import JobTypeBadge from "./JobTypeBadge";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const title = { fontSize: "sm", fontWeight: "bold", mt: 4, mb: 1 };
const n = (v) => (v === null || v === undefined ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const words = (s) => String(s || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const place = (t) => { const i = DOC_TYPE_ORDER.indexOf(t); return i < 0 ? 999 : i; };

/**
 * The whole job in one popup (owner 2026-12-26: the old Job Card's details): each step's share done, every material
 * required, issued and still to issue, and every document of the job, each a link. `path`: the job's plan or its Work
 * Order ("/job-plan/<id>", "/work-order/<id>"); null: closed
 */
export default function JobWhole({ path, onClose }) {
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    if (!path) return undefined;
    let on = true;
    setD(null); setFailed("");
    apiClient.get(`${path}/whole`).then((res) => on && setD(res.data)).catch((e) => on && setFailed(e?.message || "The job could not be read."));
    return () => { on = false; };
  }, [path]);
  const types = [...new Set((d?.documents || []).map((x) => x.docType))].sort((a, b) => place(a) - place(b));
  return (
    <Modal isOpen={!!path} onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="job-whole">
        <ModalHeader fontSize="md" pr={12}>
          {d ? <HStack spacing={2} flexWrap="wrap"><Text>{d.jobPlanNumber}: {d.productName}</Text><JobTypeBadge word={d.jobTypeWord} /><Text fontSize="sm" fontWeight="normal" color="gray.600">{d.clientName}, {n(d.targetQty)} pcs</Text></HStack> : "Job details"}
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={6}>
          {failed ? <Text fontSize="sm">{failed}</Text> : !d ? <Skeleton h="200px" /> : (
            <>
              <HStack mb={2} data-testid="job-whole-percent"><Progress value={d.progress.percent} size="sm" flex="1" borderRadius="full" colorScheme="blue" /><Text fontSize="sm" fontWeight="bold">{d.progress.percent}%</Text></HStack>
              <Table size="sm" data-testid="job-whole-steps">
                <Thead><Tr><Th {...th}>Step</Th><Th {...th} w="30%">Done</Th><Th {...th}>Now</Th></Tr></Thead>
                <Tbody>
                  {d.progress.steps.map((s) => (
                    <Tr key={s.key}><Td {...td}>{s.label}</Td>
                      <Td {...td}><HStack spacing={2}><Progress value={s.percent} size="xs" flex="1" borderRadius="full" colorScheme={s.percent === 100 ? "green" : "blue"} /><Text as="span" minW="2.4rem" textAlign="right">{s.percent}%</Text></HStack></Td>
                      <Td {...td}>{s.says}</Td></Tr>
                  ))}
                </Tbody>
              </Table>
              <Text {...title}>Material</Text>
              <Table size="sm" data-testid="job-whole-materials">
                <Thead><Tr><Th {...th}>Item</Th><Th {...th}>Required</Th><Th {...th}>Issued</Th><Th {...th}>Pending</Th><Th {...th}>Status</Th></Tr></Thead>
                <Tbody>
                  {d.materials.map((m, i) => (
                    <Tr key={i}><Td {...td}>{m.itemName || "-"}</Td><Td {...td}>{n(m.required)} {m.unit}</Td><Td {...td}>{m.atFloor ? "Kept on the floor" : `${n(m.issued)} ${m.unit}`}</Td>
                      <Td {...td}>{m.atFloor ? "-" : `${n(m.pending)} ${m.unit}`}</Td><Td {...td}>{m.status || "Not asked yet"}</Td></Tr>
                  ))}
                </Tbody>
              </Table>
              <Text {...title}>Documents</Text>
              <Table size="sm" data-testid="job-whole-documents">
                <Tbody>
                  {types.map((t) => (
                    <Tr key={t}><Td {...td} w="25%" fontWeight="semibold">{docTypeName(t)}</Td>
                      <Td {...td}><HStack spacing={3} flexWrap="wrap">
                        {d.documents.filter((x) => x.docType === t).map((x) => {
                          const to = docPageOf(t, x._id ?? x.id);
                          return (
                            <Box as="span" key={x._id ?? x.id}>
                              {to ? <Link color="blue.500" onClick={() => { onClose(); navigate(to); }}>{x.label}</Link> : x.label}
                              <Text as="span" color="gray.600">{` (${words(x.status)})`}</Text>
                            </Box>
                          );
                        })}
                      </HStack></Td></Tr>
                  ))}
                </Tbody>
              </Table>
            </>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}

/** The button that opens it, on a page of the job (its plan, its Work Order, its MR) */
export function JobWholeButton({ path, style }) {
  const { hasPermission } = usePermission();
  const [open, setOpen] = useState(false);
  if (!path || !hasPermission("jobcardgenerate_read")) return null;
  return (
    <Box>
      <CustomButton designType={3} onClick={() => setOpen(true)} style={style || { height: "1.5rem", fontSize: "0.75rem" }} data-testid="job-whole-open">Job details</CustomButton>
      <JobWhole path={open ? path : null} onClose={() => setOpen(false)} />
    </Box>
  );
}
