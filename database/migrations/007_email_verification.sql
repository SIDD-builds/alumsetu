-- 007: email verification with a one-time code (OTP), to stop sign-ups with fake emails.
--   users.email_verified_at : when the user proved they own the email (NULL = not yet)
--   email_codes             : the current code for each unverified user (stored hashed)
-- Every account that exists when this runs is marked verified, so nobody is locked out.
-- Safe to run more than once (the backfill only happens the first time).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'users' AND column_name = 'email_verified_at'
  ) THEN
    ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ;
    UPDATE users SET email_verified_at = created_at;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS email_codes (
    user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    code_hash   TEXT NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    attempts    SMALLINT NOT NULL DEFAULT 0,
    sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
