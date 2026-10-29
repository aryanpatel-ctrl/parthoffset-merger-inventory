import React, { createContext, useContext, useMemo, useState } from "react";

const CompanyContext = createContext();
export const useCompany = () => useContext(CompanyContext);
export const CompanyProvider = ({ children }) => {
    const [companyLogo, setCompanyLogo] = useState(null);

    const value = useMemo(() => ({ companyLogo, setCompanyLogo }), [companyLogo]);

    return (
        <CompanyContext.Provider value={value}>
            {children}
        </CompanyContext.Provider>
    );
};
