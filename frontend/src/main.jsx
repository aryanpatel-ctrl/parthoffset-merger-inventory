import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { ChakraProvider } from "@chakra-ui/react";
import theme from "./styles/theme.jsx";
import MasterContextProvider from "./Admin/context/MasterContextProvider";
import QueryProvider from "./api/query/QueryProvider.jsx";

// Global event listener to scroll focused dropdown options into view smoothly
if (typeof document !== "undefined") {
	document.addEventListener(
		"focus",
		(event) => {
			const target = event.target;
			if (target && target.closest("[role='menu'], .chakra-menu__menu-list")) {
				target.scrollIntoView({ block: "nearest", behavior: "auto" });
			}
		},
		true // Use capture phase because focus event does not bubble
	);

	document.addEventListener(
		"keydown",
		(event) => {
			const target = event.target;
			
			// 1. ArrowDown from any Search Input inside a dropdown to the first option
			if (
				target &&
				target.tagName === "INPUT" &&
				target.closest("[role='menu'], .chakra-menu__menu-list")
			) {
				if (event.key === "ArrowDown") {
					event.preventDefault();
					event.stopPropagation();
					const menu = target.closest("[role='menu'], .chakra-menu__menu-list");
					const items = menu ? menu.querySelectorAll("[role='menuitem'], .chakra-menu__menuitem") : [];
					if (items.length > 0) {
						items[0].focus();
					}
				}
			}

			// 2. ArrowUp from the first option inside a searchable dropdown back to the Search Input
			if (
				target &&
				(target.getAttribute("role") === "menuitem" || target.classList.contains("chakra-menu__menuitem"))
			) {
				if (event.key === "ArrowUp") {
					const menu = target.closest("[role='menu'], .chakra-menu__menu-list");
					if (menu) {
						const items = menu.querySelectorAll("[role='menuitem'], .chakra-menu__menuitem");
						if (items.length > 0 && target === items[0]) {
							const searchInput = menu.querySelector("input");
							if (searchInput) {
								event.preventDefault();
								event.stopPropagation();
								searchInput.focus();
							}
						}
					}
				}
			}
		},
		true // Use capture phase to intercept keystrokes early
	);
}

// A data router at the root (the app's own <Routes> stay as they are, as descendant routes) so that a document
// page can block in-app navigation while it has unsaved changes (useBlocker, UI standard §3.11)
const router = createBrowserRouter([
	{
		path: "*",
		element: (
			<ChakraProvider theme={theme}>
				{/* Data cache (TanStack Query): inside Chakra so query errors can use the app toast */}
				<QueryProvider>
					{/* One set of app contexts (user, notifications, master data, ...) for every route */}
					<MasterContextProvider>
						<App />
					</MasterContextProvider>
				</QueryProvider>
			</ChakraProvider>
		),
	},
]);

createRoot(document.getElementById("root")).render(
	// <StrictMode>
	<RouterProvider router={router} />
	// </StrictMode>
);
