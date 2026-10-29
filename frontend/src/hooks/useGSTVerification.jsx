import { useState, useCallback } from "react";
import { gstService, locationService } from "../api/services";
import { matchStateName } from "./usePincodeLookup";

/**
 * useGSTVerification Hook
 *
 * Provides GST verification functionality with captcha handling.
 * Extracts common GST verification logic from Custom*Model.jsx components.
 *
 * Usage:
 * const {
 *   captchaData, captchaInput, setCaptchaInput,
 *   isVerifying, isGstVerified, isCaptchaLoading,
 *   isDetailsVisible, setIsDetailsVisible,
 *   fetchCaptcha, verifyGST, handleSkip, errors: gstErrors
 * } = useGSTVerification({
 *   gstNo: formData.gstNo,
 *   onSuccess: (gstData, extractedData) => { ... },
 *   onError: (message) => showError("Error", message),
 *   autoFillLocation: true, // Enable advanced location auto-fill (Client-only)
 * });
 */
export const useGSTVerification = ({
  gstNo,
  onSuccess,
  onError,
  autoFillLocation = false,
  countries = [],
}) => {
  // GST Verification states
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(false);
  const [isGstVerified, setIsGstVerified] = useState(false);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const [errors, setErrors] = useState({});

  // GST State Code Map (for advanced location auto-fill)
  const GST_STATE_CODE_MAP = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
    "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
    "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
    "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
    "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
    "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
    "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh"
  };

  /**
   * Fetch new captcha from GST API
   */
  const fetchCaptcha = useCallback(async () => {
    try {
      setIsCaptchaLoading(true);
      setCaptchaInput("");
      const res = await gstService.getCaptcha();
      if (res.status && res.data?.image) {
        setCaptchaData(res.data);
      }
    } catch (error) {
      console.error("Error fetching captcha:", error);
    } finally {
      setIsCaptchaLoading(false);
    }
  }, []);

  /**
   * Extract address from GST response
   */
  const extractAddress = useCallback((gstData) => {
    let address = gstData.pradr?.adr || gstData.pradr?.addr?.adr || "";
    if (!address && (gstData.pradr?.addr || gstData.pradr)) {
      const addr = gstData.pradr?.addr || gstData.pradr;
      const { bnm, flno, st, loc, bno, adr, dst, city, stcd, pncd } = addr;
      address = [flno, bno, bnm, st, loc, dst, city, stcd, pncd].filter(Boolean).join(", ");
    }

    // Extract pincode from address
    let detectedPincode = gstData.pradr?.pncd || gstData.pradr?.addr?.pncd || "";
    const pincodeRegex = /\b\d{6}\b/;
    const match = address.match(pincodeRegex);
    if (match) {
      detectedPincode = match[0];
      address = address.replace(pincodeRegex, "").replace(/,\s*,/g, ",").replace(/,\s*$/, "").trim();
    }

    return { address, pincode: detectedPincode };
  }, []);

  /**
   * Perform advanced location auto-fill (Client-specific feature)
   */
  const autoFillLocationData = useCallback(async (gstData, gstNumber) => {
    if (!autoFillLocation || !gstNumber) return null;

    const countryIso = "IN";
    const india = countries.find(c => c.iso2 === countryIso) || { name: "India", iso2: "IN" };

    let targetState = null;
    let targetCity = null;
    let targetDist = gstData.pradr?.dist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || "";
    let allStates = [];
    let allCities = [];

    const gstStateCode = gstNumber.substring(0, 2);
    const stateNameFromCode = GST_STATE_CODE_MAP[gstStateCode];
    const stateNameFromApi = gstData.pradr?.addr?.st || gstData.pradr?.st || "";

    try {
      // Fetch states
      const statesRes = await locationService.getStates(countryIso);
      if (statesRes.status && Array.isArray(statesRes.data)) {
        allStates = statesRes.data;

        // Match state from GST code or API response
        targetState = allStates.find(s =>
          s.name.toLowerCase() === stateNameFromCode?.toLowerCase() ||
          s.name.toLowerCase() === stateNameFromApi?.toLowerCase()
        );
      }

      const { address, pincode: detectedPincode } = extractAddress(gstData);

      // For India, lookup pincode details to get pincode-filtered cities
      if (/^\d{6}$/.test(detectedPincode)) {
        try {
          const pinRes = await locationService.getPincodeDetails(detectedPincode);
          if (pinRes.status && pinRes.data && pinRes.data.found) {
            const pinData = pinRes.data;
            if (pinData.state && allStates.length > 0) {
              const matchedPinState = matchStateName(allStates, pinData.state);
              if (matchedPinState) targetState = matchedPinState;
            }
            if (pinData.district) targetDist = pinData.district;
            if (Array.isArray(pinData.cities)) {
              allCities = pinData.cities;
            }
          }
        } catch (pinErr) {
          console.error("Error fetching pincode details in GST verification:", pinErr);
        }
      }

      // If cities still empty and non-India or fallback
      if (allCities.length === 0 && targetState?.iso2) {
        try {
          const citiesRes = await locationService.getCities(countryIso, targetState.iso2);
          if (citiesRes.status && Array.isArray(citiesRes.data)) {
            allCities = citiesRes.data;
          }
        } catch (cityErr) {
          console.error("Error fetching cities in GST verification:", cityErr);
        }
      }

      if (allCities.length > 0) {
        const districtFromApi = (targetDist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || "").toLowerCase().trim();
        const cityFromApi = (gstData.pradr?.addr?.city || gstData.pradr?.city || "").toLowerCase().trim();
        const fullAddressLower = address.toLowerCase();

        targetCity = allCities.find(c => {
          const cityName = String(c.name || c.id || "").toLowerCase().trim();
          return cityName === cityFromApi || cityName === districtFromApi;
        });

        if (!targetCity) {
          targetCity = allCities.find(c => {
            const cityName = String(c.name || c.id || "").toLowerCase().trim();
            return (cityFromApi && cityFromApi.includes(cityName)) ||
              (districtFromApi && districtFromApi.includes(cityName)) ||
              cityName.includes(cityFromApi || "___") ||
              cityName.includes(districtFromApi || "___");
          });
        }

        if (!targetCity) {
          targetCity = allCities.find(c => {
            const cityName = String(c.name || c.id || "").toLowerCase().trim();
            return cityName.length > 3 && fullAddressLower.includes(cityName);
          });
        }

        if (!targetCity && allCities.length > 0) {
          targetCity = allCities[0];
        }
      }
    } catch (error) {
      console.error("Error auto-filling location:", error);
    }

    return {
      country: india,
      state: targetState,
      city: targetCity,
      district: targetDist,
      states: allStates,
      cities: allCities,
    };
  }, [autoFillLocation, countries, extractAddress, GST_STATE_CODE_MAP]);

  /**
   * Verify GST number with captcha
   */
  const verifyGST = useCallback(async () => {
    // Validation
    // if (!gstNo || gstNo.length !== 15) {
    //   setErrors(prev => ({ ...prev, gstNo: "Please enter a valid 15-digit GST No." }));
    //   return false;
    // }
    if (!captchaInput) {
      setErrors(prev => ({ ...prev, captchaInput: "Please enter captcha" }));
      return false;
    }
    if (!captchaData?.sessionId) {
      onError?.("Captcha session expired. Please refresh.");
      fetchCaptcha();
      return false;
    }

    setIsVerifying(true);
    try {
      const res = await gstService.getGSTDetails({
        sessionId: captchaData.sessionId,
        gstin: gstNo,
        captcha: captchaInput,
      });

      const serverData = res.data;
      if (res.status && serverData) {
        const gstData = serverData.data || serverData;
        const hasData = gstData.lgnm || gstData.legalName || gstData.legal_name || gstData.gstin;

        if (!hasData) {
          const errorMsg = gstData.message || gstData.error || gstData.error_msg || gstData.status_msg;
          onError?.(errorMsg || "Invalid GST No. or Captcha.");
          fetchCaptcha();
          return false;
        }

        // Extract data
        const { address, pincode } = extractAddress(gstData);
        const locationData = await autoFillLocationData(gstData, gstNo);

        const extractedData = {
          legalName: gstData.lgnm || gstData.legalName || gstData.legal_name || "",
          tradeName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || "",
          address,
          pincode,
          pan: gstNo.substring(2, 12),
          district: gstData.pradr?.dist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || "",
          ...locationData,
        };

        // Reset states
        setCaptchaData(null);
        setCaptchaInput("");
        setIsGstVerified(true);
        setIsDetailsVisible(true);
        setErrors({});

        onSuccess?.(gstData, extractedData);
        return true;
      } else {
        onError?.(serverData?.message || res.message || "Invalid Captcha or GST No.");
        fetchCaptcha();
        return false;
      }
    } catch (error) {
      console.error("Error verifying GST:", error);
      onError?.("An error occurred during verification.");
      return false;
    } finally {
      setIsVerifying(false);
    }
  }, [gstNo, captchaInput, captchaData, fetchCaptcha, extractAddress, autoFillLocationData, onSuccess, onError]);

  /**
   * Skip GST verification and show form directly
   */
  const handleSkip = useCallback(() => {
    setIsDetailsVisible(true);
    setCaptchaData(null);
    setCaptchaInput("");
  }, []);

  /**
   * Reset all GST verification state
   */
  const reset = useCallback(() => {
    setCaptchaData(null);
    setCaptchaInput("");
    setIsVerifying(false);
    setIsDetailsVisible(false);
    setIsGstVerified(false);
    setIsCaptchaLoading(false);
    setErrors({});
  }, []);

  return {
    // State
    captchaData,
    captchaInput,
    setCaptchaInput,
    isVerifying,
    isGstVerified,
    isCaptchaLoading,
    isDetailsVisible,
    setIsDetailsVisible,
    errors,
    setErrors,

    // Actions
    fetchCaptcha,
    verifyGST,
    handleSkip,
    reset,
  };
};

export default useGSTVerification;
