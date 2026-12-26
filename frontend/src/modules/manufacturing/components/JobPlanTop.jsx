import {
  Box, Checkbox, Divider, Flex, FormControl, Grid, GridItem, HStack, SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";

const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const list = (v) => (v || []).join(", ") || "-";
const box = { height: "1.85rem", fontSize: "0.85rem" };
const line = "1px solid #CBD5E0";

/** The ways a paper sheet is cut, as the old card drew them: its columns and rows, the pieces it gives */
const CUTS = [
  { id: "1x1", pieces: 1, label: "1/1 (No cut)", columns: "1fr", rows: "1fr" },
  { id: "1/2", pieces: 2, label: "1/2 (1 cut)", columns: "1fr 1fr", rows: "1fr" },
  { id: "1x3", pieces: 3, label: "1/3 (2 cuts)", sub: "Vertical", columns: "1fr 1fr 1fr", rows: "1fr" },
  { id: "2x2", pieces: 4, label: "1/4 (3 cuts)", columns: "1fr 1fr", rows: "1fr 1fr" },
  { id: "lshape", pieces: 3, label: "1/3 (2 cuts)", sub: "L shape", columns: "1fr 1fr", rows: "1fr 1fr", tall: 1 },
  { id: "3rows", pieces: 3, label: "1/3 (2 cuts)", sub: "Horizontal", columns: "1fr", rows: "1fr 1fr 1fr" },
  { id: "2x3", pieces: 6, label: "1/6 (5 cuts)", columns: "1fr 1fr 1fr", rows: "1fr 1fr" },
  { id: "2x4", pieces: 8, label: "1/8 (7 cuts)", columns: "repeat(4, 1fr)", rows: "1fr 1fr" },
];

/** A paper sheet's cut chosen by its picture; its number typed when it is none of them */
function PaperCut({ value, pattern, onPick, mayChange }) {
  // No picture kept: the only one of that many pieces
  const same = CUTS.filter((c) => c.pieces === Number(value));
  const chosen = pattern || (same.length === 1 ? same[0].id : null);
  return (
    <Box border="1px solid #E2E8F0" borderRadius="md" overflow="hidden" data-testid="plan-cut">
      <Box px={4} py={2} bg="gray.50" borderBottom="1px solid #E2E8F0"><Text fontSize="sm" fontWeight="bold" color="gray.500" textTransform="uppercase">Paper cut</Text></Box>
      <Flex px={4} py={3} gap={8} align="center" wrap={{ base: "wrap", md: "nowrap" }}>
        <VStack align="flex-start" spacing={0} w="100px" flexShrink={0}>
          <Text fontSize="xs" fontWeight="bold" color="gray.400" textTransform="uppercase">Cut value</Text>
          <CustomInput type={mayChange ? "number" : "text"} min={1} value={value} onChange={(e) => onPick(e.target.value, "")} isReadOnly={!mayChange} aria-label="Paper cut" data-testid="plan-paper-cut"
            style={{ height: "2.4rem", fontSize: "1.6rem", fontWeight: 700 }} />
          <Text fontSize="xs" color="gray.400">pieces / sheet</Text>
        </VStack>
        <Flex gap={4} overflowX="auto" pt={1} pb={1} role="radiogroup" aria-label="How the paper is cut">
          {CUTS.map((c) => {
            const on = chosen === c.id;
            const cells = c.tall === undefined ? c.pieces : 3;
            return (
              <VStack key={c.id} as="button" type="button" role="radio" aria-checked={on} aria-label={`${c.label}${c.sub ? ` ${c.sub}` : ""}`} disabled={!mayChange} data-testid={`plan-cut-${c.id}`}
                spacing={1} minW="64px" cursor={mayChange ? "pointer" : "default"} onClick={() => mayChange && onPick(String(c.pieces), c.id)}>
                <Box w="50px" h="50px" p={2} bg="white" border="2px solid" borderColor={on ? "blue.400" : "gray.200"} borderRadius="md" color={on ? "blue.400" : "gray.300"} boxShadow={on ? "0 0 0 1px #4299E1" : "sm"}>
                  <Grid h="100%" w="100%" templateColumns={c.columns} templateRows={c.rows} borderTop="1px solid" borderLeft="1px solid" borderColor="inherit">
                    {Array.from({ length: cells }, (_, i) => <Box key={i} gridRow={c.tall === i ? "span 2" : undefined} borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" />)}
                  </Grid>
                </Box>
                <Text fontSize="10px" fontWeight="bold" whiteSpace="nowrap" color={on ? "blue.500" : "gray.500"}>{c.label}</Text>
                {c.sub && <Text fontSize="9px" color={on ? "blue.400" : "gray.500"} mt={-1}>{c.sub}</Text>}
              </VStack>
            );
          })}
        </Flex>
      </Flex>
    </Box>
  );
}

/** A size "18x23" (inch) as its two boxes */
const Size = ({ label, value }) => {
  const [a = "", b = ""] = String(value || "").split(/\s*[x×X]\s*/);
  return (
    <FormControl><CustomFormLabel>{label}</CustomFormLabel>
      <HStack spacing={2}>
        <CustomInput value={a || "-"} isReadOnly aria-label={`${label} length`} style={{ ...box, maxWidth: "90px" }} /><Text color="gray.400" fontSize="sm">x</Text>
        <CustomInput value={b || "-"} isReadOnly aria-label={`${label} width`} style={{ ...box, maxWidth: "90px" }} />
      </HStack></FormControl>
  );
};
const Read = ({ label, value, big, testId }) => (
  <FormControl><CustomFormLabel>{label}</CustomFormLabel><CustomInput value={value ?? "-"} title={String(value ?? "")} isReadOnly data-testid={testId} style={big ? { height: "2.1rem", fontSize: "1.35rem", fontWeight: 700 } : box} /></FormControl>
);

/**
 * The top of the Job Plan as the old Job Card showed it (owner 2026-12-26: its users are used to it): the paper and sheet
 * sizes in inch and cm, the sheets with the extra ones and the trim waste, the paper, and the cut chosen by its picture
 */
export function PaperTop({ plan, head, setHead, mayChange, bySteps }) {
  const job = plan.job || {};
  const paper = job.paper || {};
  const set = (k) => (e) => setHead((h) => ({ ...h, [k]: e.target.value }));
  return (
    <Box border="1px solid" borderColor="gray.200" borderRadius="md" p={{ base: 3, md: 4 }} mt={4} w="100%" data-testid="plan-paper-top">
      <Grid templateColumns={{ base: "1fr", lg: "1.1fr 1.3fr 1px 0.8fr" }} columnGap={{ base: 6, lg: 8 }} rowGap={6} alignItems="start">
        <SimpleGrid columns={2} spacing={5}>
          <Size label="Paper size (inch)" value={paper.sizeIn} /><Size label="Paper size (cm)" value={paper.sizeCm} />
          <Size label="Sheet size (inch)" value={job.sheetSizeIn} /><Size label="Sheet size (cm)" value={job.sheetSizeCm} />
        </SimpleGrid>
        <SimpleGrid columns={{ base: 2, md: 3 }} spacing={5}>
          <Read label="Paper sheet qty" value={n(plan.paperSheets)} big testId="plan-paper-sheets" />
          <FormControl><CustomFormLabel>Trim waste</CustomFormLabel><CustomInput value={head.trimWaste} onChange={set("trimWaste")} isReadOnly={!mayChange} maxLength={20} aria-label="Trim waste" data-testid="plan-trim-waste" style={box} /></FormControl>
          <Box display={{ base: "none", md: "block" }} />
          <Read label="Job sheet qty" value={n(bySteps ? plan.netSheets : plan.grossSheets - plan.extraSheets)} testId="plan-job-sheets" />
          {/* Counted by each step's yield and setup loss: the extra comes from the route, not typed here */}
          <FormControl><CustomFormLabel>Extra sheet</CustomFormLabel>
            <CustomInput type={mayChange && !bySteps ? "number" : "text"} min={0} value={bySteps ? n(plan.printingSheets - plan.netSheets) : head.extraSheets} onChange={set("extraSheets")} isReadOnly={!mayChange || bySteps} aria-label="Extra sheets" data-testid="plan-extra-sheets" style={box} /></FormControl>
          <Read label="Total job sheet qty" value={n(plan.printingSheets)} testId="plan-printing-sheets" />
        </SimpleGrid>
        <GridItem display={{ base: "none", lg: "block" }} h="100%"><Divider orientation="vertical" h="100%" borderColor="gray.200" /></GridItem>
        <SimpleGrid columns={2} spacing={5}>
          <Read label="Paper type" value={paper.paperTypeName} /><Read label="GSM" value={paper.gsm} />
          <Read label="Quality" value={paper.quality} /><Read label="Mill" value={paper.mill} />
        </SimpleGrid>
      </Grid>
      <Box mt={5}>
        <PaperCut value={head.paperCut} pattern={head.paperCutPattern} mayChange={mayChange} onPick={(paperCut, paperCutPattern) => setHead((h) => ({ ...h, paperCut, paperCutPattern }))} />
      </Box>
    </Box>
  );
}

const INKS = [["C", "cyan.500"], ["M", "pink.500"], ["Y", "yellow.400"], ["K", "black"]];
const tick = (color) => ({ "& span.chakra-checkbox__control[data-checked]": { bg: `${color} !important`, borderColor: `${color} !important`, color: "white", opacity: "1 !important" }, "& .chakra-checkbox__label": { opacity: "1 !important" } });

/** One side's colours, ticked as on the old card */
const Colours = ({ label, side }) => (
  <Box py={2} data-testid={`plan-colours-${label.toLowerCase()}`}>
    <Text fontSize="sm" fontWeight="bold" color="#4C585B" mb={1}>Printing {label} :</Text>
    <HStack spacing={4} flexWrap="wrap">
      {INKS.map(([k, color]) => <Checkbox key={k} isChecked={(side.colours || []).includes(k)} isReadOnly sx={tick(color)}>{k}</Checkbox>)}
      <Checkbox isChecked={(side.pantones || []).length > 0} isReadOnly sx={tick("blue.500")}>PANTONE{side.pantones?.length > 0 && <Text as="span" fontSize="0.85rem">{` : ${side.pantones.join(" + ")}`}</Text>}</Checkbox>
    </HStack>
  </Box>
);

/** Both sides as the old card showed them: the colours ticked, the plates counted, then one row a side with what comes after printing beside them */
export function SidesTop({ job }) {
  if (!job?.front || !job?.back) return null;
  const { front, back, processes: p = {} } = job;
  const after = [
    ["Die cut", p.dieCut && "Yes"], ["Emboss", (p.emboss || []).join(", ")], ["Die cut with emboss", p.dieCutEmboss && "Yes"], ["Pasting", p.pasting], ["B2B pasting", p.backToBackPasting && "Yes"],
    ["Window pasting", p.windowPasting && "Yes"], ["Cutting", p.cutting && "Yes"], ["Folding", p.folding && "Yes"], ["Binding", (p.binding || []).join(", ")], ["Other", (p.other || []).join(", ")],
  ].filter(([, v]) => v);
  const counts = [["Front colours", front.colourCount], ["Back colours", back.colourCount], ["Front printing plates", front.printingPlates], ["Back printing plates", back.printingPlates],
    ["Front coating plates", front.coatingPlates], ["Back coating plates", back.coatingPlates], ["Front pages", front.pages], ["Back pages", back.pages]].filter(([label, v]) => v || !/pages/.test(label));
  const cell = { border: line, px: 2, py: 1, fontSize: "0.8rem" };
  return (
    <Box mt={3} data-testid="plan-sides-top">
      <Colours label="Front" side={front} />
      <Colours label="Back" side={back} />
      <Flex wrap="wrap" gap={5} my={3}>{counts.map(([label, v]) => <Text key={label} fontSize="sm"><b>{label}:</b> {v || 0}</Text>)}</Flex>
      <Box overflowX="auto">
        <Table size="sm" border={line} data-testid="job-sides">
          <Thead bg="gray.100"><Tr>{["Side", "Coating", "Lamination", "Foils", "Spot UV", ...after.map(([label]) => label)].map((h) => <Th key={h} {...cell}>{h}</Th>)}</Tr></Thead>
          <Tbody>
            {[["Front", front], ["Back", back]].map(([label, s], i) => (
              <Tr key={label}>
                <Td {...cell}>{label}</Td><Td {...cell}>{list(s.coatings)}</Td><Td {...cell}>{list(s.laminations)}</Td><Td {...cell}>{list(s.foils)}</Td><Td {...cell}>{s.spotUv ? "Yes" : "-"}</Td>
                {i === 0 && after.map(([h, v]) => <Td key={h} {...cell} rowSpan={2} verticalAlign="middle" textAlign="center">{v}</Td>)}
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
    </Box>
  );
}
