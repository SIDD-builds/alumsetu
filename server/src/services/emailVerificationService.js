// Email verification with a 6-digit one-time code (OTP).
//
// FLOW
// 1. Register → the account is created unverified and a code is emailed.
// 2. POST /auth/verify-email with the code → the account is verified and logged in.
// 3. Logging in before that is refused (403 EMAIL_NOT_VERIFIED) and a new code is sent.
//
// SAFETY RULES
// – The code is random (crypto.randomInt), 6 digits, and expires after 10 minutes.
// – Only an HMAC hash of it is stored, so reading the database does not reveal it.
// – 5 wrong tries delete the code; the user must ask for a new one.
// – A new code can be sent at most once a minute.
//
// TURNING IT OFF
// EMAIL_VERIFICATION=off (Render → Environment) lets new accounts in straight away,
// e.g. if the email service is down on demo day. In production it is also off
// until BREVO_API_KEY is set, so deploying this before Brevo is ready breaks nothing.

import crypto from "node:crypto";
import { query } from "../config/db.js";
import { AppError } from "../utils/AppError.js";
import logger from "../utils/logger.js";
import { emailConfigured, sendEmail } from "./emailService.js";

export const CODE_TTL_MINUTES = 10;
export const MAX_ATTEMPTS = 5;
export const RESEND_AFTER_SECONDS = 60;

export function verificationEnabled(env = process.env) {
  if ((env.EMAIL_VERIFICATION || "").toLowerCase() === "off") return false;
  // Production needs a real way to send the code; development prints it in the log.
  return env.NODE_ENV !== "production" || emailConfigured(env);
}

// Admins are created by a trusted script, so they never need a code.
export const needsVerification = (user) =>
  verificationEnabled() && user.role !== "admin" && !user.email_verified_at;

function hashCode(userId, code) {
  const secret = process.env.JWT_SECRET || "dev-only-secret";
  return crypto.createHmac("sha256", secret).update(`${userId}:${code}`).digest("hex");
}

function sameHash(a, b) {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

function codeEmail(name, code) {
  const text =
    `Hi ${name},\n\nYour AlumSetu verification code is ${code}.\n` +
    `It expires in ${CODE_TTL_MINUTES} minutes.\n\n` +
    "If you didn't sign up for AlumSetu, you can ignore this email.";
  const html =
    `<p>Hi ${escapeHtml(name)},</p>` +
    `<p>Your AlumSetu verification code is:</p>` +
    `<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>` +
    `<p>It expires in ${CODE_TTL_MINUTES} minutes.</p>` +
    "<p>If you didn't sign up for AlumSetu, you can ignore this email.</p>";
  return { subject: `${code} is your AlumSetu verification code`, text, html };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

// Seconds the user still has to wait before another code can be sent (0 = can send now).
async function secondsUntilResend(userId) {
  const { rows } = await query(
    `SELECT GREATEST(0, CEIL(EXTRACT(EPOCH FROM (sent_at + make_interval(secs => $2) - now()))))::int AS wait
       FROM email_codes WHERE user_id = $1`,
    [userId, RESEND_AFTER_SECONDS]
  );
  return rows[0]?.wait ?? 0;
}

// Creates a fresh code (replacing any old one) and emails it.
// Returns true if the email went out. A failed email is logged, not thrown,
// so the account is still created and the user can press "Resend code".
export async function sendCode(user) {
  const code = newCode();
  await query(
    `INSERT INTO email_codes (user_id, code_hash, expires_at, attempts, sent_at)
     VALUES ($1, $2, now() + make_interval(mins => $3), 0, now())
     ON CONFLICT (user_id) DO UPDATE SET
       code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0, sent_at = now()`,
    [user.id, hashCode(user.id, code), CODE_TTL_MINUTES]
  );
  try {
    await sendEmail({ to: user.email, toName: user.full_name, ...codeEmail(user.full_name, code) });
    return true;
  } catch (err) {
    logger.error("Could not send the verification email", { userId: user.id, error: err.message });
    return false;
  }
}

// Sends a code unless one was sent less than a minute ago. Used by login.
export async function sendCodeIfAllowed(user) {
  if ((await secondsUntilResend(user.id)) > 0) return false;
  return sendCode(user);
}

async function findByEmail(email) {
  const { rows } = await query(
    "SELECT id, email, full_name, role, status, email_verified_at, created_at FROM users WHERE lower(email) = $1",
    [email]
  );
  return rows[0] || null;
}

// POST /auth/resend-code. The answer is the same whether or not the email has an
// unverified account, so it cannot be used to find out who signed up.
export async function resendCode(email) {
  const user = await findByEmail(email);
  if (!user || user.email_verified_at || user.status === "suspended" || user.role === "admin") return;
  const wait = await secondsUntilResend(user.id);
  if (wait > 0) {
    throw new AppError(429, "TOO_MANY_REQUESTS", `Please wait ${wait} seconds before asking for a new code`);
  }
  await sendCode(user);
}

// POST /auth/verify-email. Returns the verified user, or throws a clear error.
export async function verifyCode(email, code) {
  const wrong = () => new AppError(400, "INVALID_CODE", "That code is wrong or has expired");
  const user = await findByEmail(email);
  if (!user) throw wrong();
  if (user.status === "suspended") throw new AppError(403, "FORBIDDEN", "Your account is suspended");
  if (user.email_verified_at) throw new AppError(409, "CONFLICT", "This email is already verified. Please log in.");

  const { rows } = await query(
    "SELECT code_hash, attempts, expires_at < now() AS expired FROM email_codes WHERE user_id = $1",
    [user.id]
  );
  const saved = rows[0];
  if (!saved || saved.expired) throw wrong();

  if (!sameHash(saved.code_hash, hashCode(user.id, code))) {
    const attempts = saved.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await query("DELETE FROM email_codes WHERE user_id = $1", [user.id]);
      throw new AppError(400, "INVALID_CODE", "Too many wrong tries. Please ask for a new code.");
    }
    await query("UPDATE email_codes SET attempts = $2 WHERE user_id = $1", [user.id, attempts]);
    const left = MAX_ATTEMPTS - attempts;
    throw new AppError(400, "INVALID_CODE", `That code is wrong. ${left} ${left === 1 ? "try" : "tries"} left.`);
  }

  await query("UPDATE users SET email_verified_at = now() WHERE id = $1", [user.id]);
  await query("DELETE FROM email_codes WHERE user_id = $1", [user.id]);
  const { email_verified_at, ...publicUser } = user;
  return publicUser;
}
