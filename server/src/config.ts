/**
 * Worker configuration: `wrangler.jsonc` vars plus secrets set with
 * `wrangler secret put`. Parsed once per request (it's cheap) and validated,
 * so a mistake in the settings fails loudly instead of selling the wrong
 * thing or mailing from the wrong address.
 */

import type { BillingInterval, PaymentMethod } from "./types.js";

export interface Env {
  /** Neon connection string (secret). */
  DATABASE_URL: string;
  /** Ed25519 private key for Premium passes: PKCS#8, base64 (secret). */
  PASS_SIGNING_KEY: string;
  /** HMAC key for sign-in codes, 32+ random characters (secret). */
  CODE_PEPPER: string;
  /** "resend" | "brevo" | "console" (console: development only). */
  EMAIL_PROVIDER?: string;
  /** The address sign-in codes come from. */
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  RESEND_API_KEY?: string;
  BREVO_API_KEY?: string;
  /** Comma-separated emails with admin rights. */
  ADMIN_EMAILS?: string;
  /** Comma-separated origins allowed to call the API from a browser (the web app). */
  ALLOWED_ORIGINS?: string;
  /** ISO 4217 code, e.g. "USD". */
  PLAN_CURRENCY?: string;
  /** What's on sale and for how much: "lifetime=29,year=12,month=2". */
  PLAN_PRICES?: string;
  /** JSON array of {label, details, url?}: how buyers pay you. */
  PAYMENT_METHODS?: string;
  /** Shown with the payment details. */
  PAYMENT_NOTE?: string;
  /** Where team / enterprise enquiries go (mailto: or https:). */
  SALES_CONTACT?: string;
  /** "production" (default) or "development". */
  ENVIRONMENT?: string;
  /** Static files: the account page and the admin portal. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

export type EmailProvider = "resend" | "brevo" | "console";

export interface Config {
  development: boolean;
  email: {
    provider: EmailProvider;
    from: string;
    fromName: string;
    apiKey: string;
  };
  admins: Set<string>;
  allowedOrigins: Set<string>;
  currency: string;
  prices: Map<BillingInterval, string>;
  paymentMethods: PaymentMethod[];
  paymentNote: string;
  salesContact: string;
  codePepper: string;
  passSigningKey: string;
}

export class ConfigError extends Error {}

const INTERVALS: readonly BillingInterval[] = ["lifetime", "year", "month"];

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePrices(raw: string | undefined): Map<BillingInterval, string> {
  const prices = new Map<BillingInterval, string>();
  for (const item of list(raw)) {
    const [key, value] = item.split("=").map((part) => part.trim());
    if (!INTERVALS.includes(key as BillingInterval)) {
      throw new ConfigError(`PLAN_PRICES: unknown plan "${key}" (use lifetime, year, month)`);
    }
    if (!value || !/^\d{1,6}(\.\d{1,2})?$/.test(value)) {
      throw new ConfigError(`PLAN_PRICES: "${key}" needs a price like 29 or 29.99`);
    }
    prices.set(key as BillingInterval, Number(value).toFixed(2));
  }
  return prices;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function parsePaymentMethods(raw: string | undefined): PaymentMethod[] {
  if (!raw?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError("PAYMENT_METHODS must be a JSON array");
  }
  if (!Array.isArray(parsed) || parsed.length > 10) {
    throw new ConfigError("PAYMENT_METHODS must be a JSON array of at most 10 methods");
  }
  return parsed.map((item, index) => {
    const method = item as Record<string, unknown>;
    const label = typeof method.label === "string" ? method.label.trim() : "";
    const details = typeof method.details === "string" ? method.details.trim() : "";
    if (!label || label.length > 40 || !details || details.length > 300) {
      throw new ConfigError(`PAYMENT_METHODS[${index}] needs a label (≤40) and details (≤300)`);
    }
    const out: PaymentMethod = { label, details };
    if (method.url !== undefined) {
      if (typeof method.url !== "string" || !isHttpsUrl(method.url) || method.url.length > 500) {
        throw new ConfigError(`PAYMENT_METHODS[${index}].url must be an https URL`);
      }
      out.url = method.url;
    }
    return out;
  });
}

function parseContact(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (/^mailto:[^\s@]+@[^\s@]+$/.test(value) || isHttpsUrl(value)) return value;
  throw new ConfigError("SALES_CONTACT must be a mailto: or https: link");
}

function parseOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (url.origin !== value.replace(/\/$/, "")) throw new Error();
    return url.origin;
  } catch {
    throw new ConfigError(`ALLOWED_ORIGINS: "${value}" is not an origin like https://example.com`);
  }
}

export function loadConfig(env: Env): Config {
  const development = env.ENVIRONMENT === "development";
  const provider = (env.EMAIL_PROVIDER ?? (development ? "console" : "")).trim() as EmailProvider;
  if (!["resend", "brevo", "console"].includes(provider)) {
    throw new ConfigError("EMAIL_PROVIDER must be resend, brevo or console");
  }
  if (provider === "console" && !development) {
    throw new ConfigError("EMAIL_PROVIDER=console only works with ENVIRONMENT=development");
  }
  const apiKey = provider === "resend" ? env.RESEND_API_KEY : provider === "brevo" ? env.BREVO_API_KEY : "";
  if (provider !== "console" && !apiKey) {
    throw new ConfigError(`${provider === "resend" ? "RESEND_API_KEY" : "BREVO_API_KEY"} is not set`);
  }
  const from = (env.EMAIL_FROM ?? "").trim();
  if (provider !== "console" && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) {
    throw new ConfigError("EMAIL_FROM must be a plain address like no-reply@example.com");
  }
  if (!env.CODE_PEPPER || env.CODE_PEPPER.length < 32) {
    throw new ConfigError("CODE_PEPPER must be set to 32+ random characters");
  }
  if (!env.PASS_SIGNING_KEY) throw new ConfigError("PASS_SIGNING_KEY is not set");
  const currency = (env.PLAN_CURRENCY ?? "USD").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new ConfigError("PLAN_CURRENCY must be a 3-letter code");

  return {
    development,
    email: {
      provider,
      from,
      fromName: (env.EMAIL_FROM_NAME ?? "CoreTools").trim().slice(0, 60) || "CoreTools",
      apiKey: apiKey ?? "",
    },
    admins: new Set(list(env.ADMIN_EMAILS).map((email) => email.toLowerCase())),
    allowedOrigins: new Set(list(env.ALLOWED_ORIGINS).map(parseOrigin)),
    currency,
    prices: parsePrices(env.PLAN_PRICES),
    paymentMethods: parsePaymentMethods(env.PAYMENT_METHODS),
    paymentNote: (env.PAYMENT_NOTE ?? "").trim().slice(0, 500),
    salesContact: parseContact(env.SALES_CONTACT),
    codePepper: env.CODE_PEPPER,
    passSigningKey: env.PASS_SIGNING_KEY,
  };
}
