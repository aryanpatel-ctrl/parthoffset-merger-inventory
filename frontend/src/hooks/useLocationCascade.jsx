import { useState, useEffect, useCallback } from "react";
import { locationService } from "../api/services";

/**
 * useLocationCascade Hook
 *
 * Provides location cascading functionality (Country → State → City).
 * Extracts common location selection logic from Custom*Model.jsx components.
 *
 * Usage:
 * const {
 *   countries, states, cities,
 *   loading,
 *   handleCountryChange, handleStateChange, handleCityChange,
 *   setStates, setCities,
 * } = useLocationCascade({
 *   selectedCountry: formData.country,
 *   selectedState: formData.state,
 *   onCountryChange: (country) => setFormData(prev => ({ ...prev, country, state: null, city: null })),
 *   onStateChange: (state) => setFormData(prev => ({ ...prev, state, city: null })),
 *   onCityChange: (city) => setFormData(prev => ({ ...prev, city })),
 *   autoFetch: true, // Auto-fetch countries on mount
 * });
 */
export const useLocationCascade = ({
  selectedCountry = null,
  selectedState = null,
  onCountryChange,
  onStateChange,
  onCityChange,
  autoFetch = true,
}) => {
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [cities, setCities] = useState([]);
  const [loading, setLoading] = useState({
    countries: false,
    states: false,
    cities: false,
  });

  /**
   * Fetch all countries on mount
   */
  useEffect(() => {
    if (!autoFetch) return;

    const fetchCountries = async () => {
      try {
        setLoading(prev => ({ ...prev, countries: true }));
        const response = await locationService.getCountries();
        if (response.status === true) {
          setCountries(response.data || []);
        }
      } catch (error) {
        console.error("Error fetching countries:", error);
      } finally {
        setLoading(prev => ({ ...prev, countries: false }));
      }
    };

    fetchCountries();
  }, [autoFetch]);

  /**
   * Fetch states when country changes
   */
  useEffect(() => {
    const fetchStates = async () => {
      if (!selectedCountry?.iso2) {
        setStates([]);
        setCities([]);
        return;
      }

      try {
        setLoading(prev => ({ ...prev, states: true }));
        setStates([]); // Clear states
        if (selectedCountry?.iso2 !== "IN" && selectedCountry?.name !== "India") {
          setCities([]); // Clear cities
        }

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
        setLoading(prev => ({ ...prev, states: false }));
      }
    };

    fetchStates();
  }, [selectedCountry?.iso2]);

  /**
   * Fetch cities when state changes
   */
  useEffect(() => {
    const fetchCities = async () => {
      // For India, city dropdown is filtered by pincode (Data.gov.in) instead of state-wide cities
      if (selectedCountry?.iso2 === "IN" || selectedCountry?.name === "India") {
        return;
      }

      if (!selectedCountry?.iso2 || !selectedState?.iso2) {
        setCities([]);
        return;
      }

      try {
        setLoading(prev => ({ ...prev, cities: true }));
        setCities([]); // Clear cities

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
        setLoading(prev => ({ ...prev, cities: false }));
      }
    };

    fetchCities();
  }, [selectedCountry?.iso2, selectedState?.iso2]);

  /**
   * Handle country selection
   */
  const handleCountryChange = useCallback((country) => {
    onCountryChange?.(country);
  }, [onCountryChange]);

  /**
   * Handle state selection
   */
  const handleStateChange = useCallback((state) => {
    onStateChange?.(state);
  }, [onStateChange]);

  /**
   * Handle city selection
   */
  const handleCityChange = useCallback((city) => {
    onCityChange?.(city);
  }, [onCityChange]);

  /**
   * Find country by ISO2 code
   */
  const findCountry = useCallback((iso2) => {
    return countries.find(c => c.iso2 === iso2);
  }, [countries]);

  /**
   * Find state by ISO2 code
   */
  const findState = useCallback((iso2) => {
    return states.find(s => s.iso2 === iso2);
  }, [states]);

  /**
   * Find city by ID
   */
  const findCity = useCallback((id) => {
    return cities.find(c => c.id === id || c._id === id);
  }, [cities]);

  /**
   * Reset all location data
   */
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
    reset,
  };
};

/**
 * useMultiLocationCascade Hook
 *
 * For forms with multiple address sections (e.g., Client with Office + Factory addresses).
 * Creates independent location cascades for each section.
 *
 * Usage:
 * const { office, factory, countries } = useMultiLocationCascade({
 *   sections: ['office', 'factory'],
 *   values: {
 *     office: { country: formData.officeCountry, state: formData.officeState },
 *     factory: { country: formData.factoryCountry, state: formData.factoryState },
 *   },
 *   onChange: (section, field, value) => {
 *     setFormData(prev => ({ ...prev, [`${section}${capitalize(field)}`]: value }));
 *   },
 * });
 */
export const useMultiLocationCascade = ({
  sections = [],
  values = {},
  onChange,
  autoFetch = true,
}) => {
  const [countries, setCountries] = useState([]);
  const [sectionData, setSectionData] = useState(() => {
    const initial = {};
    sections.forEach(section => {
      initial[section] = { states: [], cities: [], loading: { states: false, cities: false } };
    });
    return initial;
  });

  // Fetch countries on mount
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

  // Fetch states for each section when country changes
  useEffect(() => {
    sections.forEach(section => {
      const country = values[section]?.country;

      const fetchStates = async () => {
        if (!country?.iso2) {
          setSectionData(prev => ({
            ...prev,
            [section]: { ...prev[section], states: [], cities: [] }
          }));
          return;
        }

        setSectionData(prev => ({
          ...prev,
          [section]: { ...prev[section], loading: { ...prev[section].loading, states: true } }
        }));

        try {
          const response = await locationService.getStates(country.iso2);
          setSectionData(prev => ({
            ...prev,
            [section]: {
              ...prev[section],
              states: response.status ? response.data || [] : [],
              cities: (country?.iso2 === "IN" || country?.name === "India") ? prev[section].cities : [],
              loading: { ...prev[section].loading, states: false }
            }
          }));
        } catch (error) {
          console.error(`Error fetching states for ${section}:`, error);
          setSectionData(prev => ({
            ...prev,
            [section]: { ...prev[section], states: [], loading: { ...prev[section].loading, states: false } }
          }));
        }
      };

      fetchStates();
    });
  }, [sections.map(s => values[s]?.country?.iso2).join(",")]);

  // Fetch cities for each section when state changes
  useEffect(() => {
    sections.forEach(section => {
      const country = values[section]?.country;
      const state = values[section]?.state;

      const fetchCities = async () => {
        // For India, city dropdown is filtered by pincode (Data.gov.in) instead of state-wide cities
        if (country?.iso2 === "IN" || country?.name === "India") {
          return;
        }

        if (!country?.iso2 || !state?.iso2) {
          setSectionData(prev => ({
            ...prev,
            [section]: { ...prev[section], cities: [] }
          }));
          return;
        }

        setSectionData(prev => ({
          ...prev,
          [section]: { ...prev[section], loading: { ...prev[section].loading, cities: true } }
        }));

        try {
          const response = await locationService.getCities(country.iso2, state.iso2);
          setSectionData(prev => ({
            ...prev,
            [section]: {
              ...prev[section],
              cities: response.status ? response.data || [] : [],
              loading: { ...prev[section].loading, cities: false }
            }
          }));
        } catch (error) {
          console.error(`Error fetching cities for ${section}:`, error);
          setSectionData(prev => ({
            ...prev,
            [section]: { ...prev[section], cities: [], loading: { ...prev[section].loading, cities: false } }
          }));
        }
      };

      fetchCities();
    });
  }, [sections.map(s => `${values[s]?.country?.iso2}-${values[s]?.state?.iso2}`).join(",")]);

  // Create section-specific handlers
  const result = { countries, setCountries };

  sections.forEach(section => {
    result[section] = {
      states: sectionData[section]?.states || [],
      cities: sectionData[section]?.cities || [],
      loading: sectionData[section]?.loading || { states: false, cities: false },
      setStates: (states) => setSectionData(prev => ({
        ...prev,
        [section]: { ...prev[section], states }
      })),
      setCities: (cities) => setSectionData(prev => ({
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
      },
    };
  });

  return result;
};

export default useLocationCascade;
