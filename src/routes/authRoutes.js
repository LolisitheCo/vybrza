import express from "express";
import { rateLimit } from "express-rate-limit";
import { verifyFirebaseToken } from "../middleware/authMiddleware.js";
import { registerCustomer } from "../controllers/authController.js";
import { sendVerificationEmail } from "../controllers/emailVerificationController.js";

const router = express.Router();

const verificationEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    code: "VERIFICATION_EMAIL_RATE_LIMITED",
    message: "Too many verification email requests. Please wait before trying again.",
  },
});

// Firebase Authentication proves the account identity. The backend
// validates the age declaration before creating the customer profile.
router.post("/register-customer", verifyFirebaseToken, registerCustomer);

// Firebase Admin creates the one-time verification action link; Resend
// delivers the branded message. This route intentionally allows unverified users.
router.post(
  "/send-verification-email",
  verifyFirebaseToken,
  verificationEmailLimiter,
  sendVerificationEmail
);

export default router;
