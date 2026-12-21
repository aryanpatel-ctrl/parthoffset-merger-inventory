import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Link as RouterLink } from "react-router-dom";
import { Badge, Box, Flex, HStack, Link, SimpleGrid, Spinner, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { rowsOf } from "../../../../api/rows";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { CustomButton } from "../../../../shared/components/forms";

/** Where each gap's rows are fixed: their own form (paper, machine, ink, product) or the coating and lamination masters */
const LINKS = {
  paper: (id) => `/admin/paper/update/${id}`,
  machine: (id) => `/admin/machine/update/${id}`,
  ink: (id) => `/admin/ink-and-chemical/update/${id}`,
  product: (id) => `/admin/product/update/${id}`,
  "coating-lamination": () => "/admin/coating-lamination",
};

/** The screens' rights for the right a gap's records need to be made inactive (the server's names) */
const SCREEN_RIGHTS = { item_update: ["paper_update"], product_update: ["product_update"], coating_update: ["coating_update"], lamination_update: ["lamination_update"] };

/**
 * Master Data Check (owner 2026-12-12): at a glance, what is missing in the masters the job calculations read, what it
 * spoils, and each record to fix (a click opens its form). Nothing to do: says so. Owner 2026-12-13: a record never
 * used (no stock, document or job) is marked, and may be made inactive with a click (it stays on its Inactive tab)
 */
export default function MasterDataCheck() {
  const { showError, showSuccess } = useCustomToast();
  const { hasAnyPermission } = usePermission();
  const [gaps, setGaps] = useState(null);
  const [open, setOpen] = useState({});
  const [busy, setBusy] = useState(false);

  const load = () => {
    setGaps(null);
    apiClient.get("/master-data-check")
      .then((res) => setGaps(rowsOf(res)))
      .catch((e) => { showError("Master Data Check", e?.message || "The check could not be read"); setGaps([]); });
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  const mayRetire = (g) => !!g.retire && hasAnyPermission(SCREEN_RIGHTS[g.retire] ?? []);
  const retire = async (g, rows) => {
    setBusy(true);
    try {
      const res = await apiClient.post(`/master-data-check/${g.key}/retire`, { ids: rows.map((r) => r._id || r.id) });
      showSuccess("Made inactive", res?.message || `${rows.length} made inactive`);
      load();
    } catch (e) {
      showError("Not made inactive", e?.message || "The records could not be made inactive");
    } finally {
      setBusy(false);
    }
  };

  const total = (gaps || []).reduce((t, g) => t + (g.count || 0), 0);
  return (
    <Box p={4}>
      <Helmet><title>Master Data Check</title></Helmet>
      <Flex align="center" justify="space-between" mb={3}>
        <Box>
          <Text fontSize="lg" fontWeight="semibold">Master Data Check</Text>
          <Text fontSize="sm" color="fg.subtle">
            {gaps === null ? "Checking…" : total ? `${total} record${total === 1 ? "" : "s"} to fix` : "Nothing to fix: the masters the jobs read are complete"}
          </Text>
        </Box>
        <CustomButton onClick={load} style={{ height: "1.75rem", fontSize: "0.75rem" }}>Check again</CustomButton>
      </Flex>
      {gaps === null ? <Spinner size="sm" /> : (
        <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={3}>
          {gaps.map((g) => {
            const shown = open[g.key] ? g.rows : g.rows.slice(0, 8);
            return (
              <Box key={g.key} borderWidth="1px" borderRadius="md" p={3} data-testid={`check-${g.key}`}>
                <Flex align="center" justify="space-between">
                  <Text fontWeight="semibold" fontSize="sm">{g.title}</Text>
                  <Badge colorScheme={g.count ? "red" : "green"}>{g.count ? g.count : "OK"}</Badge>
                </Flex>
                <Text fontSize="xs" color="fg.subtle" mt={1}>{g.why}</Text>
                {g.count > 0 && g.unused > 0 && (
                  <Flex align="center" justify="space-between" mt={2} gap={2} wrap="wrap">
                    <Text fontSize="xs">{`${g.count - g.unused} in use · ${g.unused} never used`}</Text>
                    {g.retire && (
                      <Tooltip hasArrow label={mayRetire(g) ? "Records with no stock, document or job. They move to the Inactive tab of their master and can be activated again" : "You do not have the right to change these records"}>
                        <span>
                          <CustomButton
                            data-testid={`retire-${g.key}`}
                            isDisabled={!mayRetire(g) || busy}
                            onClick={() => retire(g, g.rows.filter((r) => !r.inUse))}
                            style={{ height: "1.5rem", fontSize: "0.7rem" }}
                          >
                            {`Make the ${g.unused} never used inactive`}
                          </CustomButton>
                        </span>
                      </Tooltip>
                    )}
                  </Flex>
                )}
                {g.count > 0 && (
                  <Box mt={2}>
                    {shown.map((r) => (
                      <HStack key={r._id || r.id} spacing={2}>
                        <Link as={RouterLink} to={LINKS[g.fix]?.(r._id || r.id) ?? "#"} fontSize="sm" color="blue.600">{r.name}</Link>
                        {!r.inUse && <Badge fontSize="9px" variant="subtle" colorScheme="gray">Never used</Badge>}
                      </HStack>
                    ))}
                    {g.rows.length > shown.length && (
                      <Link as="button" fontSize="xs" mt={1} onClick={() => setOpen((o) => ({ ...o, [g.key]: true }))}>{`Show all ${g.rows.length}`}</Link>
                    )}
                    {g.count > g.rows.length && <Text fontSize="xs" color="fg.subtle">{`The first ${g.rows.length} of ${g.count}`}</Text>}
                  </Box>
                )}
              </Box>
            );
          })}
        </SimpleGrid>
      )}
    </Box>
  );
}
