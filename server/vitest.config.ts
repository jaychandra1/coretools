import { defineConfig } from "vitest/config";

// The API runs as a plain function of (Request, deps) against PGlite, a real
// Postgres in WebAssembly, so the SQL itself is under test.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
