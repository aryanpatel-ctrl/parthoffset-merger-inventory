/**
 * The Job Sheet's paper, picked from the paper master (owner 2026-11-11), in a popup (owner 2026-12-02: the dropdown
 * said too little): a search bar; the papers of the sheet's Paper Type and GSM (or every paper, unticked); each with its
 * code, name, quality, GSM, size in inches and cm, mill, caliper and finish, and its stock in each warehouse with what
 * is held for jobs and what is free; those in stock first. A picked paper is one item, sent as paperItemId. A size not
 * in the master is added there first.
 *
 *   <PaperPicker quality="FBB" gsm={350} value={paperItemId} code={paperCode} onPick={(paper) => …} />
 *   onPick gets { id, code, quality, gsm, mill, widthIn, lengthIn }
 */
import { useEffect, useMemo, useState } from "react";
import {
  Badge, Box, Button, Checkbox, Flex, IconButton, Input, InputGroup, InputLeftElement, Modal, ModalBody, ModalContent,
  ModalFooter, ModalHeader, ModalOverlay, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr,
} from "@chakra-ui/react";
import { ChevronRightIcon, CloseIcon, SearchIcon } from "@chakra-ui/icons";
import apiClient from "../../../../api/client";
import { fetchCachedDropdown } from "../../../../hooks/useDropdownData";

const idOf = (p) => String(p?._id ?? p?.id ?? "");
// The paper list answers a size as "23.00 (584.20 mm)": its inches are the leading number
const inches = (v) => { const n = parseFloat(String(v ?? "")); return Number.isFinite(n) && n > 0 ? n : null; };
const sizeOf = (p) => ({ widthIn: inches(p.sizeWidth ?? p.widthIn), lengthIn: inches(p.sizeLength ?? p.lengthIn) });
const num = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 });
const cm = (inch) => (inch ? (inch * 2.54).toFixed(1) : "-");
const codeOf = (p) => p.code || p.paperCode || "";
const TH = { fontSize: "0.7rem", fontWeight: "bold", py: 2.5, px: 2, whiteSpace: "nowrap", textTransform: "uppercase", color: "gray.600" };

export default function PaperPicker({ quality, gsm, value, code, onPick, isReadOnly = false, isDisabled = false }) {
  const [papers, setPapers] = useState([]);
  // Stock per paper code: { quantity, reserved, free, uom, locations: [{ name, quantity, reserved, free, held }] };
  // null while loading, an empty map when the user may not read stock (the list shows without it)
  const [stockByCode, setStockByCode] = useState(null);
  const [isOpen, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [onlyMatching, setOnlyMatching] = useState(true);
  const [inStockOnly, setInStockOnly] = useState(false);

  useEffect(() => {
    let live = true;
    fetchCachedDropdown("/paper", { status: 1 }).then((rows) => { if (live) setPapers(Array.isArray(rows) ? rows : []); });
    apiClient.get("/inventory/stock/by-location?itemType=paper")
      .then((res) => {
        const rows = Array.isArray(res?.data) ? res.data : res?.data?.data || [];
        if (live) setStockByCode(new Map(rows.map((r) => [r.itemCode, r])));
      })
      .catch(() => { if (live) setStockByCode(new Map()); });
    return () => { live = false; };
  }, []);

  const wantedQuality = String(quality || "").trim().toLowerCase();
  const wantedGsm = Number(gsm) || null;
  const waiting = !wantedQuality || !wantedGsm;
  const stockOf = (p) => stockByCode?.get(codeOf(p)) ?? null;
  const matches = (p) => (!wantedQuality || String(p.quality || "").trim().toLowerCase() === wantedQuality) && (!wantedGsm || Number(p.gsm) === wantedGsm);

  const chosen = papers.find((p) => idOf(p) === String(value || "") || (code && codeOf(p) === code));

  const rows = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return papers
      .map((p) => ({ p, ...sizeOf(p), stock: stockByCode?.get(codeOf(p)) ?? null }))
      .filter((r) => r.widthIn && r.lengthIn)
      .filter((r) => !onlyMatching || matches(r.p) || idOf(r.p) === idOf(chosen))
      .filter((r) => !inStockOnly || (r.stock?.quantity ?? 0) > 0)
      .filter((r) => {
        if (!words.length) return true;
        const hay = [codeOf(r.p), r.p.name, r.p.quality, r.p.mill, `${r.p.gsm} gsm`, `${r.widthIn}x${r.lengthIn}`, `${r.widthIn} x ${r.lengthIn}`, r.p.finish]
          .filter(Boolean).join(" ").toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => ((b.stock?.free ?? 0) > 0) - ((a.stock?.free ?? 0) > 0) || ((b.stock?.quantity ?? 0) > 0) - ((a.stock?.quantity ?? 0) > 0)
        || a.widthIn - b.widthIn || a.lengthIn - b.lengthIn || codeOf(a.p).localeCompare(codeOf(b.p)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [papers, stockByCode, search, onlyMatching, inStockOnly, wantedQuality, wantedGsm, chosen]);

  const pick = (p) => {
    onPick?.({ id: idOf(p), code: codeOf(p), quality: p.quality, gsm: Number(p.gsm), mill: p.mill || "", ...sizeOf(p) });
    setOpen(false);
  };
  const close = () => { setOpen(false); setSearch(""); };

  const chosenSize = chosen ? sizeOf(chosen) : null;
  const chosenStock = chosen ? stockOf(chosen) : null;
  const fieldText = chosen
    ? [`${chosenSize.widthIn} × ${chosenSize.lengthIn} in`, `${chosen.quality || ""} ${chosen.gsm || ""} GSM`.trim(), codeOf(chosen), chosen.mill || null,
      stockByCode?.size ? (chosenStock?.free > 0 ? `${num(chosenStock.free)} free` : "no free stock") : null].filter(Boolean).join(" · ")
    : waiting ? "Choose the Paper Type and an ArtWork first" : "Select Paper";
  const locked = isDisabled || isReadOnly || (waiting && !chosen);

  return (
    <Box data-testid="paper-picker" w="100%">
      <Flex
        as="button" type="button" w="100%" h="1.5rem" px={2} align="center" justify="space-between" gap={2}
        border="1px solid" borderColor="gray.200" borderRadius="md" bg={locked ? "gray.50" : "white"} fontSize="0.75rem"
        color={chosen ? "gray.800" : "gray.500"} cursor={locked ? "not-allowed" : "pointer"} textAlign="left"
        _hover={locked ? {} : { borderColor: "blue.400" }} onClick={() => { if (!locked) setOpen(true); }}
        aria-disabled={locked} data-testid="paper-picker-open"
      >
        <Text as="span" noOfLines={1} title={fieldText}>{fieldText}</Text>
        {!isReadOnly && <ChevronRightIcon color="gray.500" flexShrink={0} />}
      </Flex>
      {chosen && wantedQuality && String(chosen.quality || "").trim().toLowerCase() !== wantedQuality && (
        <Text fontSize="10px" color="red.600" mt="1px" data-testid="paper-mismatch">{`The chosen paper is ${chosen.quality}, not the Paper Type ${quality}: choose the paper again`}</Text>
      )}
      {!waiting && !isReadOnly && (
        <Text fontSize="10px" color="gray.600" mt="1px">{`${quality} · ${gsm} GSM papers from the paper master: click to see each one's size, mill and stock`}</Text>
      )}

      <Modal isOpen={isOpen} onClose={close} size="6xl" scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent maxW="95vw" h="85vh" borderRadius="xl" overflow="hidden" data-testid="paper-picker-modal">
          <ModalHeader py={3.5} px={5} borderBottom="1px solid" borderColor="gray.100" bg="gray.50">
            <Flex justify="space-between" align="center" gap={3}>
              <Box>
                <Text fontSize="md" fontWeight="bold" color="gray.800">Select Paper</Text>
                <Text fontSize="xs" fontWeight="normal" color="gray.600">
                  {waiting ? "Every paper of the paper master" : `The sheet asks ${quality} · ${gsm} GSM (its Paper Type and the ArtWork's GSM)`}
                </Text>
              </Box>
              <Flex align="center" gap={3}>
                <Badge colorScheme="blue" variant="subtle" fontSize="xs" px={2} borderRadius="full">{`${rows.length} paper${rows.length === 1 ? "" : "s"}`}</Badge>
                <IconButton aria-label="Close" icon={<CloseIcon boxSize={3} />} size="sm" variant="ghost" onClick={close} />
              </Flex>
            </Flex>
          </ModalHeader>
          <ModalBody p={4} display="flex" flexDirection="column" gap={3} minH={0}>
            <Flex gap={4} align="center" wrap="wrap" flexShrink={0}>
              <InputGroup size="sm" flex="1" minW="16rem">
                <InputLeftElement pointerEvents="none"><SearchIcon color="gray.400" /></InputLeftElement>
                <Input autoFocus placeholder="Search by code, name, quality, GSM, size (23x36) or mill" value={search} onChange={(e) => setSearch(e.target.value)}
                  borderRadius="md" focusBorderColor="blue.500" data-testid="paper-search" />
              </InputGroup>
              {!waiting && (
                <Checkbox size="sm" isChecked={onlyMatching} onChange={(e) => setOnlyMatching(e.target.checked)} data-testid="paper-only-matching">
                  {`Only ${quality} · ${gsm} GSM`}
                </Checkbox>
              )}
              <Checkbox size="sm" isChecked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} isDisabled={!stockByCode?.size} data-testid="paper-in-stock">In stock only</Checkbox>
            </Flex>
            {stockByCode && !stockByCode.size && (
              <Text fontSize="xs" color="gray.600" flexShrink={0}>Stock is not shown: no paper is in stock, or you may not read stock.</Text>
            )}
            <Box flex="1" minH={0} overflowY="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
              <Table size="sm" variant="simple">
                <Thead bg="gray.50" position="sticky" top={0} zIndex={1}>
                  <Tr>
                    <Th {...TH}>Code</Th>
                    <Th {...TH}>Paper</Th>
                    <Th {...TH}>Quality</Th>
                    <Th {...TH} isNumeric>GSM</Th>
                    <Th {...TH}>Size (inch)</Th>
                    <Th {...TH}>Size (cm)</Th>
                    <Th {...TH}>Mill</Th>
                    <Th {...TH}>Caliper</Th>
                    <Th {...TH}>Finish</Th>
                    <Th {...TH}>Stock by warehouse</Th>
                    <Th {...TH} isNumeric>In stock</Th>
                    <Th {...TH} isNumeric>Held for jobs</Th>
                    <Th {...TH} isNumeric>Free</Th>
                    <Th {...TH} />
                  </Tr>
                </Thead>
                <Tbody>
                  {rows.map(({ p, widthIn, lengthIn, stock }) => {
                    const isChosen = idOf(p) === idOf(chosen);
                    const off = !matches(p);
                    return (
                      <Tr key={idOf(p)} cursor="pointer" bg={isChosen ? "blue.50" : undefined} _hover={{ bg: isChosen ? "blue.100" : "gray.50" }}
                        onClick={() => pick(p)} data-testid={`paper-row-${codeOf(p)}`}>
                        <Td px={2} fontSize="xs" fontWeight="semibold" whiteSpace="nowrap">{codeOf(p)}</Td>
                        <Td px={2} fontSize="xs" maxW="16rem"><Text noOfLines={2} title={p.name}>{p.name || "-"}</Text></Td>
                        <Td px={2} fontSize="xs" color={off && wantedQuality && String(p.quality || "").trim().toLowerCase() !== wantedQuality ? "orange.600" : undefined}>{p.quality || "-"}</Td>
                        <Td px={2} fontSize="xs" isNumeric color={off && wantedGsm && Number(p.gsm) !== wantedGsm ? "orange.600" : undefined}>{p.gsm || "-"}</Td>
                        <Td px={2} fontSize="xs" whiteSpace="nowrap" fontWeight="semibold">{`${widthIn} × ${lengthIn}`}</Td>
                        <Td px={2} fontSize="xs" whiteSpace="nowrap" color="gray.600">{`${cm(widthIn)} × ${cm(lengthIn)}`}</Td>
                        <Td px={2} fontSize="xs">{p.mill || "-"}</Td>
                        <Td px={2} fontSize="xs">{p.caliper || "-"}</Td>
                        <Td px={2} fontSize="xs">{p.finish || "-"}</Td>
                        <Td px={2} fontSize="xs">
                          {stock?.locations?.length ? (
                            <Flex gap={1} wrap="wrap">
                              {stock.locations.map((l) => (
                                <Tooltip key={`${l.code}-${l.plant}`} label={`${l.name}${l.plant ? ` (${l.plant})` : ""}: ${num(l.quantity)} in stock, ${num(l.reserved)} held for jobs, ${num(l.free)} free${l.held ? `, ${num(l.held)} in QC or on hold` : ""}`} hasArrow>
                                  <Badge variant="subtle" colorScheme={l.free > 0 ? "green" : l.held ? "orange" : "gray"} fontSize="10px" textTransform="none" fontWeight="medium">
                                    {`${l.name}: ${num(l.quantity)}`}
                                  </Badge>
                                </Tooltip>
                              ))}
                            </Flex>
                          ) : <Text as="span" color="gray.500">{stockByCode ? "No stock" : "…"}</Text>}
                        </Td>
                        <Td px={2} fontSize="xs" isNumeric>{stock ? num(stock.quantity) : "-"}</Td>
                        <Td px={2} fontSize="xs" isNumeric color={stock?.reserved > 0 ? "orange.600" : undefined}>{stock ? num(stock.reserved) : "-"}</Td>
                        <Td px={2} fontSize="xs" isNumeric fontWeight="semibold" color={stock?.free > 0 ? "green.600" : "gray.500"}>{stock ? `${num(stock.free)} ${stock.uom || ""}`.trim() : "-"}</Td>
                        <Td px={2}>
                          {isChosen ? <Badge colorScheme="blue">Chosen</Badge> : <Button size="xs" colorScheme="blue" variant="outline" onClick={(e) => { e.stopPropagation(); pick(p); }}>Select</Button>}
                        </Td>
                      </Tr>
                    );
                  })}
                  {!rows.length && (
                    <Tr>
                      <Td colSpan={14} py={8} textAlign="center" fontSize="sm" color="gray.600">
                        {search ? `No paper matches "${search}"` : waiting ? "No paper with a size in the paper master"
                          : `No ${quality} ${gsm} GSM paper with a size in the paper master: add it, or untick "Only ${quality} · ${gsm} GSM"`}
                      </Td>
                    </Tr>
                  )}
                </Tbody>
              </Table>
            </Box>
          </ModalBody>
          <ModalFooter py={3} borderTop="1px solid" borderColor="gray.100" justifyContent="space-between">
            <Text fontSize="xs" color="gray.600">Papers with free stock first. Held for jobs: stock other jobs' MRs already hold.</Text>
            <Button size="sm" variant="ghost" onClick={close}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
