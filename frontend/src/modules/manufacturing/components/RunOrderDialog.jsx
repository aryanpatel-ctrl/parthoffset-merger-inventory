import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay, Box, Button, Flex, HStack, Text } from "@chakra-ui/react";
import { FiArrowDown, FiArrowUp } from "react-icons/fi";
import { formatDate } from "../../../shared/doc/format.js";
import { stepWords, timeText } from "./floorWords";

/** The order of the steps starting on a machine that day, for whoever can't or won't drag */
export default function RunOrderDialog({ cell, onSave, onClose }) {
  const cancelRef = useRef();
  const [list, setList] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setList(cell?.steps ?? []); setError(null); }, [cell]);

  const move = (at, by) => {
    const next = [...list];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    setList(next);
  };
  const save = async () => {
    setBusy(true);
    try {
      await onSave(list);
    } catch (err) {
      setError(err?.message || "That could not be done");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog isOpen={!!cell} leastDestructiveRef={cancelRef} onClose={onClose}>
      <AlertDialogOverlay>
        <AlertDialogContent data-testid="run-order">
          <AlertDialogHeader fontSize="md">Run order: {cell?.machine}, {cell ? formatDate(cell.day) : ""}</AlertDialogHeader>
          <AlertDialogBody>
            {list.map((s, i) => (
              <Flex key={s._id} align="center" justify="space-between" py={1} borderBottom="1px solid" borderColor="border.default" data-testid="run-order-step">
                <Box fontSize="sm"><Text as="span" color="fg.subtle" mr={2}>{i + 1}</Text><Text as="span" fontWeight="medium">{s.job}</Text> {stepWords(s)}<Text as="span" color="fg.subtle"> · {timeText(s.totalMinutes)}</Text></Box>
                <HStack spacing={0}>
                  <Button size="xs" variant="ghost" px={1} minW="24px" aria-label={`Move ${s.job} earlier`} isDisabled={i === 0} onClick={() => move(i, -1)}><FiArrowUp /></Button>
                  <Button size="xs" variant="ghost" px={1} minW="24px" aria-label={`Move ${s.job} later`} isDisabled={i === list.length - 1} onClick={() => move(i, 1)}><FiArrowDown /></Button>
                </HStack>
              </Flex>
            ))}
            {error && <Text mt={2} fontSize="sm" color="indicator.red.fg">{error}</Text>}
          </AlertDialogBody>
          <AlertDialogFooter>
            <Button ref={cancelRef} size="sm" variant="ghost" onClick={onClose}>Back</Button>
            <Button size="sm" colorScheme="blue" ml={2} isLoading={busy} onClick={save}>Save the order</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
