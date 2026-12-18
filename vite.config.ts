import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@agent-runtime": fileURLToPath(
        new URL("./packages/agent-runtime", import.meta.url),
      ),
      "@desktop": fileURLToPath(
        new URL("./apps/desktop/web", import.meta.url),
      ),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**", "**/apps/desktop/native/**", "**/crates/**", "**/apps/mcp-server/**"],
    },
  },
});
