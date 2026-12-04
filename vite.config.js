import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }
  },
  server: {
    proxy: {
      "/api": {
        target: process.env.LYRICS_API_ORIGIN || "https://lyrics.adi.rest",
        changeOrigin: true,
        secure: true
      }
    }
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    emptyOutDir: true
  }
});