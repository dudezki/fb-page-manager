import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    // Keep the browser's Host header so the API's same-origin check matches, like on Vercel.
    proxy: { "/api": { target: "http://127.0.0.1:4310", changeOrigin: false, ws: true } },
  },
});
