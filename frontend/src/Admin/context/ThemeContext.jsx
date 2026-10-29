import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { lightTheme } from "../../styles/style";

const ThemeContext = createContext();

export const useTheme = () => useContext(ThemeContext);

export default function ThemeProvider({ children }) {
	const [theme, setTheme] = useState("light");

	// getStyles only reads the static light theme, so it never needs to change identity
	const getStyles = useCallback((attributeNames) => {
		let temp = [];
		if (!Array.isArray(attributeNames)) {
			temp.push(attributeNames);
		} else temp = attributeNames;

		// Note: darkTheme not implemented yet, fallback to lightTheme
		const themeData = lightTheme;

		return temp.reduce((current, key) => {
			if (current && key in current) {
				return current[key];
			}
			throw new Error(`Invalid path: ${key} does not exist in the theme`);
		}, themeData);
	}, []);

	const value = useMemo(() => ({ theme, updateTheme: setTheme, getStyles }), [theme, getStyles]);

	return (
		<ThemeContext.Provider value={value}>
			{children}
		</ThemeContext.Provider>
	);
}
