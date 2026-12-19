import { mergeConfig } from "vite";
import base from "./vite.config.ts";

/**
 * The window's real pages on a fake bridge (mock/bridge.ts), for a browser on
 * any OS: `npm run mock` serves it, `npm run shots` screenshots it. Never
 * embedded in the exe (that is dist/, from vite.config.ts).
 */
export default mergeConfig(base, {
  base: "./",
  build: { outDir: "dist-mock", emptyOutDir: true, rollupOptions: { input: "mock.html" } },
});
