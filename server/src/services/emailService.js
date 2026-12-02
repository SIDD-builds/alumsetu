// Sends emails (only the sign-up code for now) through Brevo's HTTPS API.
//
// WHY AN API AND NOT SMTP
// Free hosting (Render) can block the ports normal email servers use, and a
// known sender with SPF/DKIM lands in the inbox instead of spam. Brevo's free
// plan can email any address without us owning a domain.
//
// SETTINGS (server/.env or Render → Environment)
//   BREVO_API_KEY  the key from Brevo → SMTP & API → API keys (secret)
//   EMAIL_FROM     the sender verified in Brevo, e.g. "AlumSetu <alumsetu.team@gmail.com>"
//
// WITHOUT A KEY (development and tests) nothing is sent: the email is printed in
// the server log and kept in `outbox`, so the code can still be tested.
// Swapping to another provider (Amazon SES, NIC mail) only changes this file.

import logger from "../utils/logger.js";

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

// The last few emails "sent" without a key. Tests read the code from here.
export const outbox = [];
const OUTBOX_LIMIT = 20;

export function emailConfigured(env = process.env) {
  return Boolean(env.BREVO_API_KEY);
}

// "AlumSetu <team@gmail.com>" → { name: "AlumSetu", email: "team@gmail.com" }
export function parseSender(value) {
  const text = (value || "").trim();
  const match = text.match(/^(.*)<([^>]+)>$/);
  if (match) return { name: match[1].trim() || "AlumSetu", email: match[2].trim() };
  return { name: "AlumSetu", email: text };
}

export async function sendEmail({ to, toName, subject, text, html }) {
  if (!emailConfigured()) {
    outbox.push({ to, subject, text });
    if (outbox.length > OUTBOX_LIMIT) outbox.shift();
    if (process.env.NODE_ENV !== "test") {
      logger.info("Email not sent (no BREVO_API_KEY). Printing it instead.", { to, subject, text });
    }
    return;
  }

  const response = await fetch(BREVO_URL, {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: parseSender(process.env.EMAIL_FROM),
      to: [{ email: to, name: toName || to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    // Brevo explains the problem in the body (e.g. "sender not verified"). Never log the key.
    const detail = await response.text().catch(() => "");
    throw new Error(`Brevo answered ${response.status}: ${detail.slice(0, 300)}`);
  }
}
