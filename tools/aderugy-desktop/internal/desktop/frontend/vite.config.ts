import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
/** The site's src/: the HUD and the calculator are its components, as is. */
const site = path.resolve(here, "../../../../../src");

export default defineConfig({
  // dist/ is embedded in the exe (//go:embed all:frontend/dist): build it
  // before any Windows go build or vet.
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@\//, replacement: site + "/" },
      // The site's files import these from outside this folder: always ours.
      { find: /^react$/, replacement: path.resolve(here, "node_modules/react") },
      { find: /^react\/(.*)$/, replacement: path.resolve(here, "node_modules/react") + "/$1" },
      { find: /^react-dom$/, replacement: path.resolve(here, "node_modules/react-dom") },
      { find: /^react-dom\/(.*)$/, replacement: path.resolve(here, "node_modules/react-dom") + "/$1" },
      { find: /^tailwindcss$/, replacement: path.resolve(here, "node_modules/tailwindcss/index.css") },
    ],
  },
  define: {
    // In the window, the bridge answers on the page's own origin (Wails's
    // asset server hands it every request that isn't a file of dist/).
    "process.env.NEXT_PUBLIC_DESKTOP_APP_URL": "window.location.origin",
  },
  server: {
    fs: { allow: [here, site] },
    // `npm run dev`: the API comes from `go run ./cmd/devwindow` (Go side).
    proxy: Object.fromEntries(["/api", "/pt4", "/app"].map((p) => [p, "http://127.0.0.1:5180"])),
  },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
