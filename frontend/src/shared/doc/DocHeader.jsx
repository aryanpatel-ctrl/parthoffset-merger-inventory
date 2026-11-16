import { Fragment, useRef } from "react";
import {
  Box,
  Button,
  Flex,
  HStack,
  IconButton,
  Menu,
  MenuButton,
  MenuDivider,
  MenuGroup,
  MenuItem,
  MenuList,
  Text,
  Tooltip,
} from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import { useErpLook } from "./docLook";
import { ERP, erpButton } from "../erp/erpTokens";
import { FiChevronDown, FiMoreHorizontal, FiPrinter } from "react-icons/fi";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
/** "mod+s" -> "⌘S" / "Ctrl+S" */
export const shortcutLabel = (keys) => {
  if (!keys) return undefined;
  const parts = String(keys).split("+").map((k) => k.trim().toLowerCase());
  const mapped = parts.map((k) => {
    if (k === "mod") return IS_MAC ? "⌘" : "Ctrl";
    if (k === "shift") return IS_MAC ? "⇧" : "Shift";
    return k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1);
  });
  return IS_MAC ? mapped.join("") : mapped.join("+");
};

const visible = (items) => (items || []).filter((i) => i && !i.hidden);

/**
 * Click handlers locked while their action runs: a handler that returns a promise (an async action) ignores
 * further clicks until it settles. The lock is a ref, set synchronously, so a double click or a burst of
 * clicks in the same instant (before React re-renders the button as loading) runs the action once.
 */
const useClickLock = () => {
  const running = useRef(new Set());
  return (key, fn) => (fn ? (...args) => {
    if (running.current.has(key)) return undefined;
    const result = fn(...args);
    if (result && typeof result.then === "function") {
      running.current.add(key);
      const release = () => running.current.delete(key);
      result.then(release, release);
    }
    return result;
  } : fn);
};

/**
 * Sticky page head of a document (UI standard §3.1):
 *   title + one status pill  ...  [Create ▾] [print] [⋯] [Secondary] [Actions ▾] [Primary]
 * Exactly one primary-styled control: the primary button, else Actions ▾, else a group marked isPrimary.
 * A control the user may not use is not passed in (never shown disabled), except an Amend that is already done.
 *
 * @param {string} title - document number, or "New <Doctype>"
 * @param {ReactNode} indicator - <StatusIndicator size="md" />
 * @param {{label,onClick,isLoading?,isDisabled?,tooltip?,shortcut?}} primaryAction
 * @param {{label,onClick,isLoading?,isDisabled?,tooltip?,danger?}} secondaryAction  (danger: red, e.g. Reject next to Approve)
 * @param {Array<{label,onClick,danger?,hidden?}>} extraActions - more plain buttons before the secondary one (no menu)
 * @param {Array<{label,onClick,danger?,hidden?}>} actionsMenu - workflow transitions (Approve…, Reject…)
 * @param {Array<{label, items: Array<{label,onClick,hidden?}>, isPrimary?}>} groups - "Create ▾" and similar
 * @param {Array<{label,onClick,shortcut?,danger?,divider?,hidden?}>} menu - the ⋯ menu
 * @param {Function} onPrint - shows the print icon when given
 * @param {boolean} scrolled - adds the shadow once the page has scrolled
 * @param {boolean} busy - an action is running: buttons are disabled
 */
export default function DocHeader({
  title,
  subtitle,
  indicator,
  primaryAction,
  secondaryAction,
  extraActions = [],
  actionsMenu = [],
  groups = [],
  menu = [],
  onPrint,
  scrolled = false,
  busy = false,
  // The ERPNext look: the trail before the title (Home / Inventory / Review / MR-…), as ERPNext's page head
  breadcrumbs = [],
}) {
  const lock = useClickLock();
  const erp = useErpLook();
  // ERPNext's buttons (grey default, near-black primary) in the ERPNext look; the theme's variants otherwise
  const b = (kind) => (erp ? erpButton(kind) : {});
  const actions = visible(actionsMenu);
  const groupList = (groups || []).map((g) => ({ ...g, items: visible(g.items) })).filter((g) => g.items.length);
  const menuItems = visible(menu);

  // One primary-styled control
  const primaryIs = primaryAction ? "button" : actions.length ? "actions" : groupList.some((g) => g.isPrimary) ? "group" : null;
  const primaryGroupLabel = primaryIs === "group" ? groupList.find((g) => g.isPrimary).label : null;

  // ⋯ holds the menu, plus copies of the groups below lg and of the secondary button below md
  const moreDisplay = menuItems.length
    ? "inline-flex"
    : groupList.length
      ? { base: "inline-flex", lg: "none" }
      : secondaryAction
        ? { base: "inline-flex", md: "none" }
        : "none";

  return (
    <Flex
      position="sticky"
      top={0}
      zIndex={6}
      h="48px"
      px={erp ? { base: 2, md: "15px" } : { base: 2, md: 4 }}
      align="center"
      justify="space-between"
      gap={3}
      bg={erp ? "white" : "bg.page"}
      borderBottom="1px solid"
      borderColor={erp ? ERP.border : "border.default"}
      boxShadow={scrolled && !erp ? "sm" : "none"}
      transition="box-shadow 0.15s"
      data-print-hide="true"
    >
      <HStack spacing={2} minW={0} flex="1">
        {erp ? (
          // ERPNext: Home / Module / List / Title, the title in 16px, the trail in its light grey
          <HStack spacing="6px" minW={0} fontSize="16px" fontWeight={500} lineHeight="16px" letterSpacing="0.32px">
            {breadcrumbs.map((c) => (
              <Fragment key={c.label}>
                {c.to ? <Text as={RouterLink} to={c.to} color={ERP.light} whiteSpace="nowrap" _hover={{ color: ERP.text }}>{c.label}</Text> : <Text as="span" color={ERP.light} whiteSpace="nowrap">{c.label}</Text>}
                <Text as="span" color={ERP.faint}>/</Text>
              </Fragment>
            ))}
            <Text as="h1" color={ERP.heading} noOfLines={1} fontSize="16px" fontWeight={500}>{title}</Text>
            {subtitle && <Text fontSize="13px" color={ERP.light} noOfLines={1} fontWeight={420}>{subtitle}</Text>}
          </HStack>
        ) : (
          <Box minW={0}>
            <Text as="h1" fontSize="lg" fontWeight="medium" color="fg.heading" noOfLines={1} lineHeight="short">
              {title}
            </Text>
            {subtitle && <Text fontSize="xs" color="fg.subtle" noOfLines={1}>{subtitle}</Text>}
          </Box>
        )}
        {indicator}
      </HStack>

      <HStack spacing={2} flexShrink={0}>
        {groupList.map((g) => (
          <Box key={g.label} display={{ base: "none", lg: "block" }}>
            <Menu placement="bottom-end" isLazy>
              <MenuButton
                as={Button}
                size="sm"
                variant={g.label === primaryGroupLabel ? "primary" : "secondary"}
                rightIcon={<FiChevronDown />}
                isDisabled={busy}
                {...b(g.label === primaryGroupLabel ? "primary" : "default")}
              >
                {g.label}
              </MenuButton>
              <MenuList>
                {g.items.map((item) => (
                  <MenuItem key={item.label} onClick={lock(`group:${g.label}:${item.label}`, item.onClick)}>{item.label}</MenuItem>
                ))}
              </MenuList>
            </Menu>
          </Box>
        ))}

        {onPrint && (
          <Tooltip label="Print">
            <IconButton aria-label="Print" icon={<FiPrinter />} size="sm" variant="secondary" onClick={onPrint} {...b("default")} w="28px" />
          </Tooltip>
        )}

        <Box display={moreDisplay}>
          <Menu placement="bottom-end" isLazy>
            <MenuButton as={IconButton} aria-label="More" icon={<FiMoreHorizontal />} size="sm" variant="secondary" {...b("default")} w="28px" />
            <MenuList>
              {groupList.map((g) => (
                <Box key={`copy-${g.label}`} display={{ base: "block", lg: "none" }}>
                  <MenuGroup title={g.label}>
                    {g.items.map((item) => (
                      <MenuItem key={item.label} onClick={lock(`group:${g.label}:${item.label}`, item.onClick)} isDisabled={busy}>{`${g.label} › ${item.label}`}</MenuItem>
                    ))}
                  </MenuGroup>
                  <MenuDivider />
                </Box>
              ))}
              {secondaryAction && (
                <Box display={{ base: "block", md: "none" }}>
                  <MenuItem onClick={lock("secondary", secondaryAction.onClick)} isDisabled={busy}>{secondaryAction.label}</MenuItem>
                  {menuItems.length > 0 && <MenuDivider />}
                </Box>
              )}
              {menuItems.map((item, i) => (
                <Fragment key={item.label}>
                  {item.divider && i > 0 && <MenuDivider />}
                  {/* isDisabled + tooltip: greyed out, the reason on hover (span: a disabled item fires no hover) */}
                  <Tooltip hasArrow placement="left" label={item.tooltip} isDisabled={!item.isDisabled || !item.tooltip}>
                    <Box as="span" display="block">
                      <MenuItem
                        onClick={lock(`menu:${item.label}`, item.onClick)}
                        command={shortcutLabel(item.shortcut)}
                        color={item.danger ? "red.600" : undefined}
                        isDisabled={(busy && !item.alwaysEnabled) || item.isDisabled}
                      >
                        {item.label}
                      </MenuItem>
                    </Box>
                  </Tooltip>
                </Fragment>
              ))}
            </MenuList>
          </Menu>
        </Box>

        {visible(extraActions).map((item) => (
          <Button
            key={item.label}
            size="sm"
            variant={item.danger ? "danger" : "secondary"}
            {...b(item.danger ? "danger" : "default")}
            onClick={lock(`extra:${item.label}`, item.onClick)}
            isLoading={item.isLoading}
            isDisabled={busy || item.isDisabled}
            title={item.isDisabled ? item.tooltip : undefined}
          >
            {item.label}
          </Button>
        ))}

        {secondaryAction && (
          <Button
            display={{ base: "none", md: "inline-flex" }}
            size="sm"
            variant={secondaryAction.danger ? "danger" : "secondary"}
            {...b(secondaryAction.danger ? "danger" : "default")}
            onClick={lock("secondary", secondaryAction.onClick)}
            isLoading={secondaryAction.isLoading}
            isDisabled={busy || secondaryAction.isDisabled}
            title={secondaryAction.isDisabled ? secondaryAction.tooltip : undefined}
          >
            {secondaryAction.label}
          </Button>
        )}

        {actions.length > 0 && (
          <Menu placement="bottom-end" isLazy>
            <MenuButton
              as={Button}
              size="sm"
              variant={primaryIs === "actions" ? "primary" : "secondary"}
              rightIcon={<FiChevronDown />}
              isDisabled={busy}
              {...b(primaryIs === "actions" ? "primary" : "default")}
            >
              Actions
            </MenuButton>
            <MenuList>
              {actions.map((item) => (
                <MenuItem key={item.label} onClick={lock(`actions:${item.label}`, item.onClick)} color={item.danger ? "red.600" : undefined}>{item.label}</MenuItem>
              ))}
            </MenuList>
          </Menu>
        )}

        {primaryAction && (
          <Tooltip label={primaryAction.tooltip || (primaryAction.shortcut ? shortcutLabel(primaryAction.shortcut) : undefined)} isDisabled={!primaryAction.tooltip && !primaryAction.shortcut} openDelay={400}>
            {/* span: a disabled button still shows its tooltip */}
            <Box as="span" display="inline-flex">
              <Button
                size="sm"
                variant="primary"
                {...b("primary")}
                onClick={lock("primary", primaryAction.onClick)}
                isLoading={primaryAction.isLoading}
                isDisabled={primaryAction.isDisabled || (busy && !primaryAction.isLoading)}
              >
                {primaryAction.label}
              </Button>
            </Box>
          </Tooltip>
        )}
      </HStack>
    </Flex>
  );
}
