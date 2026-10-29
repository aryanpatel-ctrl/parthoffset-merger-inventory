import React, { createContext, useContext, useMemo, useState } from "react";

// Create a context to store the user document
const BreadCumbContext = createContext();

// Custom hook to access the user document from the context
export const useBreadCumb = () => useContext(BreadCumbContext);

// Provider component to wrap the application and provide the user document
export const BreadCumbProvider = ({ children }) => {
  const [breadCumb, setBreadCumb] = useState(null);

  // setState is already stable, so consumers that list updateBreadCumb in effect deps don't loop
  const value = useMemo(() => ({ breadCumb, updateBreadCumb: setBreadCumb }), [breadCumb]);

  return (
    <BreadCumbContext.Provider value={value}>
      {children}
    </BreadCumbContext.Provider>
  );
};
