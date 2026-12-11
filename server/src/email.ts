/**
 * Sending sign-in codes. Two free-tier providers are supported:
 *
 * - Resend (3,000 emails/month free) — needs a domain you own, verified in
 *   Resend, to send to anyone but yourself.
 * - Brevo (300 emails/day free) — can send from a single verified address
 *   (e.g. your Gmail) without owning a domain.
 *
 * "console" prints the code to the Worker log instead, and is refused unless
 * ENVIRONMENT=development (config.ts).
 */

import type { Config } from "./config.js";
import { HttpError } from "./http.js";

export interface Mailer {
  sendLoginCode(to: string, code: string): Promise<void>;
}

const SEND_TIMEOUT_MS = 10_000;

function message(code: string) {
  const subject = `${code} is your CoreTools sign-in code`;
  const text = [
    `Your CoreTools sign-in code is ${code}`,
    "",
    "It works once, for the next 10 minutes.",
    "",
    "If you didn't ask for it, you can ignore this email: nobody can sign in",
    "without the code.",
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#111">
<p>Your CoreTools sign-in code is</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:12px 0">${code}</p>
<p>It works once, for the next 10 minutes.</p>
<p style="color:#666">If you didn't ask for it, you can ignore this email: nobody can sign in without the code.</p>
</body></html>`;
  return { subject, text, html };
}

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(503, "email_unavailable");
  }
  if (!response.ok) {
    // The provider's text can hold account details: log the status only.
    console.error(`email provider answered ${response.status}`);
    throw new HttpError(503, "email_unavailable");
  }
}

export function createMailer(config: Config): Mailer {
  const { provider, from, fromName, apiKey } = config.email;
  return {
    async sendLoginCode(to, code) {
      const { subject, text, html } = message(code);
      switch (provider) {
        case "resend":
          return post(
            "https://api.resend.com/emails",
            { Authorization: `Bearer ${apiKey}` },
            { from: `${fromName} <${from}>`, to: [to], subject, text, html },
          );
        case "brevo":
          return post(
            "https://api.brevo.com/v3/smtp/email",
            { "api-key": apiKey, Accept: "application/json" },
            {
              sender: { name: fromName, email: from },
              to: [{ email: to }],
              subject,
              textContent: text,
              htmlContent: html,
            },
          );
        case "console":
          console.log(`[development] sign-in code for ${to}: ${code}`);
          return;
      }
    },
  };
}
