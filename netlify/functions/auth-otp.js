// Play Games Earn Free Bitcoins — email OTP sign-up / login.
// POST {action:"send", email}        -> emails a 6-digit code (10 min expiry)
// POST {action:"verify", email, code} -> {ok:true, email, isNew} on correct code
//
// Required Netlify env vars (Site settings -> Environment variables):
//   RESEND_API_KEY  — API key from resend.com (free tier is enough to start)
//   OTP_FROM_EMAIL  — verified sender, e.g. "Play Games <noreply@yourdomain.com>"
//                     (until a domain is verified in Resend, use onboarding@resend.dev,
//                      which only delivers to the Resend account owner's email)
//   OTP_SECRET      — any long random string, used to hash codes at rest
// Without these the function returns 503 and NO code is sent — it never fakes success.
"use strict";

import { getStore } from "@netlify/blobs";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

function reply(statusCode, obj) {
  return new Response(JSON.stringify(obj), { status: statusCode, headers: CORS });
}

function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

function codeHash(email, code, secret) {
  return sha256(`${secret}:${email}:${code}`);
}

async function sendEmail(to, code) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.OTP_FROM_EMAIL;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: `${code} is your Play Games Earn Free Bitcoins code`,
      text:
        `Your verification code is: ${code}\n\n` +
        `It expires in 10 minutes. If you didn't request this, ignore this email.\n\n` +
        `— Play Games Earn Free Bitcoins by Master`
    })
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Email provider error (${res.status}): ${detail.slice(0, 200)}`);
  }
}

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  const secret = process.env.OTP_SECRET;
  if (!secret || !process.env.RESEND_API_KEY || !process.env.OTP_FROM_EMAIL) {
    return reply(503, {
      error: "Email verification is not set up yet. Please try again later.",
      configured: false
    });
  }

  let body;
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid request." }); }
  const action = body && body.action;
  const email = String((body && body.email) || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return reply(400, { error: "Enter a valid email address." });
  }

  const otpStore = getStore("auth-otp");
  const key = sha256(email);
  const now = Date.now();

  if (action === "send") {
    let existing = null;
    try { existing = await otpStore.get(key, { type: "json" }); } catch { existing = null; }
    if (existing && existing.lastSent && now - existing.lastSent < RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((RESEND_COOLDOWN_MS - (now - existing.lastSent)) / 1000);
      return reply(429, { error: `Please wait ${wait}s before requesting another code.` });
    }
    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    try {
      await sendEmail(email, code);
    } catch (e) {
      return reply(502, { error: "Could not send the code email. Check the address and try again." });
    }
    await otpStore.setJSON(key, {
      hash: codeHash(email, code, secret),
      expires: now + CODE_TTL_MS,
      attempts: 0,
      lastSent: now
    });
    return reply(200, { ok: true, sent: true });
  }

  if (action === "verify") {
    const code = String((body && body.code) || "").trim();
    if (!/^\d{6}$/.test(code)) return reply(400, { error: "Enter the 6-digit code." });
    let rec = null;
    try { rec = await otpStore.get(key, { type: "json" }); } catch { rec = null; }
    if (!rec) return reply(400, { error: "No code pending for this email. Request a new code." });
    if (now > rec.expires) {
      await otpStore.delete(key).catch(() => {});
      return reply(400, { error: "Code expired. Request a new code." });
    }
    if ((rec.attempts || 0) >= MAX_ATTEMPTS) {
      await otpStore.delete(key).catch(() => {});
      return reply(429, { error: "Too many wrong attempts. Request a new code." });
    }
    const expected = Buffer.from(rec.hash, "hex");
    const actual = Buffer.from(codeHash(email, code, secret), "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      rec.attempts = (rec.attempts || 0) + 1;
      await otpStore.setJSON(key, rec);
      return reply(400, { error: "Wrong code. Check your email and try again." });
    }
    await otpStore.delete(key).catch(() => {});
    const users = getStore("users");
    let user = null;
    try { user = await users.get(key, { type: "json" }); } catch { user = null; }
    const isNew = !user;
    await users.setJSON(key, {
      email,
      createdAt: isNew ? now : user.createdAt,
      lastLoginAt: now
    });
    return reply(200, { ok: true, email, isNew });
  }

  return reply(400, { error: "Unknown action." });
};
