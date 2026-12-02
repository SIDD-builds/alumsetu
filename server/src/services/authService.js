// Register and log in. Passwords are never stored or returned, only a bcrypt hash.
// New accounts prove they own their email with a one-time code first
// (see emailVerificationService.js).

import bcrypt from "bcryptjs";
import { query } from "../config/db.js";
import { AppError } from "../utils/AppError.js";
import { isUniqueViolation } from "../utils/dbErrors.js";
import { signToken } from "../utils/jwt.js";
import { checkText } from "./moderationService.js";
import { needsVerification, sendCode, sendCodeIfAllowed, verificationEnabled, verifyCode } from "./emailVerificationService.js";

// Cost 10 = 2^10 hashing rounds: about 50–100 ms per hash. Slow on purpose,
// so guessing millions of passwords from a stolen database is impractical.
const SALT_ROUNDS = 10;

// Columns that are safe to send to the client (never password_hash).
const PUBLIC_COLUMNS = "id, email, full_name, role, status, created_at";

// A real hash of a random string. Used when the email does not exist, so a
// wrong email takes as long as a wrong password and attackers cannot tell
// which emails have accounts by timing the response.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password-" + Math.random(), SALT_ROUNDS);

export async function register({ email, password, full_name, role }) {
  if (!checkText(full_name).allowed) {
    throw new AppError(422, "CONTENT_BLOCKED", "That name isn't allowed on AlumSetu. Please use your real name.");
  }
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  try {
    // New accounts are active straight away (docs/API.md). Alumni still start
    // unverified: is_verified lives on alumni_profiles and defaults to false.
    // With email verification on, the email is unconfirmed until the code is entered.
    const mustVerify = verificationEnabled();
    const { rows } = await query(
      `INSERT INTO users (email, password_hash, full_name, role, status, email_verified_at)
       VALUES ($1, $2, $3, $4, 'active', CASE WHEN $5 THEN NULL ELSE now() END)
       RETURNING ${PUBLIC_COLUMNS}`,
      [email, passwordHash, full_name, role, mustVerify]
    );
    const user = rows[0];
    if (mustVerify) {
      const emailSent = await sendCode(user);
      // No token yet: the user logs in by entering the code (POST /auth/verify-email).
      return { verification_required: true, email: user.email, email_sent: emailSent };
    }
    return { token: signToken(user), user };
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "An account with this email already exists");
    throw err;
  }
}

export async function login({ email, password }) {
  const { rows } = await query(
    `SELECT ${PUBLIC_COLUMNS}, password_hash, email_verified_at FROM users WHERE lower(email) = $1`,
    [email]
  );
  const found = rows[0];

  const passwordOk = await bcrypt.compare(password, found?.password_hash || DUMMY_HASH);
  // Same message for "no such email" and "wrong password", so the login form
  // cannot be used to find out who has an account.
  if (!found || !passwordOk) throw new AppError(401, "UNAUTHORIZED", "Wrong email or password");
  if (found.status === "suspended") throw new AppError(403, "FORBIDDEN", "Your account is suspended");

  const { password_hash, email_verified_at, ...user } = found;

  // Right password, but the email was never confirmed: send a new code (at most once a minute).
  if (needsVerification(found)) {
    await sendCodeIfAllowed(user);
    throw new AppError(403, "EMAIL_NOT_VERIFIED", "Please verify your email first. We've sent you a code.");
  }
  return { token: signToken(user), user };
}

// The code was right: the email is now verified, so log the user in.
export async function verifyEmail({ email, code }) {
  const user = await verifyCode(email, code);
  return { token: signToken(user), user };
}
