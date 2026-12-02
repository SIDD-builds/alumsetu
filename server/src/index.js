import "dotenv/config";
import app from "./app.js";
import logger from "./utils/logger.js";
import { checkConnection } from "./config/db.js";
import { checkProductionEnv } from "./config/checkEnv.js";
import { verificationEnabled } from "./services/emailVerificationService.js";
import { emailConfigured } from "./services/emailService.js";

const problems = checkProductionEnv();
const fatal = problems.filter((p) => p.startsWith("DATABASE_URL") || p.startsWith("JWT_SECRET"));
problems.forEach((p) => logger.error(`Config problem: ${p}`));
if (fatal.length) {
  logger.error("Fix these environment variables on Render, then redeploy.");
  process.exit(1);
}

const PORT = process.env.PORT || 5050;

app.listen(PORT, async () => {
  logger.info(`AlumSetu API running on port ${PORT}`);
  // Say clearly whether new accounts need an email code, and how codes are delivered
  if (!verificationEnabled()) {
    logger.warn("Email verification is OFF: new accounts are let in without a code (set BREVO_API_KEY and EMAIL_FROM to turn it on)");
  } else {
    logger.info(`Email verification is ON. Codes are ${emailConfigured() ? "emailed through Brevo" : "printed in this log (no BREVO_API_KEY)"}`);
  }
  try {
    const { database } = await checkConnection();
    logger.info(`Connected to PostgreSQL database "${database}"`);
  } catch (err) {
    logger.error({ message: "Could not connect to PostgreSQL", error: err.message });
  }
});
