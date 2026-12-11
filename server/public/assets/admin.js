// The admin portal: confirm manual payments, find users, grant and revoke
// Premium, payment history and the audit trail. Every call is checked again
// by the server (admin session + ADMIN_EMAILS); this page only draws.

import {
  ApiError,
  api,
  describe,
  formatDate,
  formatDateTime,
  fill,
  h,
  money,
  notice,
  signInForm,
  signOut,
} from "./common.js";

const app = document.getElementById("app");
const who = document.getElementById("who");

const STATUS_BADGE = {
  active: "ok",
  expired: "warn",
  revoked: "danger",
  none: "",
  pending: "warn",
  paid: "ok",
  rejected: "danger",
  canceled: "",
  refunded: "",
};

const badge = (status) => h("span", { class: `badge ${STATUS_BADGE[status] ?? ""}` }, status);

function table(headers, rows) {
  return h(
    "div",
    { class: "table-wrap" },
    h("table", {}, h("thead", {}, h("tr", {}, headers.map((t) => h("th", {}, t)))), h("tbody", {}, rows)),
  );
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---- stats ------------------------------------------------------------------

const statsBox = h("div", { class: "grid" });

async function loadStats() {
  try {
    const stats = await api("/api/admin/stats");
    fill(statsBox, 
      ...[
        ["Users", stats.users],
        ["Active Premium", stats.premium],
        ["Pending payments", stats.pending],
      ].map(([label, value]) => h("div", { class: "card" }, h("div", { class: "muted small" }, label), h("div", { class: "stat" }, value))),
    );
  } catch {
    fill(statsBox);
  }
}

// ---- pending payments ----------------------------------------------------------

const pendingBox = h("section");

function confirmForm(payment, onDone) {
  const amount = h("input", { value: payment.amount, inputmode: "decimal", id: `amt-${payment.reference}` });
  const providerRef = h("input", { placeholder: "Bank / UPI / PayPal transaction id", id: `ref-${payment.reference}` });
  const note = h("input", { placeholder: "Note (optional)", id: `note-${payment.reference}` });
  const status = h("div");
  const button = h("button", { class: "primary", type: "submit" }, "Confirm payment & turn Premium on");
  return h(
    "form",
    {
      class: "stack spaced",
      onsubmit: async (event) => {
        event.preventDefault();
        button.disabled = true;
        try {
          await api("/api/admin/payments/confirm", {
            method: "POST",
            body: {
              reference: payment.reference,
              receivedAmount: amount.value.trim(),
              providerReference: providerRef.value.trim(),
              note: note.value.trim(),
            },
          });
          onDone();
        } catch (e) {
          fill(status, notice("error", describe(e)));
          button.disabled = false;
        }
      },
    },
    h("div", { class: "grid" },
      h("div", {}, h("label", { for: amount.id }, `Amount received (${payment.currency})`), amount),
      h("div", {}, h("label", { for: providerRef.id }, "Their transaction id"), providerRef),
      h("div", {}, h("label", { for: note.id }, "Note"), note),
    ),
    status,
    h("div", { class: "row" }, button),
  );
}

async function loadPending() {
  fill(pendingBox, h("p", { class: "muted" }, "Loading…"));
  try {
    const { payments } = await api("/api/admin/payments?status=pending&limit=100");
    if (!payments.length) {
      fill(pendingBox, h("div", { class: "card" }, h("p", { class: "muted" }, "No payments waiting. 🎉")));
      return;
    }
    fill(pendingBox, 
      h("p", { class: "muted small" }, "Match each payment you received to its reference (the buyer puts it in the payment's note), then confirm it. Premium turns on for that email straight away."),
      ...payments.map((payment) => {
        const slot = h("div");
        const card = h(
          "div",
          { class: "card" },
          h("div", { class: "row between" },
            h("div", {},
              h("div", { class: "reference" }, payment.reference),
              h("div", { class: "small muted" }, `${payment.email} · ${payment.plan} · ${money(payment.amount, payment.currency)} · asked ${formatDateTime(payment.createdAt)}`),
            ),
            h("div", { class: "row" },
              h("button", { class: "primary", type: "button", onclick: () => fill(slot, confirmForm(payment, refreshAll)) }, "Payment received…"),
              h("button", {
                class: "danger",
                type: "button",
                onclick: async () => {
                  if (!confirm(`Mark ${payment.reference} as not received? The buyer stays on their current plan.`)) return;
                  try {
                    await api("/api/admin/payments/reject", { method: "POST", body: { reference: payment.reference, note: "Payment not received" } });
                    refreshAll();
                  } catch (e) {
                    fill(slot, notice("error", describe(e)));
                  }
                },
              }, "Not received"),
            ),
          ),
          slot,
        );
        return card;
      }),
    );
  } catch (e) {
    fill(pendingBox, notice("error", describe(e)));
  }
}

// ---- users ------------------------------------------------------------------------

const usersBox = h("section");
const detailBox = h("div");
let userQuery = { q: "", filter: "all" };

function grantForm(email, onDone) {
  const emailInput = h("input", { type: "email", placeholder: "user@example.com", id: "grant-email", required: true });
  if (email) emailInput.value = email;
  const interval = h("select", { id: "grant-interval" },
    h("option", { value: "lifetime" }, "Lifetime"),
    h("option", { value: "year" }, "Yearly"),
    h("option", { value: "month" }, "Monthly"),
  );
  const months = h("input", { type: "number", min: "1", max: "120", placeholder: "default: 12 / 1", id: "grant-months" });
  const note = h("input", { placeholder: "Why (kept in the audit trail)", id: "grant-note" });
  const status = h("div");
  const button = h("button", { class: "primary", type: "submit" }, "Grant Premium");
  return h(
    "form",
    {
      class: "stack",
      onsubmit: async (event) => {
        event.preventDefault();
        button.disabled = true;
        try {
          const target = emailInput.value.trim();
          await api("/api/admin/users/grant", {
            method: "POST",
            body: {
              email: target,
              interval: interval.value,
              months: interval.value === "lifetime" || !months.value ? undefined : Number(months.value),
              note: note.value.trim(),
            },
          });
          fill(status, notice("ok", `Premium granted to ${target}. It unlocks when they sign in with that email.`));
          onDone(target);
        } catch (e) {
          fill(status, notice("error", describe(e)));
        } finally {
          button.disabled = false;
        }
      },
    },
    h("div", { class: "grid" },
      email ? null : h("div", {}, h("label", { for: emailInput.id }, "Email"), emailInput),
      h("div", {}, h("label", { for: interval.id }, "Plan"), interval),
      h("div", {}, h("label", { for: months.id }, "Months (time-limited plans)"), months),
      h("div", {}, h("label", { for: note.id }, "Note"), note),
    ),
    status,
    h("div", { class: "row" }, button),
  );
}

async function showUser(email) {
  fill(detailBox, h("div", { class: "card" }, h("p", { class: "muted" }, "Loading…")));
  let data;
  try {
    data = await api(`/api/admin/users/detail?email=${encodeURIComponent(email)}`);
  } catch (e) {
    fill(detailBox, notice("error", describe(e)));
    return;
  }
  const { user, payments, actions } = data;
  const status = h("div");
  fill(detailBox, 
    h(
      "section",
      { class: "card detail" },
      h("div", { class: "row between" },
        h("h2", {}, user.email),
        h("div", { class: "row" }, badge(user.status), h("button", { class: "link", type: "button", onclick: () => fill(detailBox) }, "Close")),
      ),
      h("dl", { class: "facts" },
        h("dt", {}, "Plan"), h("dd", {}, `${user.plan}${user.interval ? ` (${user.interval})` : ""}`),
        h("dt", {}, "Premium until"), h("dd", {}, user.premium ? (user.expiresAt ? formatDate(user.expiresAt) : "Lifetime") : "—"),
        h("dt", {}, "Purchase date"), h("dd", {}, formatDateTime(user.purchaseDate)),
        h("dt", {}, "Payment reference"), h("dd", {}, user.paymentReference ?? "—"),
        h("dt", {}, "Account created"), h("dd", {}, formatDateTime(user.createdAt)),
      ),
      status,
      h("h2", { class: "spaced" }, user.premium ? "Extend or change Premium" : "Grant Premium"),
      grantForm(user.email, () => refreshAll(user.email)),
      user.premium
        ? h("div", { class: "row spaced" },
            h("button", {
              class: "danger",
              type: "button",
              onclick: async () => {
                const reason = prompt(`Revoke Premium for ${user.email}? It stops at their next check (at most 30 days for a device that stays offline). Reason:`);
                if (reason === null) return;
                try {
                  await api("/api/admin/users/revoke", { method: "POST", body: { email: user.email, note: reason } });
                  refreshAll(user.email);
                } catch (e) {
                  fill(status, notice("error", describe(e)));
                }
              },
            }, "Revoke Premium"),
          )
        : null,
      h("h2", { class: "spaced" }, "Payments"),
      payments.length
        ? table(
            ["Reference", "Plan", "Amount", "Status", "Their id", "Created", "Confirmed", ""],
            payments.map((p) =>
              h("tr", {},
                h("td", { class: "reference compact" }, p.reference),
                h("td", {}, p.plan),
                h("td", {}, money(p.amount, p.currency)),
                h("td", {}, badge(p.status)),
                h("td", {}, p.providerReference ?? "—"),
                h("td", {}, formatDate(p.createdAt)),
                h("td", {}, p.confirmedAt ? `${formatDate(p.confirmedAt)} by ${p.confirmedBy}` : "—"),
                h("td", { class: "actions" },
                  p.status === "paid"
                    ? h("button", {
                        type: "button",
                        onclick: async () => {
                          if (!confirm(`Record that ${p.reference} was refunded?`)) return;
                          const revoke = confirm("Also revoke their Premium? (OK = revoke, Cancel = keep Premium)");
                          try {
                            await api("/api/admin/payments/refund", { method: "POST", body: { reference: p.reference, revoke } });
                            refreshAll(user.email);
                          } catch (e) {
                            fill(status, notice("error", describe(e)));
                          }
                        },
                      }, "Refunded…")
                    : null,
                ),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No payments."),
      h("h2", { class: "spaced" }, "Audit trail"),
      actions.length
        ? table(
            ["When", "Admin", "Action", "Reference", "Details"],
            actions.map((a) =>
              h("tr", {},
                h("td", {}, formatDateTime(a.at)),
                h("td", {}, a.admin),
                h("td", {}, a.action),
                h("td", {}, a.reference ?? "—"),
                h("td", { class: "small" }, Object.entries(a.details ?? {}).filter(([, v]) => v !== "" && v !== null && v !== 0).map(([k, v]) => `${k}: ${v}`).join(" · ")),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No admin actions yet."),
    ),
  );
  detailBox.scrollIntoView({ behavior: "smooth", block: "start" });
}

const userResults = h("div");

async function loadUsers() {
  fill(userResults, h("p", { class: "muted" }, "Loading…"));
  try {
    const params = new URLSearchParams({ q: userQuery.q, filter: userQuery.filter, limit: "100" });
    const { users, total } = await api(`/api/admin/users?${params}`);
    fill(userResults, 
      h("p", { class: "muted small" }, `${total} user${total === 1 ? "" : "s"}${total > users.length ? ` (showing ${users.length})` : ""}`),
      users.length
        ? table(
            ["Email", "Status", "Plan", "Until", "Purchased", "Pending", "Joined"],
            users.map((u) =>
              h("tr", { class: "clickable", tabindex: "0", onclick: () => showUser(u.email), onkeydown: (e) => e.key === "Enter" && showUser(u.email) },
                h("td", {}, u.email),
                h("td", {}, badge(u.status)),
                h("td", {}, `${u.plan}${u.interval ? ` (${u.interval})` : ""}`),
                h("td", {}, u.premium ? (u.expiresAt ? formatDate(u.expiresAt) : "Lifetime") : "—"),
                h("td", {}, formatDate(u.purchaseDate)),
                h("td", {}, u.pendingPayments || ""),
                h("td", {}, formatDate(u.createdAt)),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No users match."),
    );
  } catch (e) {
    fill(userResults, notice("error", describe(e)));
  }
}

function usersView() {
  const search = h("input", { type: "search", placeholder: "Search by email", id: "user-search", value: userQuery.q });
  search.addEventListener("input", debounce(() => {
    userQuery.q = search.value;
    loadUsers();
  }, 250));
  const filter = h("select", { id: "user-filter", onchange: () => {
    userQuery.filter = filter.value;
    loadUsers();
  } },
    h("option", { value: "all" }, "Everyone"),
    h("option", { value: "premium" }, "Premium"),
    h("option", { value: "expired" }, "Expired"),
    h("option", { value: "revoked" }, "Revoked"),
  );
  filter.value = userQuery.filter;
  fill(usersBox, 
    h("div", { class: "card" }, h("h2", {}, "Grant Premium to an email"), h("p", { class: "muted small" }, "For a payment that arrived without a request, a gift or a tester. No account needed yet: it unlocks when they sign in with that email."), grantForm(null, (email) => refreshAll(email))),
    detailBox,
    h("div", { class: "card" },
      h("div", { class: "grid" },
        h("div", {}, h("label", { for: search.id }, "Search"), search),
        h("div", {}, h("label", { for: filter.id }, "Show"), filter),
      ),
      userResults,
    ),
  );
  loadUsers();
}

// ---- all payments ---------------------------------------------------------------------

const paymentsBox = h("section");
const paymentResults = h("div");
let paymentQuery = { q: "", status: "" };

async function loadPayments() {
  fill(paymentResults, h("p", { class: "muted" }, "Loading…"));
  try {
    const params = new URLSearchParams({ q: paymentQuery.q, status: paymentQuery.status, limit: "100" });
    const { payments } = await api(`/api/admin/payments?${params}`);
    fill(paymentResults, 
      payments.length
        ? table(
            ["Reference", "Email", "Plan", "Amount", "Status", "Provider", "Their id", "Created", "Confirmed"],
            payments.map((p) =>
              h("tr", { class: "clickable", tabindex: "0", onclick: () => switchTab("users", p.email), onkeydown: (e) => e.key === "Enter" && switchTab("users", p.email) },
                h("td", { class: "reference compact" }, p.reference),
                h("td", {}, p.email),
                h("td", {}, p.plan),
                h("td", {}, money(p.amount, p.currency)),
                h("td", {}, badge(p.status)),
                h("td", {}, p.provider),
                h("td", {}, p.providerReference ?? "—"),
                h("td", {}, formatDate(p.createdAt)),
                h("td", {}, p.confirmedAt ? `${formatDate(p.confirmedAt)} · ${p.confirmedBy}` : "—"),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No payments match."),
    );
  } catch (e) {
    fill(paymentResults, notice("error", describe(e)));
  }
}

function paymentsView() {
  const search = h("input", { type: "search", placeholder: "Email or reference", id: "pay-search", value: paymentQuery.q });
  search.addEventListener("input", debounce(() => {
    paymentQuery.q = search.value;
    loadPayments();
  }, 250));
  const status = h("select", { id: "pay-status", onchange: () => {
    paymentQuery.status = status.value;
    loadPayments();
  } },
    h("option", { value: "" }, "Any status"),
    ...["pending", "paid", "rejected", "refunded", "canceled"].map((s) => h("option", { value: s }, s)),
  );
  status.value = paymentQuery.status;
  fill(paymentsBox, 
    h("div", { class: "card" },
      h("div", { class: "grid" },
        h("div", {}, h("label", { for: search.id }, "Search"), search),
        h("div", {}, h("label", { for: status.id }, "Status"), status),
      ),
      paymentResults,
    ),
  );
  loadPayments();
}

// ---- shell ------------------------------------------------------------------------

const TABS = {
  pending: ["Pending payments", () => loadPending(), pendingBox],
  users: ["Users", () => usersView(), usersBox],
  payments: ["Payment history", () => paymentsView(), paymentsBox],
};
let current = "pending";
const tabBar = h("div", { class: "tabs", role: "tablist" });
const panel = h("div");

function switchTab(name, email) {
  current = name;
  fill(tabBar, 
    ...Object.entries(TABS).map(([key, [label]]) =>
      h("button", { type: "button", role: "tab", "aria-selected": String(key === current), onclick: () => switchTab(key) }, label),
    ),
  );
  const [, load, box] = TABS[name];
  fill(panel, box);
  load();
  if (email) showUser(email);
}

function refreshAll(email) {
  loadStats();
  if (current === "pending") loadPending();
  if (current === "users") loadUsers();
  if (current === "payments") loadPayments();
  if (email) showUser(email);
}

async function start() {
  let me;
  try {
    me = await api("/api/user/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      fill(who);
      fill(app, signInForm(start, "Sign in with an admin email. We'll email you a one-time code."));
    } else {
      fill(app, notice("error", describe(e)));
    }
    return;
  }
  fill(who, me.email, h("a", { href: "/account/" }, "Account"), h("button", { class: "link", type: "button", onclick: signOut }, "Sign out"));
  if (!me.admin) {
    fill(app, notice("error", "This account isn't an admin. Admins are the emails listed in the server's ADMIN_EMAILS setting."));
    return;
  }
  fill(app, statsBox, tabBar, panel);
  loadStats();
  switchTab("pending");
}

start();
