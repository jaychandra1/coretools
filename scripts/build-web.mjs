/**
 * Assembles the public web deploy in `dist/`:
 *   dist/            ← marketing site (from website/) served at "/"
 *   dist/app/        ← the CoreTools tool app (from `vite build --mode web`)
 *
 * Run AFTER `vite build --mode web` (see the `build:web` npm script). Zero
 * dependencies so it runs the same locally and on Vercel (Linux).
 */
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const website = join(root, "website");

if (!existsSync(join(dist, "app"))) {
  console.error(
    "Expected dist/app to exist. Run `vite build --mode web` before this script."
  );
  process.exit(1);
}

mkdirSync(dist, { recursive: true });

// Copy the static marketing assets to the dist root. `dist/app` is left intact.
// Installer binaries are NOT part of the web deploy (they live on GitHub
// Releases); the filter keeps any locally-built ones out of dist so local and
// Vercel builds stay identical.
const isInstaller = (p) => /\.(exe|dmg|AppImage)$/i.test(p) || /SHA256SUMS\.txt$/.test(p);
// `.well-known/` carries security.txt (RFC 9116); cpSync copies the dot
// folder like any other.
const entries = [
  "index.html",
  "privacy.html",
  "security.html",
  ".well-known",
  "styles",
  "scripts",
  "assets",
  "downloads",
];
for (const entry of entries) {
  const from = join(website, entry);
  if (existsSync(from)) {
    cpSync(from, join(dist, entry), { recursive: true, filter: (src) => !isInstaller(src) });
    console.log(`copied website/${entry} -> dist/${entry}`);
  }
}

// Premium sign-in in the web app calls the account server (another origin),
// so /app's Content-Security-Policy in vercel.json must allow it in
// connect-src — or the browser silently blocks every request and Premium
// tools stay locked. Fail the build instead of shipping that.
const accountApi = (process.env.VITE_ACCOUNT_API ?? "").trim();
if (accountApi) {
  let origin;
  try {
    origin = new URL(accountApi).origin;
  } catch {
    console.error(`VITE_ACCOUNT_API is not a URL: ${accountApi}`);
    process.exit(1);
  }
  const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  const appCsp = vercel.headers
    ?.find((rule) => rule.source === "/app/:path*")
    ?.headers?.find((header) => header.key === "Content-Security-Policy")?.value;
  const connectSrc = appCsp
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("connect-src"));
  if (!connectSrc?.split(/\s+/).includes(origin)) {
    console.error(
      `vercel.json: add ${origin} to connect-src in the /app/:path* Content-Security-Policy, ` +
        "or the web app can't reach the account server (DEPLOYMENT.md, Premium accounts).",
    );
    process.exit(1);
  }
  console.log(`Premium sign-in: ${origin} (allowed by the /app CSP)`);
} else {
  console.log("Premium sign-in: no VITE_ACCOUNT_API, so Premium tools stay locked in this web build.");
}

console.log("Web deploy assembled: marketing at '/', app at '/app/'.");
