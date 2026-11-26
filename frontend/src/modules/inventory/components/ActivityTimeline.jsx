import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Badge,
  Box,
  Button,
  Flex,
  Spinner,
  Text,
  Tooltip,
} from "@chakra-ui/react";
import { FiGitBranch, FiPlus, FiFileText, FiDollarSign, FiCheck, FiX, FiMail, FiAlertTriangle, FiBell, FiClock, FiLink, FiEye, FiUserMinus, FiUserPlus, FiEdit3, FiMessageCircle, FiRepeat, FiTruck } from "react-icons/fi";
import { viewUrlOf } from "../utils/docLifecycle";
import { apiClient } from "../../../api/client";
import { companyTimeZone, zoneLabel } from "../../../utils/companyTime";

// All times are shown in Indian Standard Time, whatever the browser's time zone
const IST_FORMAT = () => new Intl.DateTimeFormat("en-IN", {
  timeZone: companyTimeZone(),
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const formatIST = (iso) => (iso ? `${IST_FORMAT().format(new Date(iso))} ${zoneLabel()}` : "");

const relativeTime = (iso, now) => {
  if (!iso) return "";
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.round(days / 365);
  return `${years} year${years === 1 ? "" : "s"} ago`;
};

// Icon for prominent entries; other entries get a small dot
const ENTRY_ICONS = {
  approved: { icon: FiCheck, color: "green.600", bg: "green.50" },
  rejected: { icon: FiX, color: "red.600", bg: "red.50" },
  cancelled: { icon: FiX, color: "red.600", bg: "red.50" },
  created: { icon: FiPlus, color: "gray.600", bg: "gray.100" },
  rfq: { icon: FiFileText, color: "blue.600", bg: "blue.50" },
  quote: { icon: FiDollarSign, color: "purple.600", bg: "purple.50" },
  // Supplier communication (RFQ)
  email: { icon: FiMail, color: "blue.600", bg: "blue.50" },
  email_failed: { icon: FiAlertTriangle, color: "red.600", bg: "red.50" },
  reminder: { icon: FiBell, color: "orange.600", bg: "orange.50" },
  declined: { icon: FiX, color: "red.600", bg: "red.50" },
  deadline: { icon: FiClock, color: "purple.600", bg: "purple.50" },
  link: { icon: FiLink, color: "gray.600", bg: "gray.100" },
  sent: { icon: FiMail, color: "blue.600", bg: "blue.50" },
  received: { icon: FiCheck, color: "teal.600", bg: "teal.50" },
  viewed: { icon: FiEye, color: "gray.500", bg: "gray.50" },
  supplier_added: { icon: FiUserPlus, color: "blue.600", bg: "blue.50" },
  withdrawn: { icon: FiUserMinus, color: "gray.600", bg: "gray.100" },
  revision: { icon: FiEdit3, color: "orange.600", bg: "orange.50" },
  whatsapp: { icon: FiMessageCircle, color: "green.600", bg: "green.50" },
  // Purchase return
  replacement: { icon: FiRepeat, color: "teal.600", bg: "teal.50" },
  debit_note: { icon: FiFileText, color: "red.600", bg: "red.50" },
  goods_returned: { icon: FiTruck, color: "gray.600", bg: "gray.100" },
};
const WORKFLOW_ICON = { icon: FiGitBranch, color: "gray.700", bg: "gray.100" };

// A linked document opens its own page (every inventory doctype has one)
const LINK_PATHS = new Proxy({}, { get: (_, type) => (id) => viewUrlOf(type, id) });

const VISIBLE_STEP = 10;

/**
 * Activity timeline (who did what, when) for a document.
 * @param {"mr"|"rfq"|"po"|"pr"} docType
 * @param {string} docId
 * @param {*} refreshKey - change it (e.g. the document's updatedAt) to reload after an action
 */
export default function ActivityTimeline({ docType, docId, refreshKey }) {
  const navigate = useNavigate();
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(VISIBLE_STEP);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!docType || !docId) return undefined;
    let active = true;
    setLoading(true);
    setError("");
    apiClient
      .get(`/inventory/activity/${docType}/${docId}`)
      .then((response) => {
        if (!active) return;
        setEntries(response?.data?.entries || []);
        setNow(Date.now());
      })
      .catch((err) => {
        if (active) setError(err?.message || "Failed to load activity");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [docType, docId, refreshKey]);

  // Keep "x minutes ago" current while the page stays open
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  // Always the person's profile name (also for the logged-in user), so the history reads the same for everyone
  const actorName = (actor) => actor?.name || "Someone";

  const renderText = (entry) => {
    if (entry.type === "field_change" && entry.change) {
      const { label, from, to } = entry.change;
      if (from && to) {
        return (
          <>
            changed the value of {label} from <Text as="span" fontWeight="600" color="gray.800">{from}</Text> to{" "}
            <Text as="span" fontWeight="600" color="gray.800">{to}</Text>
          </>
        );
      }
      if (to) {
        return (
          <>
            set {label} to <Text as="span" fontWeight="600" color="gray.800">{to}</Text>
          </>
        );
      }
      if (from) return <>cleared {label}</>;
      return <>updated {label}</>;
    }
    return entry.text;
  };

  return (
    <Box mt={4} w="100%" bg="white" borderRadius="md" border="1px solid" borderColor="gray.200" p={4}>
      <Text fontWeight="600" fontSize="sm" mb={3}>Activity</Text>

      {loading && entries.length === 0 ? (
        <Flex align="center" gap={2} py={4}>
          <Spinner size="sm" color="blue.500" />
          <Text fontSize="sm" color="gray.500">Loading activity...</Text>
        </Flex>
      ) : error ? (
        <Text fontSize="sm" color="red.500">{error}</Text>
      ) : entries.length === 0 ? (
        <Text fontSize="sm" color="gray.500">No activity yet.</Text>
      ) : (
        <Box position="relative">
          {entries.slice(0, visible).map((entry, index, list) => {
            const iconConfig = ENTRY_ICONS[entry.type] || (entry.workflow ? WORKFLOW_ICON : null);
            const isLast = index === list.length - 1;
            return (
              <Flex key={entry.id} position="relative" pb={isLast ? 0 : 4}>
                {/* Timeline rail */}
                {!isLast && (
                  <Box position="absolute" left="15px" top="28px" bottom="0" w="1px" bg="gray.200" />
                )}
                <Flex w="32px" minW="32px" justify="center" pt={iconConfig ? 0 : "9px"}>
                  {iconConfig ? (
                    <Flex
                      w="30px"
                      h="30px"
                      borderRadius="full"
                      bg={iconConfig.bg}
                      color={iconConfig.color}
                      align="center"
                      justify="center"
                    >
                      <Box as={iconConfig.icon} boxSize="14px" />
                    </Flex>
                  ) : (
                    <Box w="6px" h="6px" borderRadius="full" bg="gray.500" />
                  )}
                </Flex>

                <Box flex="1" pl={3} pt={iconConfig ? "5px" : "2px"} minW={0}>
                  <Text fontSize="sm" color="gray.600" lineHeight="short">
                    <Text as="span" fontWeight="500" color="gray.800">{actorName(entry.actor)}</Text>{" "}
                    {renderText(entry)}
                    {entry.link && (
                      <>
                        {" "}
                        <Button
                          variant="link"
                          size="sm"
                          colorScheme="blue"
                          fontWeight="500"
                          verticalAlign="baseline"
                          onClick={() => navigate(LINK_PATHS[entry.link.type](entry.link.id))}
                        >
                          Open {entry.link.label}
                        </Button>
                      </>
                    )}
                    {entry.badge && (
                      <Badge ml={2} fontSize="2xs" colorScheme="blue" variant="subtle">{entry.badge}</Badge>
                    )}
                    <Tooltip label={formatIST(entry.at)} placement="top" hasArrow>
                      <Text as="span" color="gray.500"> · {relativeTime(entry.at, now)}</Text>
                    </Tooltip>
                  </Text>
                  <Text fontSize="xs" color="gray.400" mt="1px">{formatIST(entry.at)}</Text>
                  {entry.comment && (
                    <Box
                      mt={1}
                      px={3}
                      py={1.5}
                      bg="gray.50"
                      borderLeft="3px solid"
                      borderColor={["rejected", "cancelled", "declined", "email_failed"].includes(entry.type) ? "red.300" : entry.type === "approved" ? "green.300" : "gray.300"}
                      borderRadius="sm"
                    >
                      <Text fontSize="sm" color="gray.700" whiteSpace="pre-wrap" wordBreak="break-word">{entry.comment}</Text>
                    </Box>
                  )}
                </Box>
              </Flex>
            );
          })}

          {entries.length > visible && (
            <Button mt={3} size="xs" variant="ghost" onClick={() => setVisible((v) => v + VISIBLE_STEP)}>
              Show more ({entries.length - visible})
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}
