// The account page: sign in, see Premium, start a payment, payment history.

import { ApiError, api, describe, formatDate, fill,
  h, money, notice, signInForm, signOut } from "./common.js";

const app = document.getElementById("app");
const who = document.getElementById("who");

const STATUS_BADGE = {
  active: ["ok", "Premium"],
  expired: ["warn", "Premium expired"],
  revoked: ["danger", "Premium revoked"],
  none: ["", "Free"],
};

const PAYMENT_BADGE = {
  pending: ["warn", "Waiting for payment"],
  paid: ["ok", "Paid"],
  rejected: ["danger", "Not received"],
  canceled: ["", "Canceled"],
  refunded: ["", "Refunded"],
};

function badge([kind, text]) {
  return h("span", { class: `badge ${kind}` }, text);
}

function instructions(request) {
  return h(
    "section",
    { class: "card", id: "pay" },
    h("h2", {}, "How to pay"),
    h("p", {}, `Pay ${money(request.amount, request.currency)} using one of these, and put this reference in the payment's note:`),
    h("p", { class: "reference" }, request.reference),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          type: "button",
          onclick: async (event) => {
            await navigator.clipboard.writeText(request.reference);
            event.target.textContent = "Copied";
          },
        },
        "Copy reference",
      ),
    ),
    request.paymentMethods.length
      ? h(
          "dl",
          { class: "facts spaced" },
          request.paymentMethods.flatMap((method) => [
            h("dt", {}, method.label),
            h(
              "dd",
              {},
              method.details,
              method.url ? [" · ", h("a", { href: method.url, target: "_blank", rel: "noopener noreferrer" }, "Open")] : null,
            ),
          ]),
        )
      : notice("info", "Payment details aren't set up yet. Please contact the developer."),
    request.note ? h("p", { class: "muted small" }, request.note) : null,
    h(
      "p",
      { class: "small" },
      "Once the payment is confirmed, Premium turns on for this email automatically — in the app too. There's nothing to enter.",
    ),
  );
}

function statusCard(status) {
  const facts = [h("dt", {}, "Email"), h("dd", {}, status.email), h("dt", {}, "Plan"), h("dd", {}, status.premium ? "Premium" : "Free")];
  if (status.premium) {
    facts.push(
      h("dt", {}, "Billing"),
      h("dd", {}, status.interval === "lifetime" ? "Lifetime — paid once" : status.interval === "year" ? "Yearly" : "Monthly"),
    );
    if (status.expiresAt) facts.push(h("dt", {}, "Renews / ends"), h("dd", {}, formatDate(status.expiresAt)));
  }
  if (status.purchaseDate) facts.push(h("dt", {}, "Last purchase"), h("dd", {}, formatDate(status.purchaseDate)));
  return h(
    "section",
    { class: "card" },
    h("div", { class: "row between" }, h("h2", {}, "Your account"), badge(STATUS_BADGE[status.status] ?? STATUS_BADGE.none)),
    h("dl", { class: "facts" }, facts),
    status.premium
      ? h("p", { class: "small muted" }, "Authenticator, Credential-Manager and Codec are unlocked in CoreTools when you sign in with this email.")
      : null,
  );
}

function plansCard(catalog, status, onRequested) {
  if (!catalog.plans.length) {
    return h("section", { class: "card" }, h("h2", {}, "Get Premium"), notice("info", "Premium isn't on sale right now."));
  }
  const error = h("div");
  const renewing = status.premium && status.interval !== "lifetime";
  return h(
    "section",
    { class: "card" },
    h("h2", {}, renewing ? "Renew Premium" : "Get Premium"),
    h("p", { class: "muted" }, "Unlocks Authenticator, Credential-Manager and Codec in the desktop and web app."),
    error,
    h(
      "div",
      { class: "grid" },
      catalog.plans.map((plan) =>
        h(
          "div",
          { class: "plan" },
          h("strong", {}, plan.name),
          h("span", { class: "price" }, plan.priceLabel),
          h(
            "button",
            {
              class: "primary",
              type: "button",
              onclick: async (event) => {
                event.target.disabled = true;
                try {
                  onRequested(await api("/api/billing/payment-requests", { method: "POST", body: { plan: plan.id } }));
                } catch (e) {
                  fill(error, notice("error", describe(e)));
                  event.target.disabled = false;
                }
              },
            },
            "Choose",
          ),
        ),
      ),
    ),
    catalog.contact
      ? h("p", { class: "small muted" }, "Team or enterprise? ", h("a", { href: catalog.contact }, "Get in touch"), ".")
      : null,
  );
}

function historyCard(payments) {
  if (!payments.length) return null;
  return h(
    "section",
    { class: "card" },
    h("h2", {}, "Payments"),
    h(
      "div",
      { class: "table-wrap" },
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, ["Reference", "Plan", "Amount", "Date", "Status"].map((t) => h("th", {}, t)))),
        h(
          "tbody",
          {},
          payments.map((p) =>
            h(
              "tr",
              {},
              h("td", { class: "reference compact" }, p.reference),
              h("td", {}, p.plan),
              h("td", {}, money(p.amount, p.currency)),
              h("td", {}, formatDate(p.createdAt)),
              h("td", {}, badge(PAYMENT_BADGE[p.status] ?? ["", p.status])),
            ),
          ),
        ),
      ),
    ),
  );
}

async function showSignedIn(me) {
  fill(who, 
    me.email,
    me.admin ? h("a", { href: "/admin/" }, "Admin") : null,
    h("button", { class: "link", type: "button", onclick: signOut }, "Sign out"),
  );
  const [status, catalog, history] = await Promise.all([
    api("/api/user/premium-status"),
    api("/api/plans"),
    api("/api/billing/payments"),
  ]);
  const pending = history.payments.find((p) => p.status === "pending");
  const render = (request) => {
    fill(app, 
      statusCard(status),
      request ? instructions(request) : null,
      status.premium && status.interval === "lifetime"
        ? null
        : plansCard(catalog, status, async (next) => {
            try {
              history.payments = (await api("/api/billing/payments")).payments;
            } catch {
              // The list catches up on the next visit.
            }
            render(next);
            document.getElementById("pay")?.scrollIntoView({ behavior: "smooth" });
          }),
      historyCard(history.payments),
    );
  };
  render(pending);
}

async function start() {
  try {
    const me = await api("/api/user/me");
    await showSignedIn(me);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      fill(who);
      fill(app, 
        signInForm(start, "Use the email you pay with. We'll email you a one-time code — no password, no license key."),
      );
    } else {
      fill(app, notice("error", describe(e)), h("button", { type: "button", onclick: start }, "Try again"));
    }
  }
}

start();
