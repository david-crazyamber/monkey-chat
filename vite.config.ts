import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  resolve: {
    alias: {
      // Mistral SDK (bundled by pi-ai) imports OpenTelemetry optionally; stub it for the browser build.
      "@opentelemetry/api": fileURLToPath(new URL("./src/shims/opentelemetry.ts", import.meta.url)),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "es2022",
  },
});
