/**
 * The account page and admin portal: static files (public/), served with
 * headers that let them load only their own scripts and styles and talk only
 * to this origin.
 */

export interface Assets {
  fetch(request: Request): Promise<Response>;
}

export const PAGE_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export async function servePage(request: Request, assets: Assets | undefined): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/" || url.pathname === "") {
    return Response.redirect(new URL("/account/", url).toString(), 302);
  }
  if (!assets) return new Response("Not found", { status: 404 });
  const asset = await assets.fetch(request);
  const response = new Response(asset.body, asset);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) response.headers.set(name, value);
  // The admin portal shows live data: never from a cache.
  if (url.pathname.startsWith("/admin")) response.headers.set("Cache-Control", "no-store");
  return response;
}
