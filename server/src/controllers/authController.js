import * as authService from "../services/authService.js";
import { resendCode } from "../services/emailVerificationService.js";

// POST /api/auth/register
export async function register(req, res) {
  res.status(201).json(await authService.register(req.body));
}

// POST /api/auth/verify-email: the 6-digit code from the sign-up email
export async function verifyEmail(req, res) {
  res.json(await authService.verifyEmail(req.body));
}

// POST /api/auth/resend-code
export async function resend(req, res) {
  await resendCode(req.body.email);
  res.json({ message: "If that account is waiting for verification, a new code is on its way." });
}

// POST /api/auth/login
export async function login(req, res) {
  res.json(await authService.login(req.body));
}

// GET /api/auth/me (req.user is set by requireAuth)
export async function me(req, res) {
  res.json({ user: req.user });
}
