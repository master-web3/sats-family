// Sats Family — NOWPayments IPN (Instant Payment Notification) receiver.
// Verifies the HMAC-SHA512 signature (Web Crypto subtle — no Node APIs),
// and on payment_status "finished" stores the entitlement in Cloudflare KV
// (ENTITLEMENTS binding, same key pattern playerId:game:pack).
// Secret: NOWPAYMENTS_IPN_SECRET (Cloudflare Pages env var). Never hardcode keys.
// Cloudflare Pages Function: POST /api/ipn (onRequest handler).
"use strict";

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

// HMAC-SHA512 via Web Crypto; returns a lowercase hex string.
async function hmacSha512Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time hex comparison (same purpose as Node's timingSafeEqual).
function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifySignature(bodyObj, signature, secret) {
  if (!signature || !secret) return false;
  const expected = await hmacSha512Hex(secret, JSON.stringify(sortObject(bodyObj)));
  return timingSafeEqualHex(expected, String(signature));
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

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== "POST") return new Response("POST only", { status: 405 });

  let body;
  try {
    body = JSON.parse(await request.text());
  } catch (e) {
    return new Response("Invalid JSON", { status: 400 });
  }

  const sig = request.headers.get("x-nowpayments-sig");
  if (!await verifySignature(body, sig, env.NOWPAYMENTS_IPN_SECRET)) {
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

  const store = env.ENTITLEMENTS;
  if (!store) return new Response("Entitlement store unavailable", { status: 500 });

  let existing = null;
  try { existing = await store.get(key, "json"); } catch (e) { existing = null; }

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
  await store.put(key, JSON.stringify(record));

  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

// Exported for local logic tests only (verifySignature is async in this port).
export const _test = { sortObject, verifySignature, parseOrderId, computeVipUntil };
