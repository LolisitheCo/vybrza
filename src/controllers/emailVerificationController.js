import { getAuth } from "firebase-admin/auth";
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../config/firebase.js";

const USERS_COLLECTION = "users";
const RESEND_API_URL = "https://api.resend.com/emails";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function getVerificationConfig() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim() ||
    "VYBRZA <no-reply@vybrza.co.za>";
  const continueUrl = process.env.EMAIL_VERIFICATION_CONTINUE_URL?.trim() ||
    process.env.FRONTEND_URL?.trim() ||
    "https://vybrza.co.za/login?verification=complete";

  if (!apiKey) {
    const error = new Error("Email delivery is not configured.");
    error.status = 503;
    error.code = "EMAIL_DELIVERY_NOT_CONFIGURED";
    throw error;
  }

  let parsedContinueUrl;
  try {
    parsedContinueUrl = new URL(continueUrl);
  } catch {
    const error = new Error("Email verification return URL is invalid.");
    error.status = 503;
    error.code = "EMAIL_VERIFICATION_URL_INVALID";
    throw error;
  }

  if (parsedContinueUrl.protocol !== "https:" && parsedContinueUrl.hostname !== "localhost") {
    const error = new Error("Email verification return URL must use HTTPS.");
    error.status = 503;
    error.code = "EMAIL_VERIFICATION_URL_INVALID";
    throw error;
  }

  return { apiKey, from, continueUrl: parsedContinueUrl.toString() };
}

async function sendViaResend({ apiKey, from, to, verificationLink }) {
  const safeLink = escapeHtml(verificationLink);
  const response = await fetch(RESEND_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: "Verify your VYBRZA email address",
      text: [
        "Welcome to VYBRZA.",
        "Please verify your email address by opening the link below:",
        verificationLink,
        "If you did not create a VYBRZA account, you can ignore this email.",
      ].join("\n\n"),
      html: `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#080b0a;font-family:Arial,Helvetica,sans-serif;color:#f5f7f6;">
    <div style="max-width:560px;margin:0 auto;padding:36px 30px;background:#111715;border:1px solid #26332d;border-radius:18px;">
      <div style="font-size:28px;font-weight:800;letter-spacing:4px;color:#ffffff;">VYBRZA<span style="color:#50e19a;">.</span></div>
      <p style="margin:28px 0 10px;color:#50e19a;font-size:12px;font-weight:700;letter-spacing:2px;">WELCOME TO VYBRZA</p>
      <h1 style="margin:0 0 14px;font-size:26px;line-height:1.25;">Verify your email address</h1>
      <p style="margin:0 0 26px;color:#c2ccc6;font-size:15px;line-height:1.7;">One quick step to secure your account. Confirm that this email address belongs to you by using the button below.</p>
      <a href="${safeLink}" style="display:inline-block;padding:14px 24px;border-radius:10px;background:#50e19a;color:#07110b;text-decoration:none;font-weight:700;">Verify email address</a>
      <p style="margin:28px 0 8px;color:#9ba9a1;font-size:12px;line-height:1.6;">If the button does not work, copy and paste this link into your browser:</p>
      <p style="overflow-wrap:anywhere;font-size:12px;line-height:1.6;"><a href="${safeLink}" style="color:#70e9ad;">${safeLink}</a></p>
      <p style="margin:26px 0 0;color:#839188;font-size:12px;line-height:1.6;">If you did not create a VYBRZA account, you can safely ignore this email.</p>
    </div>
  </body>
</html>`,
    }),
  });

  if (!response.ok) {
    // Do not log or return provider response bodies, which may contain
    // account details or implementation information.
    const error = new Error("The verification email could not be delivered.");
    error.status = 502;
    error.code = "EMAIL_DELIVERY_FAILED";
    throw error;
  }
}

export async function sendVerificationEmail(req, res, next) {
  try {
    const uid = req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const firebaseAuth = getAuth();
    const firebaseUser = await firebaseAuth.getUser(uid);
    const email = firebaseUser.email?.trim().toLowerCase();

    if (!email) {
      return res.status(400).json({
        success: false,
        code: "EMAIL_REQUIRED",
        message: "Add an email address to your account before continuing.",
      });
    }

    if (firebaseUser.emailVerified === true) {
      return res.status(200).json({
        success: true,
        emailVerified: true,
        alreadyVerified: true,
        message: "Your email address is already verified.",
      });
    }

    const { apiKey, from, continueUrl } = getVerificationConfig();
    const verificationLink = await firebaseAuth.generateEmailVerificationLink(
      email,
      {
        url: continueUrl,
        handleCodeInApp: false,
      }
    );

    await sendViaResend({ apiKey, from, to: email, verificationLink });

    return res.status(200).json({
      success: true,
      emailVerified: false,
      emailSent: true,
      message: "A verification email has been sent.",
    });
  } catch (error) {
    if (error?.code === "auth/user-not-found") {
      return res.status(401).json({
        success: false,
        message: "Your account could not be found. Please sign in again.",
      });
    }
    return next(error);
  }
}

export async function syncEmailVerification(req, res) {
  try {
    const uid = req.user?.uid;

    if (!uid) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    // Firebase Authentication remains the source of truth. The client
    // cannot mark an account as verified by changing a request payload.
    const firebaseUser = await getAuth().getUser(uid);
    const emailVerified = firebaseUser.emailVerified === true;

    await db.collection(USERS_COLLECTION).doc(uid).set(
      {
        email: firebaseUser.email || null,
        emailVerified,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return res.status(200).json({
      success: true,
      emailVerified,
      message: emailVerified
        ? "Email verification synchronised."
        : "Your email address is not verified yet.",
    });
  } catch (error) {
    console.error("Email verification sync failed:", {
      code: error?.code || "UNKNOWN_ERROR",
    });

    return res.status(500).json({
      success: false,
      message: "Unable to synchronise email verification.",
    });
  }
}
