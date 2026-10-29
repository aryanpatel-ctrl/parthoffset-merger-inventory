import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Flex,
  HStack,
  Icon,
  Input,
  InputGroup,
  InputLeftElement,
  Kbd,
  Modal,
  ModalBody,
  ModalContent,
  ModalOverlay,
  Text,
} from "@chakra-ui/react";
import { FiCornerDownLeft, FiSearch } from "react-icons/fi";
import { useLocation, useNavigate } from "react-router-dom";
import { OPEN_GLOBAL_SEARCH, isMac } from "./globalSearchEvents";

/**
 * Global page search (Cmd + K on Mac, Ctrl + K on Windows; Ctrl + Space where the system allows it).
 * Searches every page of the sidebar - group names and the pages inside them - and opens the chosen one.
 * Uses the sidebar's own (permission-filtered) list, so a user only finds pages they can open.
 *
 * Anything can open it with: window.dispatchEvent(new Event(OPEN_GLOBAL_SEARCH))
 */

const RECENT_KEY = "globalSearch.recent";
const MAX_RECENT = 5;

const readRecent = () => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
};
const saveRecent = (url) => {
  try {
    const next = [url, ...readRecent().filter((u) => u !== url)].slice(0, MAX_RECENT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable: recent pages are simply not kept
  }
};

const clean = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// "Material Requisition" -> "mr", "Goods Receipt (GRN)" -> "grg"
const initials = (v) => clean(v).split(" ").filter(Boolean).map((w) => w[0]).join("");

/** Flat list of pages: { key, name, parents: [..], url, icon } */
const flatten = (items, parents = [], base = "") =>
  (items || []).flatMap((item) => {
    if (item.subComponents?.length) {
      // Group: its pages are built as `${group link}${page link}` (as in the sidebar)
      return flatten(item.subComponents, [...parents, item.name], item.link);
    }
    if (!item.link) return [];
    const url = parents.length ? `${base}${item.link}` : item.link;
    return [{ key: `${parents.join(">")}>${item.name}>${url}`, name: item.name, parents, url, icon: item.icon }];
  });

/** How well a page matches the words typed (0 = no match) */
const score = (page, words) => {
  const name = clean(page.name);
  const parent = clean(page.parents.join(" "));
  const abbr = initials(page.name);
  let total = 0;
  for (const word of words) {
    let s = 0;
    if (name === word) s = 100;
    else if (abbr === word) s = 90;
    else if (name.startsWith(word)) s = 80;
    else if (name.split(" ").some((w) => w.startsWith(word))) s = 60;
    else if (abbr.startsWith(word) && word.length > 1) s = 50;
    else if (name.includes(word)) s = 40;
    else if (parent.split(" ").some((w) => w.startsWith(word))) s = 25;
    else if (parent.includes(word)) s = 15;
    if (!s) return 0; // every word must match something
    total += s;
  }
  return total;
};

/** Text with the typed words in bold */
const Highlight = ({ text, words }) => {
  if (!words.length) return text;
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
  return String(text)
    .split(pattern)
    .map((part, i) => (i % 2 === 1 ? <Box as="mark" key={i} bg="yellow.100" color="inherit" px={0} borderRadius="2px">{part}</Box> : part));
};

export default function GlobalSearch({ navItems }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef(null);
  const inputRef = useRef(null);

  const pages = useMemo(() => {
    const seen = new Set();
    return flatten(navItems).filter((p) => (seen.has(p.url) ? false : seen.add(p.url)));
  }, [navItems]);

  const words = useMemo(() => clean(query).split(" ").filter(Boolean), [query]);

  // Typed: best matches first. Empty: recent pages, then every page in sidebar order.
  const results = useMemo(() => {
    if (words.length) {
      return pages
        .map((p, i) => ({ ...p, s: score(p, words), i }))
        .filter((p) => p.s > 0)
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .map((p) => ({ ...p, section: "Results" }));
    }
    const recent = readRecent().map((url) => pages.find((p) => p.url === url)).filter(Boolean);
    return [
      ...recent.map((p) => ({ ...p, section: "Recent", key: `recent-${p.key}` })),
      ...pages.map((p) => ({ ...p, section: p.parents[0] || "Pages" })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, words, isOpen]);

  const open = useCallback(() => {
    setQuery("");
    setActive(0);
    setIsOpen(true);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);

  const go = useCallback(
    (page) => {
      if (!page) return;
      saveRecent(page.url);
      setIsOpen(false);
      navigate(page.url);
    },
    [navigate]
  );

  // Keyboard shortcut and the "open" event (from the top bar button)
  useEffect(() => {
    const onKey = (e) => {
      const key = (e.key || "").toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && key === "k") {
        e.preventDefault();
        setIsOpen((wasOpen) => {
          if (!wasOpen) {
            setQuery("");
            setActive(0);
          }
          return !wasOpen;
        });
      } else if (e.ctrlKey && !e.metaKey && (e.code === "Space" || key === " ")) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_GLOBAL_SEARCH, open);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_GLOBAL_SEARCH, open);
    };
  }, [open]);

  useEffect(() => setActive(0), [query]);

  // Keep the highlighted row in view
  useEffect(() => {
    const row = listRef.current?.querySelector(`[data-index="${active}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onInputKey = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(results[active]);
    }
  };

  const shortcut = isMac() ? "⌘ K" : "Ctrl K";

  return (
    <Modal isOpen={isOpen} onClose={close} size="xl" initialFocusRef={inputRef} motionPreset="slideInTop" scrollBehavior="inside">
      <ModalOverlay bg="blackAlpha.400" />
      <ModalContent mt="10vh" mx={4} overflow="hidden" borderRadius="lg" data-testid="global-search">
        <Box borderBottom="1px solid" borderColor="gray.100" px={3} py={2}>
          <InputGroup size="lg">
            <InputLeftElement pointerEvents="none" h="100%">
              <Icon as={FiSearch} color="gray.400" />
            </InputLeftElement>
            <Input
              ref={inputRef}
              variant="unstyled"
              pl={10}
              h="44px"
              fontSize="md"
              placeholder="Search pages… e.g. purchase order, grn, supplier"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onInputKey}
              aria-label="Search pages"
            />
            <Kbd alignSelf="center" fontSize="10px" color="gray.500">esc</Kbd>
          </InputGroup>
        </Box>
        <ModalBody px={2} py={2} maxH="60vh" ref={listRef}>
          {results.length === 0 ? (
            <Box py={10} textAlign="center">
              <Text fontSize="sm" color="gray.600">No page matches “{query}”</Text>
              <Text fontSize="xs" color="gray.400" mt={1}>Try another word, like “paper”, “rfq” or “report”.</Text>
            </Box>
          ) : (
            results.map((page, index) => {
              const showSection = index === 0 || results[index - 1].section !== page.section;
              const isCurrent = location.pathname === page.url || location.pathname.startsWith(`${page.url}/`);
              const isActive = index === active;
              return (
                <Box key={page.key}>
                  {showSection && (
                    <Text fontSize="10px" fontWeight="700" color="gray.400" textTransform="uppercase" letterSpacing="0.06em" px={3} pt={index === 0 ? 1 : 3} pb={1}>
                      {page.section}
                    </Text>
                  )}
                  <Flex
                    data-index={index}
                    role="option"
                    aria-selected={isActive}
                    align="center"
                    gap={3}
                    px={3}
                    py={2}
                    borderRadius="md"
                    cursor="pointer"
                    bg={isActive ? "blue.50" : "transparent"}
                    onMouseMove={() => active !== index && setActive(index)}
                    onClick={() => go(page)}
                  >
                    <Flex w="30px" h="30px" align="center" justify="center" borderRadius="md" bg={isActive ? "white" : "gray.50"} flexShrink={0}>
                      {page.icon && <Icon as={page.icon} color={isActive ? "blue.600" : "gray.500"} />}
                    </Flex>
                    <Box minW={0} flex={1}>
                      <Text fontSize="sm" fontWeight="500" color="gray.800" noOfLines={1}>
                        <Highlight text={page.name} words={words} />
                      </Text>
                      {page.parents.length > 0 && (
                        <Text fontSize="xs" color="gray.500" noOfLines={1}>
                          <Highlight text={page.parents.join(" › ")} words={words} />
                        </Text>
                      )}
                    </Box>
                    {isCurrent && <Text fontSize="10px" color="green.600" fontWeight="600">Current page</Text>}
                    {isActive && <Icon as={FiCornerDownLeft} color="blue.500" />}
                  </Flex>
                </Box>
              );
            })
          )}
        </ModalBody>
        <HStack borderTop="1px solid" borderColor="gray.100" px={4} py={2} spacing={4} fontSize="11px" color="gray.500">
          <HStack spacing={1}><Kbd fontSize="10px">↑</Kbd><Kbd fontSize="10px">↓</Kbd><Text>to move</Text></HStack>
          <HStack spacing={1}><Kbd fontSize="10px">↵</Kbd><Text>to open</Text></HStack>
          <HStack spacing={1}><Kbd fontSize="10px">esc</Kbd><Text>to close</Text></HStack>
          <Text ml="auto !important">{shortcut} opens this anywhere</Text>
        </HStack>
      </ModalContent>
    </Modal>
  );
}
