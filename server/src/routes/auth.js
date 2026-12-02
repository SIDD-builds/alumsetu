import { Router } from "express";
import { asyncHandler } from "../utils/http.js";
import validate from "../middleware/validate.js";
import { requireAuth } from "../middleware/currentUser.js";
import { registerSchema, loginSchema, verifyEmailSchema, resendCodeSchema } from "../validators/authSchemas.js";
import { register, login, me, verifyEmail, resend } from "../controllers/authController.js";

const router = Router();

router.post("/register", validate({ body: registerSchema }), asyncHandler(register));
router.post("/login", validate({ body: loginSchema }), asyncHandler(login));
router.post("/verify-email", validate({ body: verifyEmailSchema }), asyncHandler(verifyEmail));
router.post("/resend-code", validate({ body: resendCodeSchema }), asyncHandler(resend));
router.get("/me", requireAuth, asyncHandler(me));

export default router;
