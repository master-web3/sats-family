// Sats Family — withdrawal request receiver (replaces Netlify Forms).
// The wallet panel posts the form here (POST, form-urlencoded):
//   player_id, lightning_address, sats_balance
// Requests are stored in Cloudflare KV (ENTITLEMENTS binding) under
// withdrawal:<playerId>:<timestamp> with status "pending" for manual review.
// On success the player is redirected to /index.html?withdrawal=sent, which
// the wallet snippet already turns into a confirmation toast. On a validation
// failure the redirect goes to /index.html?withdrawal=error instead.
// Withdrawals are website-only (same as before — the form never worked
// under file:// in the APKs). No email is sent; the parent reads pending
// requests with: wrangler kv key list --binding ENTITLEMENTS --prefix "withdrawal:"
// Cloudflare Pages Function: POST /api/withdrawal (onRequest handler).
"use strict";

const PLAYER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function redirectTo(query) {
  return new Response(null, { status: 303, headers: { Location: `/index.html?${query}` } });
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return new Response("POST only", { status: 405 });

  let form;
  try {
    form = await request.formData();
  } catch (e) {
    return redirectTo("withdrawal=error");
  }

  const playerId = String(form.get("player_id") || "").trim();
  const lightning = String(form.get("lightning_address") || "").trim();
  const sats = parseInt(String(form.get("sats_balance") || ""), 10);

  const lightningOk = lightning.length >= 3 && lightning.length <= 100 &&
    lightning.indexOf("@") > 0 && lightning.indexOf(" ") === -1;
  if (!PLAYER_ID_RE.test(playerId) || !lightningOk || !(sats >= 1000)) {
    return redirectTo("withdrawal=error");
  }

  const store = env.ENTITLEMENTS;
  if (!store) return new Response("Withdrawal store unavailable", { status: 500 });

  const now = Date.now();
  const record = {
    playerId,
    lightning,
    sats,
    requestedAt: now,
    status: "pending"
  };
  try {
    await store.put(`withdrawal:${playerId}:${now}`, JSON.stringify(record));
  } catch (e) {
    return new Response("Withdrawal store unavailable", { status: 500 });
  }

  return redirectTo("withdrawal=sent");
}
