/**
 * Small WebCrypto helpers (the same API on Workers and Node 24): random
 * tokens and codes, hashes, constant-time comparison and Ed25519 signing.
 */

const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** A session token: "ct_" + 256 random bits. */
export function newSessionToken(): string {
  return `ct_${base64url(randomBytes(32))}`;
}

/** A uniformly random 6-digit code (rejection sampling, no modulo bias). */
export function newLoginCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  for (;;) {
    const [value] = crypto.getRandomValues(new Uint32Array(1));
    if (value! < limit) return String(value! % 1_000_000).padStart(6, "0");
  }
}

/** Crockford base32 without I, L, O, U: easy to read out and type. */
const REFERENCE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A payment reference: CT-XXXX-XXXX (40 random bits). */
export function newPaymentReference(): string {
  const bytes = randomBytes(8);
  const chars = [...bytes].map((byte) => REFERENCE_ALPHABET[byte & 31]);
  return `CT-${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export async function sha256Hex(value: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

export async function hmacSha256Hex(key: string, value: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(value)));
}

/** Compares two strings without an early exit on the first difference. */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

const signingKeys = new Map<string, Promise<CryptoKey>>();

function signingKey(pkcs8Base64: string): Promise<CryptoKey> {
  let key = signingKeys.get(pkcs8Base64);
  if (!key) {
    key = crypto.subtle.importKey("pkcs8", base64ToBytes(pkcs8Base64), { name: "Ed25519" }, false, [
      "sign",
    ]);
    signingKeys.set(pkcs8Base64, key);
    key.catch(() => signingKeys.delete(pkcs8Base64));
  }
  return key;
}

/**
 * base64url(payload JSON) + "." + base64url(Ed25519 signature over the
 * ASCII of the first part). See server/API.md, "The Premium pass".
 */
export async function signPass(pkcs8Base64: string, payload: object): Promise<string> {
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    await signingKey(pkcs8Base64),
    encoder.encode(body),
  );
  return `${body}.${base64url(new Uint8Array(signature))}`;
}
