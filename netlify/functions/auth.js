// Play Games Earn Free Bitcoins — email + password auth, reset by email link.
// POST {action:"signup", email, password}          -> {ok:true, email, isNew:true}
// POST {action:"login", email, password}           -> {ok:true, email, isNew:false}
// POST {action:"forgot", email}                    -> emails a reset link (1h expiry)
// POST {action:"reset", email, token, newPassword} -> {ok:true, email} (sets password)
//
// Signup/login work WITHOUT any env vars. Only reset-link email needs:
//   RESEND_API_KEY  — API key from resend.com (free tier is enough to start)
//   OTP_FROM_EMAIL  — verified sender (until a domain is verified in Resend,
//                     use onboarding@resend.dev, owner-email delivery only)
//   OTP_SECRET      — any long random string, used to hash reset tokens at rest
//   SITE_URL        — optional, defaults to https://play-to-earn-bitcoins.netlify.app
// Without these, forgot returns 503 — never faked success.
// Passwords are stored only as salted scrypt hashes, never plaintext.
"use strict";

import { getStore } from "@netlify/blobs";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_TTL_MS = 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;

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

function tokenHash(email, token, secret) {
  return sha256(`${secret}:${email}:${token}`);
}

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function passwordMatches(password, rec) {
  if (!rec || !rec.pwSalt || !rec.pwHash) return false;
  const actual = scryptSync(password, rec.pwSalt, 64);
  const expected = Buffer.from(rec.pwHash, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function validPassword(p) {
  return typeof p === "string" && p.length >= MIN_PASSWORD && p.length <= MAX_PASSWORD;
}

async function sendResetEmail(to, link) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: process.env.OTP_FROM_EMAIL,
      to: [to],
      subject: "Reset your Play Games Earn Free Bitcoins password",
      text:
        `Tap this link to set a new password:

${link}

` +
        `It expires in 1 hour. If you didn't request this, ignore this email.

` +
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

  let body;
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid request." }); }
  const action = body && body.action;
  const email = String((body && body.email) || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return reply(400, { error: "Enter a valid email address." });
  }

  const users = getStore("users");
  const key = sha256(email);
  const now = Date.now();
  async function getUser() {
    try { return await users.get(key, { type: "json" }); } catch { return null; }
  }

  // ---- Email + password (no env vars needed) ----
  if (action === "signup") {
    const password = body.password;
    if (!validPassword(password)) {
      return reply(400, { error: `Password must be at least ${MIN_PASSWORD} characters.` });
    }
    const user = await getUser();
    if (user && user.pwHash) {
      return reply(409, { error: "This email is already registered. Please log in instead." });
    }
    const { salt, hash } = hashPassword(password);
    await users.setJSON(key, {
      email,
      pwSalt: salt,
      pwHash: hash,
      createdAt: user && user.createdAt ? user.createdAt : now,
      lastLoginAt: now,
      loginFails: 0,
      lockedUntil: 0
    });
    return reply(200, { ok: true, email, isNew: true });
  }

  if (action === "login") {
    const password = body.password;
    if (typeof password !== "string" || !password) {
      return reply(400, { error: "Enter your password." });
    }
    const user = await getUser();
    if (user && user.lockedUntil && now < user.lockedUntil) {
      const wait = Math.ceil((user.lockedUntil - now) / 60000);
      return reply(429, { error: `Too many wrong attempts. Try again in ${wait} min, or use Forgot password.` });
    }
    if (!user || !passwordMatches(password, user)) {
      if (user && user.pwHash) {
        user.loginFails = (user.loginFails || 0) + 1;
        if (user.loginFails >= MAX_LOGIN_FAILS) {
          user.lockedUntil = now + LOGIN_LOCK_MS;
          user.loginFails = 0;
        }
        await users.setJSON(key, user).catch(() => {});
      }
      return reply(401, { error: "Wrong email or password. Try again, or use Forgot password." });
    }
    user.lastLoginAt = now;
    user.loginFails = 0;
    user.lockedUntil = 0;
    await users.setJSON(key, user).catch(() => {});
    return reply(200, { ok: true, email, isNew: false });
  }

  // ---- Password reset by email link: needs Resend env ----
  if (action === "forgot" || action === "reset") {
    const secret = process.env.OTP_SECRET;
    if (!secret || !process.env.RESEND_API_KEY || !process.env.OTP_FROM_EMAIL) {
      return reply(503, {
        error: "Password reset by email is not set up yet. Please try again later.",
        configured: false
      });
    }
    const resetStore = getStore("auth-reset");

    if (action === "forgot") {
      let existing = null;
      try { existing = await resetStore.get(key, { type: "json" }); } catch { existing = null; }
      if (existing && existing.lastSent && now - existing.lastSent < RESEND_COOLDOWN_MS) {
        const wait = Math.ceil((RESEND_COOLDOWN_MS - (now - existing.lastSent)) / 1000);
        return reply(429, { error: `Please wait ${wait}s before requesting another reset link.` });
      }
      // Only actually email registered users; reply is the same either way.
      const user = await getUser();
      if (user && user.pwHash) {
        const token = randomBytes(32).toString("hex");
        const site = (process.env.SITE_URL || "https://play-to-earn-bitcoins.netlify.app").replace(/\/$/, "");
        const link = `${site}/?reset_token=${token}&email=${encodeURIComponent(email)}`;
        try {
          await sendResetEmail(email, link);
        } catch (e) {
          return reply(502, { error: "Could not send the reset email. Check the address and try again." });
        }
        await resetStore.setJSON(key, {
          hash: tokenHash(email, token, secret),
          expires: now + TOKEN_TTL_MS,
          attempts: 0,
          lastSent: now
        });
      }
      return reply(200, { ok: true, sent: true });
    }

    // action === "reset"
    const token = String((body && body.token) || "").trim();
    if (!/^[a-f0-9]{64}$/.test(token)) return reply(400, { error: "This reset link is invalid. Request a new one." });
    if (!validPassword(body.newPassword)) {
      return reply(400, { error: `New password must be at least ${MIN_PASSWORD} characters.` });
    }
    let rec = null;
    try { rec = await resetStore.get(key, { type: "json" }); } catch { rec = null; }
    if (!rec) return reply(400, { error: "This reset link is invalid or already used. Request a new one." });
    if (now > rec.expires) {
      await resetStore.delete(key).catch(() => {});
      return reply(400, { error: "This reset link expired. Request a new one." });
    }
    if ((rec.attempts || 0) >= MAX_ATTEMPTS) {
      await resetStore.delete(key).catch(() => {});
      return reply(429, { error: "Too many wrong attempts. Request a new reset link." });
    }
    const expected = Buffer.from(rec.hash, "hex");
    const actual = Buffer.from(tokenHash(email, token, secret), "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      rec.attempts = (rec.attempts || 0) + 1;
      await resetStore.setJSON(key, rec);
      return reply(400, { error: "This reset link is invalid. Request a new one." });
    }
    await resetStore.delete(key).catch(() => {});
    const user = (await getUser()) || { email, createdAt: now };
    const { salt, hash } = hashPassword(body.newPassword);
    user.email = email;
    user.pwSalt = salt;
    user.pwHash = hash;
    user.loginFails = 0;
    user.lockedUntil = 0;
    user.lastLoginAt = now;
    await users.setJSON(key, user);
    return reply(200, { ok: true, email, reset: true });
  }

  return reply(400, { error: "Unknown action." });
};
