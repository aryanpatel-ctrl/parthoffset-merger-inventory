import React, { useState, useEffect, useMemo, useCallback } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import {
  Box,
  Flex,
  Text,
  Badge,
  HStack,
  VStack,
  Input,
  InputGroup,
  InputLeftElement,
  Select,
  IconButton,
  Divider,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  useDisclosure,
  Tag,
  TagLabel,
  Tooltip,
  Button,
  SimpleGrid,
  Spinner,
} from "@chakra-ui/react";
import {
  FiSearch,
  FiBell,
  FiCheckCircle,
  FiClock,
  FiEye,
  FiCheck,
  FiAlertCircle,
  FiInfo,
  FiXCircle,
  FiRefreshCw,
  FiUser,
} from "react-icons/fi";
import { BsCheckAll, BsArrowRight } from "react-icons/bs";
import { useNotifications } from "../../../Admin/context/NotificationContext";
import { useUser } from "@hooks";
import { usePermission } from "../../../hooks/usePermission";
import { userService } from "../../../api/services";
import Pagination from "../../../Admin/components/Pagination";
import apiClient from "../../../api/client";

// ─── HELPERS ──────────────────────────────────────────────────────────────────
const TYPE_META = {
  "Correction Required": {
    color: "orange",
    icon: FiAlertCircle,
    bg: "#FFF3E0",
    border: "#FFB74D",
    dot: "#F57C00",
  },
  Approved: {
    color: "green",
    icon: FiCheckCircle,
    bg: "#E8F5E9",
    border: "#66BB6A",
    dot: "#2E7D32",
  },
  Rejected: {
    color: "red",
    icon: FiXCircle,
    bg: "#FFEBEE",
    border: "#EF5350",
    dot: "#C62828",
  },
  "System Notification": {
    color: "blue",
    icon: FiInfo,
    bg: "#E3F2FD",
    border: "#42A5F5",
    dot: "#1565C0",
  },
};

const formatDateTime = (iso) => {
  if (!iso) return "-";
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(
    d.getMonth() + 1
  ).padStart(2, "0")}/${d.getFullYear()} ${String(d.getHours()).padStart(
    2,
    "0"
  )}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// ─── STAT CARD ────────────────────────────────────────────────────────────────
function StatCard({ label, value, color, bg, icon: Icon }) {
  return (
    <Box
      bg={bg}
      borderRadius="12px"
      p={4}
      borderLeft="4px solid"
      borderColor={color}
      boxShadow="sm"
      minW="140px"
      flex="1"
    >
      <HStack justify="space-between">
        <VStack align="start" spacing={0}>
          <Text fontSize="xs" color="gray.500" fontWeight="semibold" textTransform="uppercase">
            {label}
          </Text>
          <Text fontSize="2xl" fontWeight="bold" color="gray.800">
            {value}
          </Text>
        </VStack>
        <Box
          p={2}
          borderRadius="10px"
          bg="white"
          boxShadow="xs"
          color={color}
          fontSize="20px"
        >
          <Icon />
        </Box>
      </HStack>
    </Box>
  );
}

// ─── NOTIFICATION ROW ─────────────────────────────────────────────────────────
function NotificationRow({ notification, onView, onOpenEditor, recipientUserName }) {
  const meta = TYPE_META[notification.type] || TYPE_META["System Notification"];
  const Icon = meta.icon;

  return (
    <Box
      bg={notification.isRead ? "white" : "#F0F5FF"}
      border="1px solid"
      borderColor={notification.isRead ? "gray.100" : "#C7D9FF"}
      borderRadius="10px"
      p={4}
      mb={2}
      cursor="pointer"
      onClick={() => onView(notification)}
      _hover={{
        boxShadow: "md",
        borderColor: "#275B9B",
        transform: "translateY(-1px)",
        transition: "all 0.15s",
      }}
      transition="all 0.15s"
      position="relative"
    >
      {/* Unread dot */}
      {!notification.isRead && (
        <Box
          position="absolute"
          top="14px"
          left="-5px"
          w="10px"
          h="10px"
          bg={meta.dot}
          borderRadius="full"
          border="2px solid white"
        />
      )}

      <Flex align="center" gap={3} wrap="wrap">
        {/* Icon Avatar */}
        <Box
          p={2}
          bg={meta.bg}
          borderRadius="10px"
          color={meta.dot}
          fontSize="18px"
          flexShrink={0}
        >
          <Icon />
        </Box>

        {/* Content */}
        <Box flex="1" minW="200px">
          <HStack spacing={2} mb={0.5} wrap="wrap">
            <Badge
              colorScheme={meta.color}
              variant="subtle"
              fontSize="2xs"
              px={2}
              py={0.5}
              borderRadius="full"
            >
              {notification.type}
            </Badge>
            {notification.artWorkNo !== "-" && (
              <Tag size="sm" variant="outline" colorScheme="blue">
                <TagLabel>{notification.artWorkNo}</TagLabel>
              </Tag>
            )}
            {notification.productName !== "-" && (
              <Text fontSize="xs" color="gray.500" isTruncated maxW="200px">
                {notification.productName}
              </Text>
            )}
          </HStack>
          <Text fontSize="sm" color="gray.700" noOfLines={1}>
            {notification.message}
          </Text>
          {/* Recipient User Name */}
          {recipientUserName && (
            <HStack spacing={1} mt={1}>
              <Box
                display="inline-flex"
                alignItems="center"
                gap="4px"
                bg="#EBF2FF"
                border="1px solid"
                borderColor="#C7D9FF"
                borderRadius="full"
                px={2}
                py={0.5}
              >
                <FiUser size={10} color="#275B9B" />
                <Text fontSize="2xs" color="#275B9B" fontWeight="semibold">
                  {recipientUserName}
                </Text>
              </Box>
            </HStack>
          )}
        </Box>

        {/* Right side */}
        <VStack align="flex-end" spacing={1} flexShrink={0} minW="120px">
          <HStack spacing={1} color="gray.400" fontSize="xs">
            <FiClock />
            <Text>{formatDateTime(notification.createdAt)}</Text>
          </HStack>
          <HStack spacing={2}>
            {notification.isRead ? (
              <Badge
                colorScheme="gray"
                variant="subtle"
                fontSize="2xs"
                px={2}
                py={0.5}
                borderRadius="full"
              >
                <HStack spacing={1}>
                  <BsCheckAll />
                  <Text>Read</Text>
                </HStack>
              </Badge>
            ) : (
              <Badge
                colorScheme="blue"
                variant="solid"
                fontSize="2xs"
                px={2}
                py={0.5}
                borderRadius="full"
              >
                ● Unread
              </Badge>
            )}
            <Tooltip label="Open in Editor">
              <IconButton
                size="xs"
                icon={<BsArrowRight />}
                variant="ghost"
                colorScheme="blue"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenEditor(notification._id);
                }}
                aria-label="Open in editor"
              />
            </Tooltip>
            <Tooltip label="View Details">
              <IconButton
                size="xs"
                icon={<FiEye />}
                variant="ghost"
                colorScheme="blue"
                onClick={(e) => {
                  e.stopPropagation();
                  onView(notification);
                }}
                aria-label="View notification"
              />
            </Tooltip>
          </HStack>
        </VStack>
      </Flex>
    </Box>
  );
}

// ─── DETAIL MODAL ─────────────────────────────────────────────────────────────
function NotificationDetailModal({ notification, isOpen, onClose, onOpenEditor, onMarkRead, createdByLabel }) {
  if (!notification) return null;
  const meta = TYPE_META[notification.type] || TYPE_META["System Notification"];
  const Icon = meta.icon;

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" isCentered>
      <ModalOverlay bg="blackAlpha.300" backdropFilter="blur(4px)" />
      <ModalContent borderRadius="14px" overflow="hidden" boxShadow="2xl">
        <ModalHeader
          bg="#275B9B"
          color="white"
          fontSize="md"
          py={4}
          borderBottom="none"
        >
          <HStack spacing={2}>
            <FiBell />
            <Text>Notification Details</Text>
          </HStack>
        </ModalHeader>
        <ModalCloseButton color="white" top={3} />
        <ModalBody py={6} px={6}>
          {/* Type Badge */}
          <HStack mb={4}>
            <Box
              p={2}
              bg={meta.bg}
              borderRadius="10px"
              color={meta.dot}
              fontSize="20px"
            >
              <Icon />
            </Box>
            <Badge
              colorScheme={meta.color}
              variant="subtle"
              fontSize="sm"
              px={3}
              py={1}
              borderRadius="full"
            >
              {notification.type}
            </Badge>
            {notification.isRead ? (
              <Badge colorScheme="gray" variant="outline" fontSize="xs" px={2} py={0.5} borderRadius="full">
                ✓ Read
              </Badge>
            ) : (
              <Badge colorScheme="blue" variant="solid" fontSize="xs" px={2} py={0.5} borderRadius="full">
                ● Unread
              </Badge>
            )}
          </HStack>

          <Divider mb={4} />

          {/* Details Grid */}
          <VStack align="stretch" spacing={3}>
            {[
              { label: "Artwork No", value: notification.artWorkNo },
              { label: "Product Name", value: notification.productName },
              { label: "Message", value: notification.message },
              { label: "Date & Time", value: formatDateTime(notification.createdAt) },
              { label: "Sent To", value: createdByLabel || notification.createdBy },
            ].map(({ label, value }) => (
              <Box key={label}>
                <Text fontSize="xs" color="gray.500" fontWeight="semibold" textTransform="uppercase" mb={0.5}>
                  {label}
                </Text>
                <Text fontSize="sm" color="gray.800" fontWeight={label === "Message" ? "normal" : "medium"}>
                  {value || "-"}
                </Text>
              </Box>
            ))}
          </VStack>

          <Divider mt={5} mb={4} />

          <HStack justify="flex-end" spacing={2}>
            {/* {!notification.isRead && (
              <Button
                leftIcon={<FiCheck />}
                colorScheme="blue"
                size="sm"
                variant="outline"
                borderRadius="8px"
                onClick={() => {
                  onMarkRead(notification._id);
                }}
              >
                Mark as Read
              </Button>
            )} */}
            <Button
              onClick={onClose}
              size="sm"
              variant="ghost"
              borderRadius="8px"
            >
              Close
            </Button>
          </HStack>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}

// ─── MAIN PAGE ────────────────────────────────────────────────────────────────
export default function Notifications() {
  const navigate = useNavigate();
  const { user: currentUser } = useUser();
  // Everyone's notifications are a right of their own (owner 2026-11-30; every Super Admin holds it)
  const { hasPermission } = usePermission();
  const seesEveryone = hasPermission("notification_readAll");
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [userFilter, setUserFilter] = useState("");
  const [selected, setSelected] = useState(null);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const { isOpen, onOpen, onClose } = useDisclosure();

  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState([]);
  const [userLookup, setUserLookup] = useState({});

  const userOptions = useMemo(() => users, [users]);

  const { markNotificationRead, markAllNotificationsRead, unreadCount: sharedUnreadCount } = useNotifications();

  // Local storage read tracker
  const [readIds, setReadIds] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("read_notification_ids") || "[]");
    } catch {
      return [];
    }
  });

  // Save readIds to localStorage
  useEffect(() => {
    localStorage.setItem("read_notification_ids", JSON.stringify(readIds));
  }, [readIds]);

  // Fetch active user names for the user filter dropdown
  useEffect(() => {
    const fetchUsers = async () => {
      try {
        const response = await userService.getAll({ status: 1, limit: 1000 });
        const usersData =
          response?.data?.data?.docs || response?.data?.data || response?.data || [];

        const normalizedUsers = Array.isArray(usersData) ? usersData : [];
        setUsers(normalizedUsers);

        const lookup = normalizedUsers.reduce((acc, user) => {
          const label = user.name || user.userName || user.email || user._id;
          if (user._id) {
            acc[user._id] = label;
          }
          return acc;
        }, {});

        setUserLookup(lookup);
      } catch (err) {
        console.error("Failed to load users for notification filters:", err);
      }
    };

    fetchUsers();
  }, []);

  // Fetch real notifications from the backend
  const fetchRealNotifications = useCallback(async (isRefresh = false) => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (userFilter) {
        query.set("userFilter", userFilter);
      }
      if (isRefresh) {
        query.set("bypassCache", "true");
      }

      // Fetch notifications from the dedicated API (through the API client: its sign-in dialog, retry and LAN host)
      const json = await apiClient.get(`/notification${query.toString() ? `?${query.toString()}` : ""}`);
      const data = json?.status && Array.isArray(json.data) ? json.data : [];

      let currentReadIds = [];
      try {
        currentReadIds = JSON.parse(localStorage.getItem("read_notification_ids") || "[]");
      } catch {
        currentReadIds = [];
      }

      // Map to Notification items
      const combined = data.map((n) => ({
        _id: n._id,
        type: n.type,
        artWorkNo: n.artWorkId?.artWorkNumber || n.artWorkId?.artWorkNo || "-",
        productName: n.artWorkId?.product?.productName || "Unknown Product",
        message: n.message,
        createdAt: n.createdAt,
        createdBy: n.createdBy,
        recipientUserId: n.recipientUserId,
        isRead: n.isRead || currentReadIds.includes(n._id),
        artWorkId: n.artWorkId?._id,
      }));

      setNotifications(combined);
    } catch (err) {
      console.error("Failed to fetch notifications:", err);
    } finally {
      setLoading(false);
    }
  }, [userFilter]);

  useEffect(() => {
    fetchRealNotifications();
  }, [fetchRealNotifications]);

  // Stats
  const totalCount = notifications.length;
  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const correctionCount = notifications.filter((n) => n.type === "Correction Required").length;
  const approvedCount = notifications.filter((n) => n.type === "Approved").length;

  // Filtered list
  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      const q = searchQuery.toLowerCase();
      const matchQuery =
        !q ||
        n.artWorkNo.toLowerCase().includes(q) ||
        n.productName.toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q) ||
        n.message.toLowerCase().includes(q);
      const matchType = !typeFilter || n.type === typeFilter;
      const matchStatus =
        !statusFilter ||
        (statusFilter === "unread" && !n.isRead) ||
        (statusFilter === "read" && n.isRead);
      const matchUser =
        !userFilter ||
        n.recipientUserId === userFilter;
      return matchQuery && matchType && matchStatus && matchUser;
    });
  }, [notifications, searchQuery, typeFilter, statusFilter, userFilter]);

  // Reset page to 1 when search or any filter changes
  useEffect(() => {
    setPage(1);
  }, [searchQuery, typeFilter, statusFilter, userFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / limit));

  // Slice paginated items so only the current page (e.g. 20 items) are rendered in DOM
  const paginatedNotifications = useMemo(() => {
    const start = (page - 1) * limit;
    return filtered.slice(start, start + limit);
  }, [filtered, page, limit]);

  const handleMarkRead = async (id) => {
    // Optimistic instant UI update
    setNotifications((prev) =>
      prev.map((n) => (n._id === id ? { ...n, isRead: true } : n))
    );
    setReadIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    if (selected && selected._id === id) {
      setSelected((prev) => ({ ...prev, isRead: true }));
    }
    try {
      await markNotificationRead(id);
    } catch (err) {
      console.error("Failed to mark notification as read in DB", err);
    }
  };

  const handleView = (notification) => {
    setSelected(notification);
    handleMarkRead(notification._id);
    onOpen();
  };

  const handleOpenEditor = async (id, artWorkId) => {
    await handleMarkRead(id);
    navigate(`/admin/art-work?viewId=${artWorkId}`);
  };

  const handleMarkAllRead = async () => {
    // Optimistic instant UI update
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    const allIds = notifications.map((n) => n._id);
    setReadIds(allIds);
    try {
      await markAllNotificationsRead();
    } catch (err) {
      console.error("Failed to mark all notifications as read in DB", err);
    }
  };

  return (
    <>
      <Helmet>
        <title>Notifications | Parthoffset</title>
      </Helmet>

      <Box w="100%" px={{ base: 3, md: 5 }} py={4}>
        {/* ── Page Header ─────────────────────────────────────────────────────── */}
        <Flex align="center" justify="space-between" mb={5} wrap="wrap" gap={3}>
          <HStack spacing={3}>
            <Box p={2} bg="#EBF2FF" borderRadius="10px" color="#275B9B" fontSize="20px">
              <FiBell />
            </Box>
            <Box>
              <Text fontSize="lg" fontWeight="bold" color="gray.800" lineHeight="1.2">Notifications</Text>
              <Text fontSize="xs" color="gray.500">{notifications.length} total notification{notifications.length !== 1 ? "s" : ""}</Text>
            </Box>
            <Tooltip label="Refresh notifications" hasArrow>
              <IconButton
                icon={<FiRefreshCw />}
                aria-label="Refresh notifications"
                size="xs"
                variant="ghost"
                colorScheme="blue"
                isLoading={loading}
                onClick={() => fetchRealNotifications(true)}
              />
            </Tooltip>
          </HStack>
          {/* <HStack spacing={2}>

            {unreadCount > 0 && (
              <Button
                leftIcon={<BsCheckAll />}
                size="sm"
                colorScheme="blue"
                variant="outline"
                borderRadius="8px"
                onClick={handleMarkAllRead}
              >
                Mark All Read
              </Button>
            )}
          </HStack> */}
        </Flex>

        {/* ── Stats Row ─────────────────────────────────────────────────────── */}
        <SimpleGrid columns={{ base: 2, sm: 2, md: 4 }} spacing={4} mb={5}>
          <StatCard label="Total" value={totalCount} color="#275B9B" bg="#EBF2FF" icon={FiBell} />
          <StatCard label="Unread" value={unreadCount} color="#D97706" bg="#FEF3C7" icon={FiAlertCircle} />
          <StatCard label="Approved" value={approvedCount} color="#16A34A" bg="#DCFCE7" icon={FiCheckCircle} />
          <StatCard label="Correction" value={correctionCount} color="#DC2626" bg="#FEE2E2" icon={FiXCircle} />
        </SimpleGrid>

        {/* ── Search & Filters ──────────────────────────────────────────────── */}
        <HStack w={{ base: "100%", md: "auto" }} spacing={2} wrap="wrap" mb={4}>
          <HStack spacing={2}>
            {/* The "All Users" box: for those who may see everyone's */}
            {seesEveryone && (
              <Select
                size="xs"
                value={userFilter}
                onChange={(e) => setUserFilter(e.target.value)}
                placeholder="All Users"
                borderRadius="md"
                fontSize="xs"
                borderColor="#4C585B"
                w={{ base: "140px", lg: "160px" }}
                _focus={{ borderColor: "#275B9B" }}
              >
                {userOptions.map((user) => (
                  <option key={user._id} value={user._id}>
                    {user.name || user.userName || user.email || user._id}
                  </option>
                ))}
              </Select>
            )}

            <Select
              size="xs"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              placeholder="All Types"
              borderRadius="md"
              fontSize="xs"
              borderColor="#4C585B"
              w={{ base: "115px", lg: "130px" }}
              _focus={{ borderColor: "#275B9B" }}
            >
              {/* Every kind the page knows how to show (System Notification too), not a second typed list */}
              {Object.keys(TYPE_META).map((kind) => (
                <option key={kind} value={kind}>{kind}</option>
              ))}
            </Select>

            <Select
              size="xs"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              placeholder="All Status"
              borderRadius="md"
              fontSize="xs"
              borderColor="#4C585B"
              w={{ base: "115px", lg: "130px" }}
              _focus={{ borderColor: "#275B9B" }}
            >
              <option value="read">Read</option>
              <option value="unread">Unread</option>
            </Select>
          </HStack>

          <InputGroup
            w={{ base: "100%", md: "350px" }}
            size={{ base: "xs", md: "sm" }}
          >
            <InputLeftElement
              pointerEvents="none"
              height="100%"
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <FiSearch color="#4C585B" fontSize="16px" />
            </InputLeftElement>
            <Input
              size={{ base: "xs", md: "xs" }}
              placeholder="Search artwork, product, message…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              borderRadius="md"
              fontSize="xs"
              pl="2rem"
              borderColor="#4C585B"
              _focus={{ borderColor: "#275B9B", boxShadow: "0 0 0 1px #275B9B" }}
            />
          </InputGroup>
        </HStack>

        {/* ── Notification List ─────────────────────────────────────────────── */}
        <Box
          bg="white"
          border="1px solid"
          borderColor="gray.100"
          borderRadius="12px"
          p={4}
          boxShadow="xs"
          minH="300px"
          position="relative"
        >
          {loading && (
            <Flex
              position="absolute"
              top="0"
              left="0"
              right="0"
              bottom="0"
              bg="rgba(255, 255, 255, 0.7)"
              align="center"
              justify="center"
              zIndex={10}
              borderRadius="12px"
            >
              <Spinner color="#275B9B" />
            </Flex>
          )}

          {/* List Header */}
          <HStack justify="space-between" mb={3}>
            <Text fontSize="xs" fontWeight="semibold" color="gray.500" textTransform="uppercase">
              {filtered.length > 0
                ? `Showing ${Math.min((page - 1) * limit + 1, filtered.length)} - ${Math.min(page * limit, filtered.length)} of ${filtered.length} notification${filtered.length !== 1 ? "s" : ""}`
                : "0 notifications"}
            </Text>
            <HStack spacing={3}>
              {(typeFilter || statusFilter || searchQuery || userFilter) && (
                <Button
                  size="xs"
                  variant="link"
                  colorScheme="blue"
                  onClick={() => {
                    setSearchQuery("");
                    setTypeFilter("");
                    setStatusFilter("");
                    setUserFilter("");
                  }}
                >
                  Clear Filters
                </Button>
              )}
            </HStack>
          </HStack>

          {filtered.length === 0 && !loading ? (
            <Flex direction="column" align="center" justify="center" h="200px" color="gray.300">
              <Box fontSize="48px" mb={3}>
                <FiBell />
              </Box>
              <Text fontSize="sm" color="gray.400">
                No notifications found
              </Text>
            </Flex>
          ) : (
            paginatedNotifications.map((n) => {
              const recipientId = typeof n.recipientUserId === "object" ? n.recipientUserId?._id : n.recipientUserId;
              const recipientName = userLookup[recipientId] || (typeof n.recipientUserId === "object" ? n.recipientUserId?.name || n.recipientUserId?.userName : null);
              const currentUserId = currentUser?._id || currentUser?.id;
              const currentUserName = currentUser?.name || currentUser?.userName;

              const isOwnNotification =
                (recipientId && currentUserId && String(recipientId) === String(currentUserId)) ||
                (recipientName && currentUserName && recipientName.trim().toLowerCase() === currentUserName.trim().toLowerCase());

              const recipientUserName = isOwnNotification ? null : (recipientName || null);

              return (
                <NotificationRow
                  key={n._id}
                  notification={n}
                  onView={handleView}
                  onOpenEditor={(id) => handleOpenEditor(id, n.artWorkId)}
                  recipientUserName={recipientUserName}
                />
              );
            })
          )}

          {/* Pagination Controls */}
          {filtered.length > 0 && (
            <Box mt={4} pt={2}>
              <Pagination
                page={page}
                setPage={setPage}
                lastPage={totalPages}
                totalDocs={filtered.length}
                limit={limit}
                setLimit={(newLimit) => {
                  setLimit(newLimit);
                  setPage(1);
                }}
              />
            </Box>
          )}
        </Box>
      </Box>

      {/* Detail Modal */}
      <NotificationDetailModal
        notification={selected}
        isOpen={isOpen}
        onClose={onClose}
        onOpenEditor={(id) => handleOpenEditor(id, selected?.artWorkId)}
        onMarkRead={handleMarkRead}
        createdByLabel={userLookup[selected?.recipientUserId] || userLookup[selected?.createdBy]}
      />
    </>
  );
}
