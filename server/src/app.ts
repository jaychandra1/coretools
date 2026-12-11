/**
 * Request routing. `handleApi` is the whole API as a plain function of
 * (Request, Deps), so tests drive it with real Requests and a real Postgres
 * (PGlite) without a Worker runtime.
 */

import * as admin from "./admin.js";
import { me, requestCode, signOut, verifyCode } from "./auth.js";
import { createPaymentRequest, listPayments } from "./billing.js";
import { makeCtx, type Ctx, type Deps } from "./context.js";
import { premiumPass, premiumStatus } from "./entitlements.js";
import { HttpError, corsHeaders, errorResponse, json, withHeaders } from "./http.js";
import { plans } from "./plans.js";

type Handler = (ctx: Ctx) => Promise<Response>;

const ROUTES: Record<string, Partial<Record<"GET" | "POST", Handler>>> = {
  "/api/auth/request-code": { POST: requestCode },
  "/api/auth/verify-code": { POST: verifyCode },
  "/api/auth/sign-out": { POST: signOut },
  "/api/user/me": { GET: me },
  "/api/user/premium-status": { GET: premiumStatus },
  "/api/premium/pass": { GET: premiumPass },
  "/api/plans": { GET: plans },
  "/api/billing/payment-requests": { POST: createPaymentRequest },
  "/api/billing/payments": { GET: listPayments },
  "/api/admin/stats": { GET: admin.stats },
  "/api/admin/users": { GET: admin.listUsers },
  "/api/admin/users/detail": { GET: admin.userDetail },
  "/api/admin/users/grant": { POST: admin.grant },
  "/api/admin/users/revoke": { POST: admin.revoke },
  "/api/admin/payments": { GET: admin.listAllPayments },
  "/api/admin/payments/confirm": { POST: admin.confirmPayment },
  "/api/admin/payments/reject": { POST: admin.rejectPayment },
  "/api/admin/payments/refund": { POST: admin.refundPayment },
};

/**
 * Endpoints the web app (another origin) may call. The admin API isn't
 * among them: it only answers the portal on this origin.
 */
function corsAllowed(path: string): boolean {
  return !path.startsWith("/api/admin/");
}

export async function handleApi(request: Request, deps: Deps): Promise<Response> {
  const ctx = makeCtx(request, deps);
  const path = ctx.url.pathname.replace(/\/+$/, "");
  const cors = corsAllowed(path) ? corsHeaders(request, deps.config.allowedOrigins) : {};

  if (request.method === "OPTIONS") {
    return withHeaders(new Response(null, { status: 204 }), cors);
  }
  const route = ROUTES[path];
  let response: Response;
  try {
    if (!route) throw new HttpError(404, "not_found");
    const handler = route[request.method as "GET" | "POST"];
    if (!handler) {
      response = withHeaders(errorResponse(new HttpError(405, "method_not_allowed")), {
        Allow: Object.keys(route).join(", "),
      });
    } else {
      response = await handler(ctx);
    }
  } catch (error) {
    if (error instanceof HttpError) {
      response = errorResponse(error);
    } else {
      // Log the kind of failure, never request data.
      console.error(`unhandled error on ${path}:`, error instanceof Error ? error.name : "unknown");
      response = json(500, { error: "server_error" });
    }
  }
  return withHeaders(response, cors);
}
