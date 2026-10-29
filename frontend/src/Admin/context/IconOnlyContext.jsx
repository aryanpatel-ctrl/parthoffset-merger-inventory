import React, { createContext, useContext, useMemo, useState } from "react";

const IconOnlyContext = createContext();

export const useIconOnly = () => useContext(IconOnlyContext);

export default function IconOnlyProvider({ children }) {
	const [iconOnly, setIconOnly] = useState(false);

	const value = useMemo(() => ({ iconOnly, updateIconOnly: setIconOnly }), [iconOnly]);

	return (
		<IconOnlyContext.Provider value={value}>
			{children}
		</IconOnlyContext.Provider>
	);
}
