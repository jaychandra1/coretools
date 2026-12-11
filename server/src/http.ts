/**
 * HTTP plumbing: JSON in and out, stable error tokens, CORS for the web app,
 * and the headers every API response carries.
 */

/** A failure the client can act on: a status and a stable token. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly token: string,
    readonly retryAfter?: number,
  ) {
    super(token);
  }
}

/** Largest JSON body any endpoint accepts. */
export const MAX_BODY_BYTES = 16 * 1024;

const API_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
};

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const response = new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...API_HEADERS },
  });
  // Given headers replace the defaults (e.g. a cacheable Cache-Control).
  for (const [name, value] of Object.entries(headers as Record<string, string>)) {
    response.headers.set(name, value);
  }
  return response;
}

export function errorResponse(error: HttpError): Response {
  const body: Record<string, unknown> = { error: error.token };
  const headers: Record<string, string> = {};
  if (error.retryAfter !== undefined) {
    body.retryAfter = error.retryAfter;
    headers["Retry-After"] = String(error.retryAfter);
  }
  return json(error.status, body, headers);
}

/**
 * The JSON body, refusing anything that isn't JSON or is larger than
 * MAX_BODY_BYTES. Requiring application/json also keeps plain HTML forms on
 * other sites from posting here.
 */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json\b/i.test(type)) throw new HttpError(415, "unsupported_media_type");
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, "payload_too_large");
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError(413, "payload_too_large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, "invalid_json");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "invalid_json");
  }
  return parsed as Record<string, unknown>;
}

/** A string field, trimmed, or "" when missing; refuses other types and overlong values. */
export function field(body: Record<string, unknown>, name: string, max = 500): string {
  const value = body[name];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) throw new HttpError(400, `invalid_${name}`);
  return value.trim();
}

/**
 * CORS for the web app at /app, which calls the API from another origin
 * with a bearer token. Only listed origins, and never with credentials: a
 * browser never sends the portal's cookie cross-site to this API.
 */
export function corsHeaders(request: Request, allowed: Set<string>): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin || !allowed.has(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

export function withHeaders(response: Response, headers: Record<string, string>): Response {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

/** The caller's IP as Cloudflare reports it (for rate limits only). */
export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
