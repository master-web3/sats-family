// Sats Family — create a NOWPayments direct payment for one premium pack.
// POST JSON { playerId, game, pack, payCurrency }
//   -> { payment_id, pay_address, pay_amount, pay_currency, payment_status,
//        expiration_estimate_date?, price_amount }
// The player sends crypto to pay_address from their own wallet; NOWPayments
// fires the IPN (order_id ties it to player:game:pack) and ipn.js grants the
// entitlement on "finished". This avoids NOWPayments' hosted payment page,
// which renders blank/slow on many phones.
// Secrets: NOWPAYMENTS_API_KEY (Cloudflare Pages env var). Never hardcode keys.
// Cloudflare Pages Function: POST /api/create-payment (onRequest handler;
// env comes from context.env — Pages Functions have no process.env).
"use strict";

const PRICES = { starter: 0.99, vip: 4.99, noads: 6.99 };
const GAME_NAMES = { rush: "Sats Rush", merge: "Merge Mania", block: "Block Rush", crush: "Sats Crush", boss: "Boss Is Coming", kitchen: "Kitchen Chaos" };
const PACK_NAMES = { starter: "Starter Pack", vip: "VIP (30 days)", noads: "Remove Ads" };
const PAY_CURRENCIES = { usdtbsc: true, btc: true, ltc: true, trx: true, doge: true, eth: true };
const SITE = "https://satsrush.netlify.app";
const PLAYER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json"
};

function reply(statusCode, obj) {
  return new Response(JSON.stringify(obj), { status: statusCode, headers: CORS });
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return reply(405, { error: "POST only" });

  let body;
  try {
    body = JSON.parse(await request.text());
  } catch (e) {
    return reply(400, { error: "Invalid JSON body" });
  }

  const playerId = typeof body.playerId === "string" ? body.playerId.trim() : "";
  const game = body.game;
  const pack = body.pack;
  const payCurrency = typeof body.payCurrency === "string" ? body.payCurrency.trim().toLowerCase() : "";

  if (!PLAYER_ID_RE.test(playerId)) return reply(400, { error: "Invalid playerId" });
  if (!Object.prototype.hasOwnProperty.call(GAME_NAMES, game)) return reply(400, { error: "Invalid game" });
  if (!Object.prototype.hasOwnProperty.call(PRICES, pack)) return reply(400, { error: "Invalid pack" });
  if (!Object.prototype.hasOwnProperty.call(PAY_CURRENCIES, payCurrency)) return reply(400, { error: "Invalid payCurrency" });

  const apiKey = env.NOWPAYMENTS_API_KEY;
  if (!apiKey) return reply(500, { error: "Payments not configured" });

  const payload = {
    price_amount: PRICES[pack],
    price_currency: "usd",
    pay_currency: payCurrency,
    order_id: `${playerId}:${game}:${pack}`,
    order_description: `${GAME_NAMES[game]} ${PACK_NAMES[pack]}`,
    ipn_callback_url: `${SITE}/api/ipn`
  };

  let res;
  try {
    res = await fetch("https://api.nowpayments.io/v1/payment", {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    return reply(502, { error: "Payment provider unreachable" });
  }

  let data = null;
  try { data = await res.json(); } catch (e) { /* non-JSON response */ }
  if (!res.ok || !data || !data.payment_id || !data.pay_address) {
    // Surface the provider's message (e.g. minimum-amount errors) so the
    // in-game panel can show the player exactly what went wrong.
    const msg = data && typeof data.message === "string" && data.message
      ? data.message
      : "Could not create payment";
    return reply(502, { error: msg });
  }

  const out = {
    payment_id: data.payment_id,
    pay_address: data.pay_address,
    pay_amount: data.pay_amount,
    pay_currency: data.pay_currency,
    payment_status: data.payment_status,
    price_amount: data.price_amount
  };
  if (data.expiration_estimate_date) out.expiration_estimate_date = data.expiration_estimate_date;
  return reply(200, out);
}
