import { useEffect, useState } from "react";
import { Box, Input, ListItem, Table, Tbody, Td, Text, Th, Thead, Tr, UnorderedList } from "@chakra-ui/react";
import apiClient from "../../../../api/client";

const INPUT = { size: "xs", type: "number", min: "0", w: "5rem" };
// No sign or exponent in a count or a size (the other number boxes of the forms keep them out too); only the sizes take a point
const keysOf = (decimal) => (e) => { if (["e", "E", "+", "-"].includes(e.key) || (!decimal && e.key === ".")) e.preventDefault(); };
const Said = ({ text }) => (text ? <Text fontSize="10px" color="red.500" mt={1} maxW="9rem" whiteSpace="normal" lineHeight="1.2">{text}</Text> : null);
const shown = (v) => (v === null || v === undefined ? "" : v);

/**
 * The sheet as a technical check: the ArtWork revision each row was completed on, its pieces in one pack, the separated
 * sheet of a ganged sheet's rows, and what a person should look at. Warnings never stop Complete. The server works them
 * out from what is saved, so a new sheet has none until saved, and a completed one keeps them.
 */
export default function SheetChecks({ id, rows, onChange, readOnly, watch, errors = {} }) {
  const [warnings, setWarnings] = useState(null);
  const [failed, setFailed] = useState("");
  const ganged = rows.length > 1;

  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    setFailed("");
    apiClient.get(`/job-sheet-preparation/${id}/checks`)
      .then((res) => { if (live) setWarnings(res.data.warnings); })
      .catch((err) => { if (live) setFailed(err.message || "Could not read the checks"); });
    return () => { live = false; };
  }, [id, watch]);

  return (
    <Box w="100%" mt={3} data-testid="sheet-checks">
      <Text fontSize="sm" fontWeight="semibold">Technical Checks</Text>
      <Box overflowX="auto">
        <Table size="sm" variant="simple">
          <Thead>
            <Tr>
              <Th px={2}>ArtWork</Th><Th px={2}>Product</Th><Th px={2}>Revision</Th><Th px={2}>Pieces In One Pack</Th>
              {ganged && <><Th px={2}>Separated Width (in)</Th><Th px={2}>Separated Length (in)</Th><Th px={2}>From One Printed Sheet</Th></>}
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((r, i) => (
              <Tr key={r.artWorkId || i}>
                <Td px={2} fontSize="xs">{r.artWorkNo}</Td>
                <Td px={2} fontSize="xs">{r.productName}</Td>
                <Td px={2} fontSize="xs">{r.artworkRevision || "At Complete"}</Td>
                <Td px={2}><Input {...INPUT} aria-label={`Pieces in one pack row ${i + 1}`} isReadOnly={readOnly} isInvalid={!!errors[`check_${i}_pieces`]} onKeyDown={keysOf(false)} value={shown(r.piecesPerPack)} onChange={(e) => onChange(i, "piecesPerPack", e.target.value)} /><Said text={errors[`check_${i}_pieces`]} /></Td>
                {ganged && (
                  <>
                    <Td px={2}><Input {...INPUT} aria-label={`Separated width row ${i + 1}`} isReadOnly={readOnly} isInvalid={!!errors[`check_${i}_width`]} onKeyDown={keysOf(true)} value={shown(r.separatedWidthIn)} onChange={(e) => onChange(i, "separatedWidthIn", e.target.value)} /><Said text={errors[`check_${i}_width`]} /></Td>
                    <Td px={2}><Input {...INPUT} aria-label={`Separated length row ${i + 1}`} isReadOnly={readOnly} isInvalid={!!errors[`check_${i}_length`]} onKeyDown={keysOf(true)} value={shown(r.separatedLengthIn)} onChange={(e) => onChange(i, "separatedLengthIn", e.target.value)} /><Said text={errors[`check_${i}_length`]} /></Td>
                    <Td px={2}><Input {...INPUT} aria-label={`Sheets from one printed sheet row ${i + 1}`} isReadOnly={readOnly} isInvalid={!!errors[`check_${i}_sheets`]} onKeyDown={keysOf(false)} value={shown(r.separatedSheetsPerParent)} onChange={(e) => onChange(i, "separatedSheetsPerParent", e.target.value)} /><Said text={errors[`check_${i}_sheets`]} /></Td>
                  </>
                )}
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      {failed && <Text fontSize="xs" color="red.600" mt={1}>{failed}</Text>}
      {!id && <Text fontSize="xs" color="gray.600" mt={1}>The checks run once the sheet is saved.</Text>}
      {id && warnings?.length === 0 && <Text fontSize="xs" color="gray.600" mt={1}>Nothing to look at on this sheet as it is saved.</Text>}
      {!!warnings?.length && (
        <Box mt={1}>
          <Text fontSize="xs" color="orange.700">{`${warnings.length} to look at. These never stop Complete, and Complete keeps them on record.`}</Text>
          <UnorderedList fontSize="xs" color="orange.700" ml={4}>
            {warnings.map((w) => <ListItem key={w}>{w}</ListItem>)}
          </UnorderedList>
        </Box>
      )}
    </Box>
  );
}
