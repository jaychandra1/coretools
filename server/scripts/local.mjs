/**
 * Builds dev/local.ts (the API on PGlite + the portal pages) with esbuild and
 * runs it. PGlite stays external: it loads its WebAssembly from its package.
 */
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const outfile = join(root, ".local-db", "local.mjs");

await build({
  entryPoints: [join(root, "dev", "local.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile,
  external: ["@electric-sql/pglite"],
  logLevel: "warning",
  // Bundled modules that use require() get one that resolves from server/.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});

const child = spawn(process.execPath, [outfile, root], { stdio: "inherit", cwd: root });
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
