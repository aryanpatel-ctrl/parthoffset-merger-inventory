import React from "react";
import { Route, Routes } from "react-router-dom";
import { Box } from "@chakra-ui/react";
import { default as AdminApp } from "./Admin/App.jsx";

export default function AppRoutes() {
	return (
		<Box w={"100vw"} h={"100vh"} overflow={"hidden"}>
			<Routes>
				<Route
					path="*"
					element={<AdminApp />}
				/>
			</Routes>
		</Box>
	);
}
