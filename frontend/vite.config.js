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
      'erp.parthoffset.shridaay.com',
      // A supplier opening its quote link through this machine's ngrok address (as the current app's PUBLIC_APP_URL)
      '.ngrok-free.dev',
    ],
    // Only the supplier's public pages reach the API through these screens' own address (a link opened through
    // ngrok on a phone can't reach localhost); every admin call still goes to VITE_SERVER_URL as before
    proxy: {
      '/api/public': { target: (() => { try { return new URL(process.env.VITE_SERVER_URL).origin; } catch { return 'http://localhost:4004'; } })(), changeOrigin: true },
    },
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
