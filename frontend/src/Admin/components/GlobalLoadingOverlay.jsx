import React, { useEffect, useState } from "react";
import { Center, Spinner, Text, VStack } from "@chakra-ui/react";
import { useIsLoading } from "../context/LaderContext";

// A request that finishes quickly never blocks the screen
const SHOW_AFTER_MS = 300;

/**
 * Full-screen "Loading..." overlay shown while any callApi request with needsLoader is in flight
 * (saves, deletes, long actions) — and only once it has taken longer than SHOW_AFTER_MS.
 * It is the only component subscribed to the loader state, so the app shell doesn't re-render
 * on every request.
 */
export default function GlobalLoadingOverlay() {
  const isLoading = useIsLoading();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isLoading) {
      setVisible(false);
      return undefined;
    }
    const t = setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [isLoading]);

  if (!isLoading || !visible) return null;

  return (
    <Center
      sx={{
        position: "fixed",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        backgroundColor: "rgba(0, 0, 0, 0.5)",
        zIndex: 1021,
        display: "flex",
        flexDirection: "column",
        gap: 3,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <VStack>
        <Spinner thickness="4px" speed="0.65s" emptyColor="gray.200" color="#275B9B" size="xl" />
        <Text color="#B5B5C3">Loading...</Text>
      </VStack>
    </Center>
  );
}
