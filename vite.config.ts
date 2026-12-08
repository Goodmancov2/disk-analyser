import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: { port: 5175, strictPort: true, host: "127.0.0.1" },
  envPrefix: ["VITE_", "TAURI_"],
  build: { target: "safari16", outDir: "dist", chunkSizeWarningLimit: 2500 },
});
