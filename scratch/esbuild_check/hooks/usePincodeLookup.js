import { useState, useCallback, useRef } from "react";
import { locationService } from "../api/services";
export const matchStateName = (statesList, apiStateName) => {
  if (!Array.isArray(statesList) || !apiStateName) return null;
  const cleanTarget = String(apiStateName).toLowerCase().replace(/[^a-z0-9]/g, "");
  const directMatch = statesList.find((s) => {
    const sClean = String(s.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return sClean === cleanTarget;
  });
  if (directMatch) return directMatch;
  const partialMatch = statesList.find((s) => {
    const sClean = String(s.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return sClean.length > 2 && (sClean.includes(cleanTarget) || cleanTarget.includes(sClean));
  });
  return partialMatch || null;
};
export const usePincodeLookup = () => {
  const [loadingMap, setLoadingMap] = useState({});
  const lastFetchedPinRef = useRef({});
  const handlePincodeChange = useCallback(
    async (pincode, statesList = [], options = {}) => {
      const {
        key = "default",
        onClear,
        onSuccess,
        onError
      } = options;
      const cleanPin = String(pincode || "").trim();
      if (lastFetchedPinRef.current[key] && lastFetchedPinRef.current[key] !== cleanPin) {
        lastFetchedPinRef.current[key] = null;
        if (typeof onClear === "function") {
          onClear();
        }
      }
      if (!/^\d{6}$/.test(cleanPin)) {
        return;
      }
      setLoadingMap((prev) => ({ ...prev, [key]: true }));
      if (typeof onClear === "function") {
        onClear();
      }
      try {
        const res = await locationService.getPincodeDetails(cleanPin);
        if (res.status && res.data) {
          const { state: apiState, district: apiDistrict } = res.data;
          lastFetchedPinRef.current[key] = cleanPin;
          let currentStates = statesList;
          if (!currentStates || currentStates.length === 0) {
            const statesRes = await locationService.getStates("IN");
            if (statesRes.status && Array.isArray(statesRes.data)) {
              currentStates = statesRes.data;
            }
          }
          const matchedState = matchStateName(currentStates, apiState) || {
            name: apiState,
            iso2: ""
          };
          let citiesList = Array.isArray(res.data.cities) ? [...res.data.cities] : [];
          const savedCityName = String(
            typeof options.savedCity === "object" ? options.savedCity?.name || options.savedCity?.id || "" : options.savedCity || ""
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
              cities: citiesList
            });
          }
        } else {
          lastFetchedPinRef.current[key] = null;
          const msg = res.message || "Invalid Pincode or no matching data found.";
          if (typeof onClear === "function") {
            onClear();
          }
          if (typeof onError === "function") {
            onError(msg);
          }
        }
      } catch (err) {
        lastFetchedPinRef.current[key] = null;
        const msg = err?.message || "Failed to fetch Pincode details.";
        if (typeof onClear === "function") {
          onClear();
        }
        if (typeof onError === "function") {
          onError(msg);
        }
      } finally {
        setLoadingMap((prev) => ({ ...prev, [key]: false }));
      }
    },
    []
  );
  return {
    loadingMap,
    isPincodeLoading: (key = "default") => Boolean(loadingMap[key]),
    handlePincodeChange
  };
};
export default usePincodeLookup;
