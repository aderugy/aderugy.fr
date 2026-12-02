import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Deno Edge Functions: different runtime, different globals. Linting them
    // with the Next config reports the app's rules against code it cannot see.
    "supabase/functions/**",
    // aderugy-desktop's window (Vite app with its own deps and tsconfig).
    "tools/aderugy-desktop/internal/desktop/frontend/**",
  ]),
]);

export default eslintConfig;
