import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { query } from "../src/config/db.js";
import { outbox } from "../src/services/emailService.js";
import { verificationEnabled, MAX_ATTEMPTS } from "../src/services/emailVerificationService.js";
import { track, cleanup } from "./helpers/testData.js";

process.env.JWT_SECRET ||= "test-only-secret-at-least-16-chars";

const password = "correct-horse-battery";
const newEmail = (tag) => `otp-${tag}-${Date.now()}@test.alumsetu.dev`;

// The newest code emailed to this address (no BREVO_API_KEY in tests, so emails land in the outbox)
const codeFor = (email) => {
  const mail = [...outbox].reverse().find((m) => m.to === email);
  return mail?.text.match(/code is (\d{6})/)[1];
};

async function signUp(tag) {
  const email = newEmail(tag);
  const res = await request(app).post("/api/auth/register").send({ email, password, full_name: "Otp Tester", role: "student" });
  const { rows } = await query("SELECT id FROM users WHERE email = $1", [email]);
  if (rows[0]) track(rows[0].id);
  return { email, res };
}

before(() => {
  delete process.env.EMAIL_VERIFICATION;
});
after(cleanup);

test("verification is on in development without a key, off in production without one, and can be switched off", () => {
  assert.equal(verificationEnabled({ NODE_ENV: "development" }), true);
  assert.equal(verificationEnabled({ NODE_ENV: "production" }), false);
  assert.equal(verificationEnabled({ NODE_ENV: "production", BREVO_API_KEY: "k" }), true);
  assert.equal(verificationEnabled({ NODE_ENV: "production", BREVO_API_KEY: "k", EMAIL_VERIFICATION: "off" }), false);
});

test("register sends a 6-digit code and gives no token until it is entered", async () => {
  const { email, res } = await signUp("register");
  assert.equal(res.status, 201);
  assert.equal(res.body.verification_required, true);
  assert.equal(res.body.email_sent, true);
  assert.equal(res.body.token, undefined);
  assert.match(codeFor(email), /^\d{6}$/);

  const { rows } = await query(
    "SELECT u.email_verified_at, c.code_hash FROM users u JOIN email_codes c ON c.user_id = u.id WHERE u.email = $1",
    [email]
  );
  assert.equal(rows[0].email_verified_at, null);
  assert.notEqual(rows[0].code_hash, codeFor(email), "only a hash of the code is stored");
});

test("login before verifying is refused and points to the code", async () => {
  const { email } = await signUp("login");
  const res = await request(app).post("/api/auth/login").send({ email, password });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "EMAIL_NOT_VERIFIED");
});

test("the right code verifies the email and logs the user in", async () => {
  const { email } = await signUp("verify");
  let res = await request(app).post("/api/auth/verify-email").send({ email, code: codeFor(email) });
  assert.equal(res.status, 200);
  assert.ok(res.body.token);
  assert.equal(res.body.user.email, email);
  assert.equal(res.body.user.email_verified_at, undefined);

  res = await request(app).post("/api/auth/login").send({ email, password });
  assert.equal(res.status, 200, "login works after verifying");

  res = await request(app).post("/api/auth/verify-email").send({ email, code: "123456" });
  assert.equal(res.status, 409, "the code cannot be used twice");
});

test("wrong codes count down, and too many wrong tries cancel the code", async () => {
  const { email } = await signUp("wrong");
  const right = codeFor(email);
  const wrongCode = right === "000000" ? "111111" : "000000";
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    const res = await request(app).post("/api/auth/verify-email").send({ email, code: wrongCode });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, new RegExp(`${MAX_ATTEMPTS - i} tr`));
  }
  let res = await request(app).post("/api/auth/verify-email").send({ email, code: wrongCode });
  assert.match(res.body.error.message, /Too many wrong tries/);
  res = await request(app).post("/api/auth/verify-email").send({ email, code: right });
  assert.equal(res.status, 400, "even the right code no longer works");
});

test("an expired code does not work", async () => {
  const { email } = await signUp("expired");
  await query(
    "UPDATE email_codes SET expires_at = now() - interval '1 minute' WHERE user_id = (SELECT id FROM users WHERE email = $1)",
    [email]
  );
  const res = await request(app).post("/api/auth/verify-email").send({ email, code: codeFor(email) });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "INVALID_CODE");
});

test("resend waits a minute between codes, then sends a new one", async () => {
  const { email } = await signUp("resend");
  const first = codeFor(email);
  let res = await request(app).post("/api/auth/resend-code").send({ email });
  assert.equal(res.status, 429);

  await query(
    "UPDATE email_codes SET sent_at = now() - interval '2 minutes' WHERE user_id = (SELECT id FROM users WHERE email = $1)",
    [email]
  );
  res = await request(app).post("/api/auth/resend-code").send({ email });
  assert.equal(res.status, 200);
  const second = codeFor(email);
  assert.match(second, /^\d{6}$/);

  if (first !== second) {
    res = await request(app).post("/api/auth/verify-email").send({ email, code: first });
    assert.equal(res.status, 400, "the old code stops working");
  }
  res = await request(app).post("/api/auth/verify-email").send({ email, code: second });
  assert.equal(res.status, 200);
});

test("resend gives the same answer for an unknown email", async () => {
  const res = await request(app).post("/api/auth/resend-code").send({ email: "nobody-here@test.alumsetu.dev" });
  assert.equal(res.status, 200);
});

test("codes must be exactly 6 digits", async () => {
  const res = await request(app).post("/api/auth/verify-email").send({ email: "x@test.alumsetu.dev", code: "12ab" });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
});

test("with EMAIL_VERIFICATION=off, sign-up logs in straight away", async () => {
  process.env.EMAIL_VERIFICATION = "off";
  try {
    const { email, res } = await signUp("off");
    assert.equal(res.status, 201);
    assert.ok(res.body.token);
    const { rows } = await query("SELECT email_verified_at FROM users WHERE email = $1", [email]);
    assert.ok(rows[0].email_verified_at, "marked verified");
  } finally {
    delete process.env.EMAIL_VERIFICATION;
  }
});
