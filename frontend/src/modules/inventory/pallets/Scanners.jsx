import { useState } from "react";
import { Flex, Input, Tag, Text } from "@chakra-ui/react";
import { SCANNER_KEY } from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { formatDateTime } from "../../../shared/doc/format";
import { Act, Field, Grid, box, useAct, useDesk } from "./parts";

/**
 * The scanners and computers the store scans with (owner 2027-01-01): this one registered by a name; one that is lost or
 * given away is turned off and can't scan any more. System Settings says whether only registered ones may scan
 */
export default function Scanners() {
  const { hasPermission } = usePermission();
  const { data, error, reload } = useDesk("/scanners");
  const act = useAct(reload);
  const [name, setName] = useState("");
  const noRight = hasPermission("stockAdjustment_approve") ? "" : "You do not have the right to register scanners";
  const mine = data?.scanners.find((s) => s.thisOne);
  const register = () => act("/scanners", { name }, (made) => { localStorage.setItem(SCANNER_KEY, made.key); setName(""); });
  if (!data) return <Text fontSize="0.85rem" color="gray.500">{error || "Loading…"}</Text>;
  return (
    <>
      <Flex gap={3} align="flex-end" mb={3} wrap="wrap">
        <Field label="Name of this scanner"><Input {...box} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} isDisabled={!!mine} placeholder={mine ? mine.name : "Store scanner 1"} aria-label="Name of this scanner" data-testid="scanner-name" /></Field>
        <Act why={noRight || (mine ? `Registered as ${mine.name}` : name.trim() ? "" : "Write its name")} onClick={register} testId="scanner-register">Register this one</Act>
        <Text fontSize="0.75rem" color="gray.500" pb={1}>{data.registeredOnly ? "Only registered scanners may scan" : "Any computer may scan"}</Text>
      </Flex>
      {data.scanners.length > 0 ? <Grid testId="scanners-list" head={["Scanner", "", "Registered by", "Registered", "Last used", ""]} rows={data.scanners.map((s) => ({
        key: s.id, cells: [
          s.thisOne ? `${s.name} (this one)` : s.name, <Tag key="t" size="sm" colorScheme={s.status ? "green" : "red"}>{s.status ? "In use" : "Turned off"}</Tag>, s.by || "-", formatDateTime(s.at), s.lastUsedAt ? formatDateTime(s.lastUsedAt) : "-",
          <Act key="a" plain why={noRight} onClick={() => act(`/scanners/${s.id}`, { on: !s.status })} testId={`scanner-turn-${s.name}`}>{s.status ? "Turn off" : "Turn on"}</Act>,
        ],
      }))} /> : <Text fontSize="0.85rem" color="gray.500">None.</Text>}
    </>
  );
}
