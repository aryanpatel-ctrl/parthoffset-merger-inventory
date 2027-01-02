import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Box, Button, Flex, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Tag, Text, Tooltip,
} from "@chakra-ui/react";
import { MdQrCodeScanner } from "react-icons/md";
import { FiCamera } from "react-icons/fi";
import apiClient from "../../api/client";
import { getErrorMessage } from "../../api/query";
import { openable, pageOfMatch, wordsOfMatch } from "../../shared/scan/scanPages";

/** The formats a label of ours or a supplier's may carry */
const FORMATS = ["qr_code", "code_128", "code_39", "ean_13", "data_matrix"];
const cameraReads = () => typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia;
const typingIn = (el) => !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);

/**
 * Scan, on the top bar of every page. A barcode scanner types its code and presses Enter: with no box in use anywhere
 * on the page that is read at once, from any screen; or the Scan button opens the box to scan or type into, and a phone
 * or a tablet reads with its camera. One thing found opens its page; a work order shows its operations with where each
 * stands, to open the one in hand. Nothing is changed by a scan
 */
export default function ScanBox() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [found, setFound] = useState(null);
  const [camera, setCamera] = useState(false);
  const input = useRef(null);
  const video = useRef(null);

  const close = useCallback(() => { setOpen(false); setCamera(false); setCode(""); setProblem(""); setFound(null); }, []);
  const go = useCallback((m) => { const page = pageOfMatch(m); if (!page) return; close(); navigate(page.to, page.state ? { state: page.state } : undefined); }, [close, navigate]);

  const look = useCallback(async (given) => {
    const text = String(given || "").trim();
    if (!text) return;
    setBusy(true); setProblem(""); setFound(null); setCamera(false);
    try {
      const res = await apiClient.get(`/scan?code=${encodeURIComponent(text)}`);
      const matches = openable(res?.data?.matches);
      if (!matches.length) { setOpen(true); setProblem(`${text} has no page of its own`); return; }
      // One thing, and not a work order with operations to choose from: straight to its page
      if (matches.length === 1 && !(matches[0].operations?.length)) { go(matches[0]); return; }
      setOpen(true); setCode(text); setFound(matches);
    } catch (e) {
      setOpen(true); setCode(text); setProblem(getErrorMessage(e, `Nothing found for ${text}`));
    } finally { setBusy(false); }
  }, [go]);

  // A scanner's typing with no box in use: quick keys ending in Enter (a person types slower than 60 ms a key)
  useEffect(() => {
    let buffer = ""; let last = 0;
    const onKey = (e) => {
      if (open || typingIn(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) { buffer = ""; return; }
      const now = Date.now();
      if (now - last > 60) buffer = "";
      last = now;
      if (e.key === "Enter") { if (buffer.length >= 4) { e.preventDefault(); look(buffer); } buffer = ""; return; }
      if (e.key.length === 1) buffer += e.key;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, look]);

  // The camera, while it is on: reads until a code is seen, then looks it up
  useEffect(() => {
    if (!camera) return undefined;
    let stream = null; let timer = null; let stopped = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.current.srcObject = stream;
        await video.current.play();
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const detector = new window.BarcodeDetector({ formats: FORMATS.filter((f) => supported.includes(f)) });
        timer = setInterval(async () => {
          try {
            const seen = await detector.detect(video.current);
            if (seen[0]?.rawValue) look(seen[0].rawValue);
          } catch { /* a frame not ready yet */ }
        }, 300);
      } catch (e) {
        setCamera(false);
        setProblem(e?.name === "NotAllowedError" ? "The camera is not allowed for this site" : "The camera could not be opened");
      }
    })();
    return () => { stopped = true; if (timer) clearInterval(timer); if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, [camera, look]);

  return (
    <>
      <Tooltip label="Scan a barcode or type a number" hasArrow>
        <IconButton size="sm" variant="outline" borderColor="gray.200" color="gray.600" icon={<MdQrCodeScanner />} aria-label="Scan" onClick={() => setOpen(true)} mr={2} data-testid="scan-open" />
      </Tooltip>
      <Modal isOpen={open} onClose={close} initialFocusRef={input} size="md">
        <ModalOverlay />
        <ModalContent data-testid="scan-box">
          <ModalHeader fontSize="1rem" pb={1}>Scan</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={5}>
            <Flex gap={2} as="form" onSubmit={(e) => { e.preventDefault(); look(code); }}>
              <Input ref={input} size="sm" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan, or type a number: WO-2026-0128, a tool, an item" autoComplete="off" data-testid="scan-code" />
              <Button size="sm" type="submit" colorScheme="blue" isLoading={busy} data-testid="scan-go">Open</Button>
              {cameraReads() && (
                <Tooltip label={camera ? "Stop the camera" : "Read with the camera"} hasArrow>
                  <IconButton size="sm" variant={camera ? "solid" : "outline"} icon={<FiCamera />} aria-label="Camera" onClick={() => { setProblem(""); setCamera((c) => !c); }} data-testid="scan-camera" />
                </Tooltip>
              )}
            </Flex>
            {camera && <Box as="video" ref={video} muted playsInline mt={3} w="100%" borderRadius="md" bg="black" maxH="260px" />}
            {problem && <Text mt={3} fontSize="0.8rem" color="red.600" data-testid="scan-problem">{problem}</Text>}
            {found && (
              <Box mt={3} data-testid="scan-found">
                {found.map((m) => (
                  <Box key={`${m.kind}-${m._id}`} mb={2}>
                    <Flex align="center" gap={2} p={2} borderRadius="md" border="1px solid" borderColor="gray.200" cursor="pointer" _hover={{ bg: "gray.50" }} onClick={() => go(m)} data-testid="scan-match">
                      <Box flex="1" minW={0}>
                        <Text fontSize="0.85rem" fontWeight="600" noOfLines={1}>{wordsOfMatch(m)}</Text>
                        {m.name && <Text fontSize="0.75rem" color="gray.600" noOfLines={1}>{m.name}</Text>}
                      </Box>
                      {m.status && <Tag size="sm">{String(m.status).replace(/_/g, " ")}</Tag>}
                    </Flex>
                    {(m.operations || []).map((o) => (
                      <Flex key={o.seq} align="center" gap={2} ml={4} mt={1} px={2} py={1} borderRadius="md" cursor="pointer" _hover={{ bg: "blue.50" }}
                        onClick={() => go({ kind: "operation", woId: m._id, seq: o.seq })} data-testid="scan-operation">
                        <Text fontSize="0.8rem" flex="1" noOfLines={1}>{o.seq} {o.label}{o.machine ? ` · ${o.machine}` : ""}</Text>
                        <Tag size="sm" colorScheme={o.state === "Running" ? "green" : o.state === "Done" ? "gray" : "blue"}>{o.state}</Tag>
                      </Flex>
                    ))}
                  </Box>
                ))}
              </Box>
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}
