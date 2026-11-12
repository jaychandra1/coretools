/**
 * The Premium pass (server/API.md, "The Premium pass"), checked the way the
 * desktop app checks it in Rust: an Ed25519 signature by the account server
 * over base64url(payload), for this email, issued no later than 5 minutes
 * from now, and not yet expired.
 *
 * In the browser it only buys offline grace: without a valid pass a
 * Premium tool needs the server's answer first.
 */

import type { BillingInterval, PlanType } from "./types";

export interface PassPayload {
  v: 1;
  uid: string;
  email: string;
  plan: PlanType;
  interval: BillingInterval | null;
  /** Unix seconds; null = lifetime. */
  premiumUntil: number | null;
  iat: number;
  exp: number;
}

const CLOCK_SKEW_SECONDS = 5 * 60;

function base64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("not base64url");
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

let keyCache: { raw: string; key: Promise<CryptoKey | null> } | null = null;

/** The server's public key, or null when it's missing or WebCrypto lacks Ed25519. */
export function importPassKey(rawBase64: string): Promise<CryptoKey | null> {
  if (keyCache?.raw === rawBase64) return keyCache.key;
  const key = (async () => {
    if (!rawBase64) return null;
    try {
      const raw = base64ToBytes(rawBase64);
      if (raw.length !== 32) return null;
      return await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    } catch {
      return null;
    }
  })();
  keyCache = { raw: rawBase64, key };
  return key;
}

/** The pass's payload when it's valid for `email` right now; otherwise null. */
export async function verifyPass(
  pass: string,
  email: string,
  key: CryptoKey | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<PassPayload | null> {
  if (!key || typeof pass !== "string" || pass.length > 4096) return null;
  const [body, signature, extra] = pass.split(".");
  if (!body || !signature || extra !== undefined) return null;
  try {
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      base64urlToBytes(signature),
      new TextEncoder().encode(body),
    );
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64urlToBytes(body))) as PassPayload;
    if (
      payload.v !== 1 ||
      typeof payload.email !== "string" ||
      payload.email.toLowerCase() !== email.toLowerCase() ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number" ||
      payload.iat > nowSeconds + CLOCK_SKEW_SECONDS ||
      payload.exp <= nowSeconds
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
