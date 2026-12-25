import React, { memo, useEffect, useState, useRef, useCallback } from "react";
import {
  Flex,
  Icon,
  Text,
  Box,
  VStack,
  HStack,
  Tooltip,
  Center,
  useBreakpointValue,
} from "@chakra-ui/react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { BiSolidChevronDown, BiSolidChevronUp } from "react-icons/bi";
import { useTheme } from "../context/ThemeContext";
import { useNavPending } from "../navigation/NavigationPending";
import { bestActiveLink, flattenLinks, isPathActive, joinLink } from "../navigation/pathMatch";
import { matchRoute, prefetchRoute, routeForLink } from "../routesRegistry";
import { recallListSearch } from "../layouts/listQuery";
import NavBadge from "../navigation/NavBadge";

/**
 * The page the sidebar highlights: the one being opened (clicked, still loading) or the current one.
 * Highlighting the clicked item at once is the instant feedback for a click.
 */
const useActivePath = () => {
  const { pathname } = useLocation();
  const { pendingPath } = useNavPending();
  return pendingPath || pathname;
};

/**
 * A page not in the sidebar itself (an Operation Card, an In-process Check) belongs where its route's parent is (owner
 * 2026-12-02: an Operation Card keeps Manufacturing › Shop Floor open): its parent's page, that one's parent, up to three
 */
const parentPaths = (path) => {
  const out = [];
  let at = path;
  for (let i = 0; i < 3; i += 1) {
    const parent = matchRoute(at)?.route?.parent;
    if (!parent) break;
    at = `/admin${parent}`;
    out.push(at);
  }
  return out;
};

const PREFETCH_DELAY_MS = 100;

/**
 * Hover / focus prefetch for a sidebar link (page code + list data), after a short pause so
 * moving the mouse down the sidebar does not fetch every page. Click opens a list on the page /
 * search it was left on.
 */
const useLinkHandlers = (fullLink, onNavigate) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const startPrefetch = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => prefetchRoute(fullLink, queryClient), PREFETCH_DELAY_MS);
  }, [fullLink, queryClient]);
  const cancelPrefetch = useCallback(() => clearTimeout(timer.current), []);

  const onClick = useCallback((e) => {
    clearTimeout(timer.current);
    onNavigate?.();
    // Plain left click on a list: reopen it where it was left (modifier clicks open a new tab as usual)
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!routeForLink(fullLink)?.list) return;
    const remembered = recallListSearch(fullLink);
    if (remembered) {
      e.preventDefault();
      navigate(`${fullLink}${remembered}`);
    }
  }, [fullLink, navigate, onNavigate]);

  return { onMouseEnter: startPrefetch, onFocus: startPrefetch, onMouseLeave: cancelPrefetch, onClick };
};

// Custom component to show tooltip only if text is truncated
const TruncatedTextWithTooltip = ({
  children,
  maxWidth = "120px",
  ...rest
}) => {
  const textRef = useRef();
  const [isTruncated, setIsTruncated] = useState(false);

  useEffect(() => {
    const el = textRef.current;
    if (el) {
      setIsTruncated(el.scrollWidth > el.clientWidth);
    }
  }, [children]);

  const text = (
    <Text
      ref={textRef}
      isTruncated
      maxW={maxWidth}
      whiteSpace="nowrap"
      {...rest}
    >
      {children}
    </Text>
  );

  return isTruncated ? (
    <Tooltip label={children} hasArrow placement="auto">
      {text}
    </Tooltip>
  ) : (
    text
  );
};

/** One page link inside a group */
const SubNavLink = memo(function SubNavLink({ component, fullLink, isActive, iconOnly, onNavigate, level = 0 }) {
  const handlers = useLinkHandlers(fullLink, onNavigate);
  return (
    <Box
      w="100%"
      color="#4C585B"
      _hover={{
        bg: "#275B9B",
        color: "#F3F3F3", // Your desired hover background color from theme
      }}
    >
      <NavLink
        to={fullLink}
        className={`${isActive ? "active-sub-nav-link" : ""} nav-link ${iconOnly ? "icon-only" : ""}`}
        style={{ width: "100%", display: "block" }} // Ensure NavLink fills the Box
        {...handlers}
      >
        {/* Pages inside a folder sit one step further in than the folder itself (ERPNext style) */}
        <HStack spacing={0} p={1} pl={iconOnly ? 0 : 5 + level * 5} position={component.badge ? "relative" : undefined}>
          {iconOnly ? (
            <Tooltip label={component.name} hasArrow placement="right">
              <span style={{ width: "100%", textAlign: "center" }}>
                <Center p={1}>
                  <Icon as={component.icon} fontSize={"18px"} />
                </Center>
              </span>
            </Tooltip>
          ) : (
            <Center p={1}>
              <Icon as={component.icon} fontSize={"18px"} />
            </Center>
          )}
          <TruncatedTextWithTooltip
            maxWidth="150px"
            className="nav-link"
            display={iconOnly ? "none" : "flex"}
            fontSize={"sm"}
          >
            {component.name}
          </TruncatedTextWithTooltip>
          {/* A count of what waits on the page (e.g. items below their reorder level) */}
          {component.badge && <NavBadge kind={component.badge} iconOnly={iconOnly} />}
          {/* A Manufacturing page not built yet (its link opens the Coming soon page) */}
          {component.soon && !iconOnly && (
            <Text as="span" fontSize="10px" color="gray.500" borderWidth="1px" borderColor="gray.300" borderRadius="full" px={1.5} ml="auto" mr={2}>
              Soon
            </Text>
          )}
        </HStack>
      </NavLink>
    </Box>
  );
});

function Navitem({
  icon,
  name,
  link,
  subComponents,
  iconOnly,
  onClose,
  level = 0,
  // Optional controlled open state (TEAM): the sidebar keeps one top-level group open at a time
  isOpen: controlledIsOpen,
  onToggle,
}) {
  const { getStyles } = useTheme();
  const isGroup = subComponents?.length > 0;
  const activePath = useActivePath();
  const screenWidth = useBreakpointValue({ base: "base", md: "md" });

  // Group: the child link that matches the current page best (longest match wins)
  const childLinks = isGroup ? flattenLinks(subComponents, link) : null;
  // The page itself first; else the page its route belongs to (its parent, then that one's)
  const parents = parentPaths(activePath);
  const activeChild = isGroup ? (bestActiveLink(childLinks, activePath) ?? parents.map((p) => bestActiveLink(childLinks, p)).find(Boolean) ?? null) : null;
  const containsCurrentPage = !!activeChild;
  const [internalIsOpen, setInternalIsOpen] = useState(containsCurrentPage);
  const isControlled = controlledIsOpen !== undefined && typeof onToggle === "function";
  const isOpen = isControlled ? controlledIsOpen : internalIsOpen;
  // onToggle(true / false) tells the parent to open / close this group; onToggle() flips it
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;
  const setIsOpen = useCallback(
    (value) => {
      if (isControlled) onToggleRef.current(value);
      else setInternalIsOpen((open) => (value === undefined ? !open : value));
    },
    [isControlled]
  );

  // Opening a page inside this group from outside it opens the group; moving between its own pages
  // (list -> form) never re-opens a group the user collapsed. Leaving the group closes it.
  // Controlled: the parent starts with nothing open, so the group holding the page opens itself once on mount
  const containedRef = useRef(isControlled ? false : containsCurrentPage);
  useEffect(() => {
    if (containsCurrentPage !== containedRef.current) setIsOpen(containsCurrentPage);
    containedRef.current = containsCurrentPage;
  }, [containsCurrentPage, setIsOpen]);

  const isActiveNavItem = !isGroup && !!link && (isPathActive(activePath, link) || parents.some((p) => isPathActive(p, link)));

  // Small screens: the drawer closes after picking a page
  const onNavigate = useCallback(() => {
    if (screenWidth === "base") onClose?.();
  }, [screenWidth, onClose]);
  const linkHandlers = useLinkHandlers(link, onNavigate);

  const toggleDropdown = () => {
    if (!isGroup) return;
    setIsOpen(undefined);
  };

  const iconOnlyStyle = {
    ...getStyles(["sidebar", "items", "iconOnly"]),
  };

  return (
    <>
      <Box
        w={{ base: "", md: "100%" }}
        {...(iconOnly && isGroup
          ? iconOnlyStyle
          : getStyles(["sidebar", "items", "expanded"]))}
      >
        <Flex
          justifyContent={iconOnly ? "center" : "flex"}
          cursor="pointer"
          alignItems={"center"}
          w={"100%"}
          p={0}
          className={`${isActiveNavItem ? "active-nav-link" : ""} nav-link`}
          // A collapsed group holding the current page stays recognisable
          fontWeight={isGroup && !isOpen && containsCurrentPage ? "600" : undefined}
        >
          {isGroup ? (
            <Box
              as="button"
              type="button"
              onClick={toggleDropdown}
              aria-expanded={isOpen}
              style={{ background: "transparent", border: "none", width: "100%", textAlign: "left" }}
            >
              <NavItemLabel icon={icon} name={name} iconOnly={iconOnly} level={level} highlight={isOpen} getStyles={getStyles} />
            </Box>
          ) : (
            <NavLink
              to={link}
              style={{ background: "transparent", border: "none", width: "100%" }}
              {...linkHandlers}
            >
              <NavItemLabel icon={icon} name={name} iconOnly={iconOnly} level={level} highlight={false} getStyles={getStyles} />
            </NavLink>
          )}
          {isGroup && (
            <Center
              ml="auto"
              onClick={(e) => {
                e.stopPropagation(); // prevent bubbling if needed
                toggleDropdown();
              }}
              className="nav-icon"
              display={iconOnly ? "none" : "flex"}
              marginRight={2}
            >
              <Icon as={isOpen ? BiSolidChevronUp : BiSolidChevronDown} />
            </Center>
          )}
        </Flex>
      </Box>
      {isOpen && isGroup && (
        <VStack alignItems={"center"} spacing={0} mt={0} w={"100%"}>
          {subComponents.map((component, index) =>
            component.subComponents?.length > 0 ? (
              <MemoNavitem
                key={component.name || index}
                icon={component.icon}
                name={component.name}
                link={component.link}
                subComponents={component.subComponents}
                iconOnly={iconOnly}
                onClose={onClose}
                level={level + 1}
              />
            ) : (
              <SubNavLink
                key={component.link || index}
                component={component}
                fullLink={joinLink(link, component.link)}
                isActive={!!component.link && activeChild === joinLink(link, component.link)}
                iconOnly={iconOnly}
                onNavigate={onNavigate}
                level={level}
              />
            )
          )}
        </VStack>
      )}
    </>
  );
}

/** Icon + name of a top-level item or group header */
function NavItemLabel({ icon, name, iconOnly, level, highlight, getStyles }) {
  // A folder inside a section (level > 0) lines up with the page links beside it: the same side spacing and no
  // gap (SubNavLink), so icon and name start where theirs do; the row keeps the same height as every other row
  const nested = level > 0 && !iconOnly;
  return (
    <HStack
      w={"100%"}
      spacing={nested ? 0 : 1}
      justifyContent={iconOnly ? "center" : ""}
      pl={iconOnly ? 0 : level * 5}
    >
      {iconOnly ? (
        <Tooltip label={name} placement="auto">
          <span
            style={
              highlight
                ? {
                    backgroundColor: getStyles("activeColor4"),
                    borderRadius: "7px",
                    color: getStyles("textColor1"),
                  }
                : {}
            }
          >
            <Center p={2}>
              <Icon as={icon} fontSize={"18px"} />
            </Center>
          </span>
        </Tooltip>
      ) : (
        <Center px={nested ? 1 : 2} py={2}>
          <Icon as={icon} fontSize={"18px"} />
        </Center>
      )}
      <TruncatedTextWithTooltip
        maxWidth="130px"
        display={iconOnly ? "none" : "flex"}
        {...getStyles(["sidebar", "items", "expanded", "text"])}
      >
        {name}
      </TruncatedTextWithTooltip>
    </HStack>
  );
}

// Re-renders only when its own props change or the page changes (not on every shell render)
const MemoNavitem = memo(Navitem);


export default MemoNavitem;
