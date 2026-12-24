import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3000",
      "/pack": "http://127.0.0.1:3000",
      "/game2-assets": "http://127.0.0.1:3000",
      "/extracted": "http://127.0.0.1:3000",
      "/illustrations": "http://127.0.0.1:3000",
    },
  },
});
