import { useState, useCallback, useRef } from "react";
import { locationService } from "../api/services";

/**
 * Normalizes and matches an API state name with the states list
 * Handles variations like "Jammu and Kashmir" vs "Jammu & Kashmir", "Delhi" vs "NCT of Delhi", etc.
 */
export const matchStateName = (statesList, apiStateName) => {
  if (!Array.isArray(statesList) || !apiStateName) return null;
  const cleanTarget = String(apiStateName).toLowerCase().replace(/[^a-z0-9]/g, "");

  // 1. Direct or normalized match
  const directMatch = statesList.find((s) => {
    const sClean = String(s.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return sClean === cleanTarget;
  });
  if (directMatch) return directMatch;

  // 2. Partial inclusion match
  const partialMatch = statesList.find((s) => {
    const sClean = String(s.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return sClean.length > 2 && (sClean.includes(cleanTarget) || cleanTarget.includes(sClean));
  });

  return partialMatch || null;
};

/**
 * usePincodeLookup Hook
 *
 * Implements centralized Pincode lookup via backend proxy.
 * - Triggers on valid 6-digit pincode
 * - Handles loading and 24h caching
 * - When found (postalpincode or datagovin): Auto-fills State, Dist, and populates Localities/Cities dropdown
 * - When NOT found or external error: Unlocks State (all states) and City as free-text input (Manual Fallback)
 * - Never blocks the user from proceeding
 */
export const usePincodeLookup = () => {
  const [loadingMap, setLoadingMap] = useState({});
  const [manualFallbackMap, setManualFallbackMap] = useState({});
  const lastFetchedPinRef = useRef({});

  /**
   * Fetch and populate location by pincode
   * @param {string} pincode - 6-digit pincode
   * @param {Array} statesList - Available states list for country
   * @param {Object} options - Configuration and callbacks
   * @param {string} options.key - Unique key for multi-pincode forms (e.g. 'office', 'factory', 'unit_0')
   * @param {Function} options.onClear - Callback to clear previous state and district
   * @param {Function} options.onSuccess - Callback({ state, district, rawState, cities, statesList, source })
   * @param {Function} options.onNotFound - Callback({ pincode, reason, statesList })
   * @param {Function} options.onError - Callback(errorMessage, { isManualFallback, reason })
   */
  const handlePincodeChange = useCallback(
    async (pincode, statesList = [], options = {}) => {
      const {
        key = "default",
        onClear,
        onSuccess,
        onNotFound,
        onError,
      } = options;

      const cleanPin = String(pincode || "").trim();

      // If pincode changed from what was fetched, clear previous location data and reset fallback flag
      if (lastFetchedPinRef.current[key] && lastFetchedPinRef.current[key] !== cleanPin) {
        lastFetchedPinRef.current[key] = null;
        setManualFallbackMap((prev) => ({ ...prev, [key]: false }));
        if (typeof onClear === "function") {
          onClear();
        }
      }

      // If not 6 digits, do not trigger API call
      if (!/^\d{6}$/.test(cleanPin)) {
        return;
      }

      // Start loading & clear previous location
      setLoadingMap((prev) => ({ ...prev, [key]: true }));
      if (typeof onClear === "function") {
        onClear();
      }

      try {
        const res = await locationService.getPincodeDetails(cleanPin);

        // Ensure we have India states loaded so state dropdown is ready either way
        let currentStates = statesList;
        if (!currentStates || currentStates.length === 0) {
          const statesRes = await locationService.getStates("IN");
          if (statesRes.status && Array.isArray(statesRes.data)) {
            currentStates = statesRes.data;
          }
        }

        if (res.status && res.data && res.data.found) {
          const { state: apiState, district: apiDistrict, source } = res.data;
          lastFetchedPinRef.current[key] = cleanPin;
          setManualFallbackMap((prev) => ({ ...prev, [key]: false }));

          const matchedState = matchStateName(currentStates, apiState) || {
            name: apiState,
            iso2: "",
          };

          // Use cities directly from Pincode details (filtered by pincode)
          let citiesList = Array.isArray(res.data.cities) ? [...res.data.cities] : [];

          // Preserve saved city in edit mode if provided and not in the freshly fetched list
          const savedCityName = String(
            typeof options.savedCity === "object"
              ? options.savedCity?.name || options.savedCity?.id || ""
              : options.savedCity || ""
          ).trim();

          if (savedCityName) {
            const exists = citiesList.some(
              (c) => String(c.name || c.id || "").trim().toLowerCase() === savedCityName.toLowerCase()
            );
            if (!exists) {
              citiesList = [{ id: savedCityName, name: savedCityName }, ...citiesList];
            }
          }

          if (typeof onSuccess === "function") {
            onSuccess({
              state: matchedState,
              district: apiDistrict || "",
              rawState: apiState,
              statesList: currentStates,
              cities: citiesList,
              source: source || "postalpincode",
            });
          }
        } else {
          // Manual Fallback: Pincode not found in external databases or server error
          lastFetchedPinRef.current[key] = cleanPin;
          setManualFallbackMap((prev) => ({ ...prev, [key]: true }));

          const reason = res.data?.reason || "not_found";
          const fallbackMsg = reason === "error"
            ? "Pincode service temporarily unreachable. Please select State and enter City manually."
            : "Pincode not found — please select State and enter City manually.";

          if (typeof onNotFound === "function") {
            onNotFound({
              pincode: cleanPin,
              reason,
              statesList: currentStates,
              message: fallbackMsg,
            });
          }

          if (typeof onError === "function") {
            onError(fallbackMsg, { isManualFallback: true, reason });
          }
        }
      } catch (err) {
        console.error("usePincodeLookup error:", err);
        lastFetchedPinRef.current[key] = cleanPin;
        setManualFallbackMap((prev) => ({ ...prev, [key]: true }));

        const fallbackMsg = "Pincode lookup error. Please select State and enter City manually.";
        if (typeof onNotFound === "function") {
          onNotFound({
            pincode: cleanPin,
            reason: "error",
            statesList,
            message: fallbackMsg,
          });
        }
        if (typeof onError === "function") {
          onError(fallbackMsg, { isManualFallback: true, reason: "error" });
        }
      } finally {
        setLoadingMap((prev) => ({ ...prev, [key]: false }));
      }
    },
    []
  );

  return {
    loadingMap,
    manualFallbackMap,
    isPincodeLoading: (key = "default") => Boolean(loadingMap[key]),
    isManualFallback: (key = "default") => Boolean(manualFallbackMap[key]),
    setManualFallback: (key = "default", val = true) => setManualFallbackMap((prev) => ({ ...prev, [key]: val })),
    handlePincodeChange,
  };
};

export default usePincodeLookup;
