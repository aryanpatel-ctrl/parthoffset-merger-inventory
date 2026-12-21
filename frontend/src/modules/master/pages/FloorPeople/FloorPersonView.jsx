import { useEffect, useState } from "react";
import { Box, SimpleGrid, Spinner, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";

const PATH = "/inventory/floor-people";

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children || "-"}</Text>
  </Box>
);

/**
 * One shop-floor person, read only (the list's View, owner 2026-11-17): what the list shows and what it leaves out, the
 * user they also sign in as and the work centres they may run
 */
export default function FloorPersonView({ id }) {
  const [person, setPerson] = useState(null);
  const [error, setError] = useState(null);
  // The roles' words: the server's (its options), never typed here (owner 2026-11-21)
  const [roles, setRoles] = useState([]);
  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setRoles(res.data?.roles || [])).catch(() => setRoles([]));
  }, []);

  useEffect(() => {
    let live = true;
    setPerson(null);
    setError(null);
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setPerson(res.data); })
      .catch((err) => { if (live) setError(err.message || "Could not open the person"); });
    return () => { live = false; };
  }, [id]);

  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!person) return <Spinner size="sm" />;
  return (
    <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4} data-testid="floor-person-view">
      <Field label="Code">{person.code}</Field>
      <Field label="Name">{person.name}</Field>
      <Field label="Plant">{person.plantName}</Field>
      <Field label="Department">{person.departmentName}</Field>
      <Field label="Role">{roles.find((r) => r.value === person.role)?.label || person.role}</Field>
      <Field label="Mobile">{person.mobile || "-"}</Field>
      <Field label="Also signs in as">{person.userName || "No login"}</Field>
      <Field label="Employee Status">{person.status === 1 ? "Active" : "Inactive"}</Field>
      <Box gridColumn={{ md: "span 2" }}>
        <Field label="Machines they run">
          {(person.workCentres || []).map((w) => w.name).join(", ")}
        </Field>
      </Box>
      <Box gridColumn={{ md: "span 2" }}>
        <Field label="Skills">
          {(person.skills || []).map((k) => `${k.label}${k.validUntil ? ` (until ${new Date(`${k.validUntil}T00:00:00`).toLocaleDateString("en-IN")})` : ""}`).join(", ") || "-"}
        </Field>
      </Box>
    </SimpleGrid>
  );
}
