import { Center } from "@chakra-ui/react";
import React from "react";
import { useTheme } from "../context/ThemeContext";

export default function SectionLayout({ children }) {
	const { getStyles } = useTheme();
	return (
		<Center
			w={"100%"}
			// h={"100%"}
			// bgColor={getStyles(["bg3"])}
			p={0}
		// border={"1px solid #D1D1D1"}
		>
			{children}
		</Center>
	);
}
