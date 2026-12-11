import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import pkg from "../package.json";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Shown in the UI. Bump "version" in the root package.json to change it.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: {
    host: "127.0.0.1",
    port: 5173,
    // Proxy keeps the browser same-origin, so the API needs no CORS.
    proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false } },
  },
});
