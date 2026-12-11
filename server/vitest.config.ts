import { defineConfig } from "vitest/config";

// The API runs as a plain function of (Request, deps) against PGlite, a real
// Postgres in WebAssembly, so the SQL itself is under test.
export default defineConfig({
  // Name the tsconfig: otherwise Vite looks for the nearest one that includes
  // each file, and as ./tsconfig.json covers only src/, it climbs to the app's
  // tsconfig.json, which extends @tsconfig/svelte. The server job in CI never
  // installs that, so every test file failed to load there.
  tsconfig: "./tsconfig.test.json",
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
