import { Box } from "@chakra-ui/react";
import React from "react";

export default function FormLayout({ children }) {
	return (
		<Box h="100%" w="100%" display="flex" flexDirection="column" data-form-root>
			<Box
				flex="1"
				overflowY="auto"
				overflowX="hidden"
				px={3}
				pt={0}
				pb={4}
				pr={2}
				sx={{
					scrollbarWidth: "none",
					msOverflowStyle: "none",
					"&::-webkit-scrollbar": {
						display: "none",
						width: "0",
						height: "0",
					},
					overflowAnchor: "none",
				}}
			>
				{children}
			</Box>
		</Box>
	);
}
