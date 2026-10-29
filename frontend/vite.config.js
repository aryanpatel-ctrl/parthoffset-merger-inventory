import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@modules": path.resolve(__dirname, "./src/modules"),
      "@shared": path.resolve(__dirname, "./src/shared"),
      "@api": path.resolve(__dirname, "./src/api"),
      "@hooks": path.resolve(__dirname, "./src/hooks"),
      "@utils": path.resolve(__dirname, "./src/utils"),
      "@config": path.resolve(__dirname, "./src/config"),
      "@components": path.resolve(__dirname, "./src/components"),
      "@admin": path.resolve(__dirname, "./src/Admin"),
    },
  },
  server: {
    host: true,
    port: 3004,
    allowedHosts: [
      'erpuat.parthoffset.shridaay.com',
      'erp.parthoffset.shridaay.com'
    ],
    // hmr: {
    //   protocol: 'wss',
    //   host: 'erpuat.parthoffset.shridaay.com',
    //   clientPort: 443,
    // },
  },
  // Production builds drop debug logging (console.error / console.warn are kept) and debugger statements
  esbuild:
    mode === "production"
      ? { pure: ["console.log", "console.debug"], drop: ["debugger"] }
      : undefined,
  // No hand-made vendor chunks: splitting React apart from the libraries built on it (Chakra, emotion, React
  // Query) let a chunk run before React was defined ("reading 'useLayoutEffect' of undefined" on the built site).
  // Rollup's own chunking keeps every module after what it imports.
}));
