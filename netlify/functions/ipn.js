// Sats Family — NOWPayments IPN (Instant Payment Notification) receiver.
// Verifies the HMAC-SHA512 signature, and on payment_status "finished"
// stores the entitlement in Netlify Blobs ("entitlements" store).
// Secret: NOWPAYMENTS_IPN_SECRET (Netlify env var). Never hardcode keys.
// Netlify Functions v2 (ESM default-export handler; Blobs auto-configures).
"use strict";

import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

const VIP_MS = 30 * 24 * 60 * 60 * 1000;
const GAMES = { rush: true, merge: true, block: true, crush: true, boss: true, kitchen: true };
const PACKS = { starter: true, vip: true, noads: true };
const PLAYER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Recursively sort object keys alphabetically (NOWPayments signature scheme).
function sortObject(obj) {
  if (Array.isArray(obj)) return obj.map(sortObject);
  if (obj && typeof obj === "object") {
    const out = {};
    Object.keys(obj).sort().forEach((k) => { out[k] = sortObject(obj[k]); });
    return out;
  }
  return obj;
}

function verifySignature(bodyObj, signature, secret) {
  if (!signature || !secret) return false;
  const expected = crypto
    .createHmac("sha512", secret)
    .update(JSON.stringify(sortObject(bodyObj)))
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseOrderId(orderId) {
  if (typeof orderId !== "string") return null;
  const parts = orderId.split(":");
  if (parts.length !== 3) return null;
  const [playerId, game, pack] = parts;
  if (!PLAYER_ID_RE.test(playerId)) return null;
  if (!GAMES[game] || !PACKS[pack]) return null;
  return { playerId, game, pack };
}

// New VIP end time: extend from current end if still active, else from now.
function computeVipUntil(existingVipUntil, now) {
  const base = (typeof existingVipUntil === "number" && existingVipUntil > now) ? existingVipUntil : now;
  return base + VIP_MS;
}

export default async (req, context) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });

  let body;
  try {
    body = JSON.parse(await req.text());
  } catch (e) {
    return new Response("Invalid JSON", { status: 400 });
  }

  const sig = req.headers.get("x-nowpayments-sig");
  if (!verifySignature(body, sig, process.env.NOWPAYMENTS_IPN_SECRET)) {
    return new Response("Invalid signature", { status: 401 });
  }

  // Only completed payments grant entitlements. Acknowledge everything else.
  if (body.payment_status !== "finished") {
    return new Response(JSON.stringify({ ok: true, ignored: body.payment_status || null }), { status: 200 });
  }

  const parsed = parseOrderId(body.order_id);
  if (!parsed) return new Response(JSON.stringify({ ok: true, ignored: "unknown order_id" }), { status: 200 });

  const { playerId, game, pack } = parsed;
  const key = `${playerId}:${game}:${pack}`;
  const paymentId = body.payment_id != null ? String(body.payment_id) : null;

  const store = getStore("entitlements");
  let existing = null;
  try { existing = await store.get(key, { type: "json" }); } catch (e) { existing = null; }

  // Idempotency: NOWPayments may re-send the same IPN. Never double-extend VIP.
  if (existing && paymentId && String(existing.paymentId) === paymentId) {
    return new Response(JSON.stringify({ ok: true, duplicate: true }), { status: 200 });
  }

  const now = Date.now();
  const record = {
    paidAt: now,
    paymentId,
    priceAmount: typeof body.price_amount === "number" ? body.price_amount : null
  };
  if (pack === "vip") {
    record.vipUntil = computeVipUntil(existing && existing.vipUntil, now);
  }
  if (pack === "noads") {
    record.noads = true; // Remove Ads — permanent, no expiry
  }
  await store.setJSON(key, record);

  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

// Exported for local logic tests only.
export const _test = { sortObject, verifySignature, parseOrderId, computeVipUntil };
