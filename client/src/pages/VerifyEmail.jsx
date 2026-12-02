import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import api from "../services/api";
import { Alert, Button, Card, Input } from "../components/ui";

/**
 * "Enter the code we sent you" → POST /auth/verify-email.
 *
 * Reached after registering, or after trying to log in with an email that
 * was never verified. The email comes from the previous page
 * (location.state.email); if the page was opened directly, the user types it.
 *
 * – The code is 6 digits and expires after 10 minutes.
 * – "Send a new code" → POST /auth/resend-code, at most once a minute,
 *   so the button counts down.
 * – A right code logs the user in: new accounts go on to fill in their profile.
 */
const RESEND_SECONDS = 60;

export default function VerifyEmail() {
  const { verifyEmail } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { state } = useLocation();

  const [email, setEmail] = useState(state?.email || "");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    state?.emailSent === false ? "" : state?.email ? `We've sent a 6-digit code to ${state.email}.` : ""
  );
  const [submitting, setSubmitting] = useState(false);
  // A code was just sent by the previous page, so start the countdown
  const [wait, setWait] = useState(state?.email ? RESEND_SECONDS : 0);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (!email.trim()) return setError("Enter the email you signed up with");
    if (!/^\d{6}$/.test(code)) return setError("Enter the 6-digit code from the email");

    setSubmitting(true);
    try {
      const user = await verifyEmail(email.trim(), code);
      showToast(`Email verified. Welcome to AlumSetu, ${user.full_name.split(" ")[0]}!`);
      if (state?.newAccount) navigate("/profile/edit", { replace: true, state: { welcome: true } });
      else navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(err.message);
      setSubmitting(false);
    }
  };

  const resend = async () => {
    setError("");
    setNotice("");
    if (!email.trim()) return setError("Enter the email you signed up with");
    try {
      await api.post("/auth/resend-code", { email: email.trim() });
      setNotice(`If ${email.trim()} is waiting for verification, a new code is on its way.`);
      setCode("");
      setWait(RESEND_SECONDS);
    } catch (err) {
      setError(err.message);
      // 429 says how long to wait: "Please wait 42 seconds …"
      const seconds = Number(err.message.match(/(\d+) seconds/)?.[1]);
      if (seconds) setWait(seconds);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-16">
      <p className="eyebrow text-center">One last step</p>
      <h1 className="mt-3 text-center font-display text-4xl font-bold sm:text-5xl">
        Check your <span className="text-brand">email</span>
      </h1>
      <p className="mt-3 text-center">
        Enter the code we emailed you. It proves the address is really yours, which keeps fake accounts out.
      </p>

      <Card className="mt-8">
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          <Alert variant="info">{notice}</Alert>
          {state?.emailSent === false && (
            <Alert>We couldn&apos;t send the email just now. Press &ldquo;Send a new code&rdquo; to try again.</Alert>
          )}
          <Alert>{error}</Alert>

          {!state?.email && (
            <Input
              id="email"
              name="email"
              type="email"
              label="Email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}

          <Input
            id="code"
            name="code"
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="••••••"
            className="[&_input]:text-center [&_input]:font-display [&_input]:text-2xl [&_input]:tracking-[0.5em]"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
          <p className="-mt-2 text-xs">The code expires after 10 minutes. Check your spam folder if you can&apos;t see it.</p>

          <Button type="submit" disabled={submitting} className="w-full py-3 text-base">
            {submitting ? "Checking…" : "Verify email"}
          </Button>

          <Button type="button" variant="ghost" onClick={resend} disabled={wait > 0} className="self-center">
            {wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
          </Button>
        </form>
      </Card>

      <p className="mt-6 text-center text-sm">
        Wrong email?{" "}
        <Link to="/register" className="font-bold text-brand-dark underline underline-offset-4">
          Sign up again
        </Link>{" "}
        or{" "}
        <Link to="/login" className="font-bold text-brand-dark underline underline-offset-4">
          log in
        </Link>
      </p>
    </div>
  );
}
