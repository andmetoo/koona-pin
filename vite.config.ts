import fs from "node:fs";
import path from "node:path";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const fsAllow = [searchForWorkspaceRoot(process.cwd())];
try {
  fsAllow.push(fs.realpathSync(path.resolve("node_modules")));
} catch {
  // node_modules not installed yet
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    fs: { allow: fsAllow },
    watch: {
      ignored: [
        "**/src-tauri/**",
        "**/.test-data/**",
        "**/.cache/**",
        "**/test-results/**",
      ],
    },
  },
});
