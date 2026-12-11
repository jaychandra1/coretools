// Shared by the account page and the admin portal: the API client, error
// messages, safe DOM building (text only — never HTML from data) and the
// email sign-in form.

export class ApiError extends Error {
  constructor(status, token, retryAfter) {
    super(token);
    this.status = status;
    this.token = token;
    this.retryAfter = retryAfter;
  }
}

/** Same-origin JSON call; the session is the HttpOnly cookie. */
export async function api(path, { method = "GET", body } = {}) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(0, "network");
  }
  if (response.status === 204) return null;
  let data = null;
  try {
    data = await response.json();
  } catch {
    // fall through
  }
  if (!response.ok) {
    throw new ApiError(response.status, data?.error ?? "server_error", data?.retryAfter);
  }
  return data;
}

const MESSAGES = {
  network: "Couldn't reach the server. Check your connection and try again.",
  invalid_email: "That doesn't look like an email address.",
  rate_limited: "Too many codes asked for. Please wait a while and try again.",
  email_unavailable: "The sign-in email couldn't be sent right now. Please try again shortly.",
  invalid_code: "That code isn't right. Check the latest email and try again.",
  code_expired: "That code has expired. Ask for a new one.",
  too_many_attempts: "Too many wrong tries for that code. Ask for a new one.",
  unauthorized: "Your session ended. Please sign in again.",
  forbidden: "This account can't do that.",
  plan_unavailable: "That plan isn't on sale right now.",
  not_pending: "That payment isn't pending any more (someone may have handled it already).",
  not_paid: "Only paid payments can be refunded.",
  not_found: "Not found.",
  server_misconfigured: "The server isn't set up yet.",
};

export function describe(error) {
  if (error instanceof ApiError) {
    const text = MESSAGES[error.token] ?? `Something went wrong (${error.token}).`;
    if (error.token === "rate_limited" && error.retryAfter) {
      return `${text} (about ${Math.ceil(error.retryAfter / 60)} min)`;
    }
    return text;
  }
  return "Something went wrong.";
}

/** h("p", {class: "muted"}, "text", child…) — strings become text nodes. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** el.replaceChildren(), skipping null/false (which the DOM would print as text). */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
}

export function notice(kind, text) {
  return h("div", { class: `notice ${kind}`, role: kind === "error" ? "alert" : "status" }, text);
}

export function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function money(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(amount));
  } catch {
    return `${amount} ${currency}`;
  }
}

/**
 * Email → code → signed in. Calls onSignedIn() once the session cookie is
 * set.
 */
export function signInForm(onSignedIn, intro) {
  const box = h("section", { class: "card" });
  let email = "";

  function showEmail(error) {
    const input = h("input", { type: "email", autocomplete: "email", required: true, placeholder: "you@example.com", id: "email" });
    input.value = email;
    const button = h("button", { class: "primary", type: "submit" }, "Email me a code");
    const form = h(
      "form",
      {
        onsubmit: async (event) => {
          event.preventDefault();
          button.disabled = true;
          try {
            email = input.value.trim();
            await api("/api/auth/request-code", { method: "POST", body: { email } });
            showCode();
          } catch (e) {
            showEmail(describe(e));
          }
        },
      },
      h("label", { for: "email" }, "Email"),
      h("div", { class: "row" }, input, button),
    );
    fill(box, 
      h("h2", {}, "Sign in"),
      h("p", { class: "muted" }, intro),
      error ? notice("error", error) : null,
      form,
    );
    input.focus();
  }

  function showCode(error) {
    const input = h("input", {
      class: "code-input",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      maxlength: "6",
      pattern: "\\d{6}",
      required: true,
      id: "code",
    });
    const button = h("button", { class: "primary", type: "submit" }, "Sign in");
    const form = h(
      "form",
      {
        onsubmit: async (event) => {
          event.preventDefault();
          button.disabled = true;
          try {
            await api("/api/auth/verify-code", {
              method: "POST",
              body: { email, code: input.value.trim(), client: "portal" },
            });
            onSignedIn();
          } catch (e) {
            if (e.token === "code_expired" || e.token === "too_many_attempts") showEmail(describe(e));
            else showCode(describe(e));
          }
        },
      },
      h("label", { for: "code" }, "6-digit code"),
      h("div", { class: "row" }, input, button),
    );
    fill(box, 
      h("h2", {}, "Check your email"),
      h("p", { class: "muted" }, `We sent a 6-digit code to ${email}. It works for 10 minutes.`),
      error ? notice("error", error) : null,
      form,
      h("p", { class: "small" }, h("button", { class: "link", type: "button", onclick: () => showEmail() }, "Use a different email")),
    );
    input.focus();
  }

  showEmail();
  return box;
}

export async function signOut() {
  try {
    await api("/api/auth/sign-out", { method: "POST", body: {} });
  } catch {
    // The cookie may already be gone; reload either way.
  }
  location.reload();
}
