import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiPort = Number(process.env.LOGBOOK_PORT ?? 7420);

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } } },
  // licenses.md: the licenses of the packages in the bundle, which have to travel with it
  build: { outDir: "dist", chunkSizeWarningLimit: 4000, license: { fileName: "licenses.md" } },
});
