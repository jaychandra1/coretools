/**
 * Makes the Ed25519 key pair that signs Premium passes.
 *
 * - The PRIVATE key goes to pass-signing-key.secret.txt (git-ignored). Load
 *   it into the Worker, then delete the file:
 *     npx wrangler secret put PASS_SIGNING_KEY < pass-signing-key.secret.txt
 * - The PUBLIC key is printed. It is not secret: build it into the apps as
 *   CORETOOLS_PREMIUM_PUBKEY (desktop) and VITE_PREMIUM_PUBKEY (web).
 *
 * Replacing the pair invalidates every pass already issued: apps that are
 * online get a new one at their next check; offline ones fall back to free
 * until they reconnect.
 */
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const target = fileURLToPath(new URL("../pass-signing-key.secret.txt", import.meta.url));
if (existsSync(target) && !process.argv.includes("--force")) {
  console.error(`${target} already exists. Use it, delete it, or pass --force to replace it.`);
  process.exit(1);
}

const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
]);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
const raw = Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64");

writeFileSync(target, pkcs8, { mode: 0o600 });
console.log(`Private key written to ${target}`);
console.log("  npx wrangler secret put PASS_SIGNING_KEY < pass-signing-key.secret.txt");
console.log("  …then delete the file (keep a copy in your password manager).\n");
console.log("Public key (CORETOOLS_PREMIUM_PUBKEY and VITE_PREMIUM_PUBKEY):");
console.log(raw);
