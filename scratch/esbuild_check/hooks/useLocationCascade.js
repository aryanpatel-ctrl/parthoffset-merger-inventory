import { useState, useEffect, useCallback } from "react";
import { locationService } from "../api/services";
export const useLocationCascade = ({
  selectedCountry = null,
  selectedState = null,
  onCountryChange,
  onStateChange,
  onCityChange,
  autoFetch = true
}) => {
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [cities, setCities] = useState([]);
  const [loading, setLoading] = useState({
    countries: false,
    states: false,
    cities: false
  });
  useEffect(() => {
    if (!autoFetch) return;
    const fetchCountries = async () => {
      try {
        setLoading((prev) => ({ ...prev, countries: true }));
        const response = await locationService.getCountries();
        if (response.status === true) {
          setCountries(response.data || []);
        }
      } catch (error) {
        console.error("Error fetching countries:", error);
      } finally {
        setLoading((prev) => ({ ...prev, countries: false }));
      }
    };
    fetchCountries();
  }, [autoFetch]);
  useEffect(() => {
    const fetchStates = async () => {
      if (!selectedCountry?.iso2) {
        setStates([]);
        setCities([]);
        return;
      }
      try {
        setLoading((prev) => ({ ...prev, states: true }));
        setStates([]);
        setCities([]);
        const response = await locationService.getStates(selectedCountry.iso2);
        if (response.status === true) {
          setStates(response.data || []);
        } else {
          setStates([]);
        }
      } catch (error) {
        console.error("Error fetching states:", error);
        setStates([]);
      } finally {
        setLoading((prev) => ({ ...prev, states: false }));
      }
    };
    fetchStates();
  }, [selectedCountry]);
  useEffect(() => {
    const fetchCities = async () => {
      if (!selectedCountry?.iso2 || !selectedState?.iso2) {
        setCities([]);
        return;
      }
      if (selectedCountry?.iso2 === "IN" || selectedCountry?.name === "India") {
        return;
      }
      try {
        setLoading((prev) => ({ ...prev, cities: true }));
        setCities([]);
        const response = await locationService.getCities(
          selectedCountry.iso2,
          selectedState.iso2
        );
        if (response.status === true) {
          setCities(response.data || []);
        } else {
          setCities([]);
        }
      } catch (error) {
        console.error("Error fetching cities:", error);
        setCities([]);
      } finally {
        setLoading((prev) => ({ ...prev, cities: false }));
      }
    };
    fetchCities();
  }, [selectedCountry, selectedState]);
  const handleCountryChange = useCallback((country) => {
    onCountryChange?.(country);
  }, [onCountryChange]);
  const handleStateChange = useCallback((state) => {
    onStateChange?.(state);
  }, [onStateChange]);
  const handleCityChange = useCallback((city) => {
    onCityChange?.(city);
  }, [onCityChange]);
  const findCountry = useCallback((iso2) => {
    return countries.find((c) => c.iso2 === iso2);
  }, [countries]);
  const findState = useCallback((iso2) => {
    return states.find((s) => s.iso2 === iso2);
  }, [states]);
  const findCity = useCallback((id) => {
    return cities.find((c) => c.id === id || c._id === id);
  }, [cities]);
  const reset = useCallback(() => {
    setStates([]);
    setCities([]);
  }, []);
  return {
    // Data
    countries,
    states,
    cities,
    loading,
    // Setters (for external state sync)
    setCountries,
    setStates,
    setCities,
    // Handlers
    handleCountryChange,
    handleStateChange,
    handleCityChange,
    // Utilities
    findCountry,
    findState,
    findCity,
    reset
  };
};
export const useMultiLocationCascade = ({
  sections = [],
  values = {},
  onChange,
  autoFetch = true
}) => {
  const [countries, setCountries] = useState([]);
  const [sectionData, setSectionData] = useState(() => {
    const initial = {};
    sections.forEach((section) => {
      initial[section] = { states: [], cities: [], loading: { states: false, cities: false } };
    });
    return initial;
  });
  useEffect(() => {
    if (!autoFetch) return;
    const fetchCountries = async () => {
      try {
        const response = await locationService.getCountries();
        if (response.status === true) {
          setCountries(response.data || []);
        }
      } catch (error) {
        console.error("Error fetching countries:", error);
      }
    };
    fetchCountries();
  }, [autoFetch]);
  useEffect(() => {
    sections.forEach((section) => {
      const country = values[section]?.country;
      const fetchStates = async () => {
        if (!country?.iso2) {
          setSectionData((prev) => ({
            ...prev,
            [section]: { ...prev[section], states: [], cities: [] }
          }));
          return;
        }
        setSectionData((prev) => ({
          ...prev,
          [section]: { ...prev[section], loading: { ...prev[section].loading, states: true } }
        }));
        try {
          const response = await locationService.getStates(country.iso2);
          setSectionData((prev) => ({
            ...prev,
            [section]: {
              ...prev[section],
              states: response.status ? response.data || [] : [],
              cities: [],
              loading: { ...prev[section].loading, states: false }
            }
          }));
        } catch (error) {
          console.error(`Error fetching states for ${section}:`, error);
          setSectionData((prev) => ({
            ...prev,
            [section]: { ...prev[section], states: [], loading: { ...prev[section].loading, states: false } }
          }));
        }
      };
      fetchStates();
    });
  }, [sections.map((s) => values[s]?.country?.iso2).join(",")]);
  useEffect(() => {
    sections.forEach((section) => {
      const country = values[section]?.country;
      const state = values[section]?.state;
      const fetchCities = async () => {
        if (!country?.iso2 || !state?.iso2) {
          setSectionData((prev) => ({
            ...prev,
            [section]: { ...prev[section], cities: [] }
          }));
          return;
        }
        if (country?.iso2 === "IN" || country?.name === "India") {
          return;
        }
        setSectionData((prev) => ({
          ...prev,
          [section]: { ...prev[section], loading: { ...prev[section].loading, cities: true } }
        }));
        try {
          const response = await locationService.getCities(country.iso2, state.iso2);
          setSectionData((prev) => ({
            ...prev,
            [section]: {
              ...prev[section],
              cities: response.status ? response.data || [] : [],
              loading: { ...prev[section].loading, cities: false }
            }
          }));
        } catch (error) {
          console.error(`Error fetching cities for ${section}:`, error);
          setSectionData((prev) => ({
            ...prev,
            [section]: { ...prev[section], cities: [], loading: { ...prev[section].loading, cities: false } }
          }));
        }
      };
      fetchCities();
    });
  }, [sections.map((s) => `${values[s]?.country?.iso2}-${values[s]?.state?.iso2}`).join(",")]);
  const result = { countries, setCountries };
  sections.forEach((section) => {
    result[section] = {
      states: sectionData[section]?.states || [],
      cities: sectionData[section]?.cities || [],
      loading: sectionData[section]?.loading || { states: false, cities: false },
      setStates: (states) => setSectionData((prev) => ({
        ...prev,
        [section]: { ...prev[section], states }
      })),
      setCities: (cities) => setSectionData((prev) => ({
        ...prev,
        [section]: { ...prev[section], cities }
      })),
      handleCountryChange: (country) => {
        onChange?.(section, "country", country);
        onChange?.(section, "state", null);
        onChange?.(section, "city", null);
      },
      handleStateChange: (state) => {
        onChange?.(section, "state", state);
        onChange?.(section, "city", null);
      },
      handleCityChange: (city) => {
        onChange?.(section, "city", city);
      }
    };
  });
  return result;
};
export default useLocationCascade;
