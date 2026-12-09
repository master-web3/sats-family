// Sats Family — read one NOWPayments payment's live status.
// GET ?paymentId=... -> { payment_status, pay_amount, actually_paid?, outcome_amount? }
// Used by the in-game payment panel to poll while the player pays.
// Secrets: NOWPAYMENTS_API_KEY (Netlify env var). Never hardcode keys.
// Netlify Functions v2 (ESM default-export handler).
"use strict";

const PAYMENT_ID_RE = /^[0-9]{1,32}$/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

function reply(statusCode, obj) {
  return new Response(JSON.stringify(obj), { status: statusCode, headers: CORS });
}

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET") return reply(405, { error: "GET only" });

  const paymentId = new URL(req.url).searchParams.get("paymentId") || "";
  if (!PAYMENT_ID_RE.test(paymentId)) return reply(400, { error: "Invalid paymentId" });

  const apiKey = process.env.NOWPAYMENTS_API_KEY;
  if (!apiKey) return reply(500, { error: "Payments not configured" });

  let res;
  try {
    res = await fetch(`https://api.nowpayments.io/v1/payment/${paymentId}`, {
      method: "GET",
      headers: { "x-api-key": apiKey }
    });
  } catch (e) {
    return reply(502, { error: "Payment provider unreachable" });
  }

  let data = null;
  try { data = await res.json(); } catch (e) { /* non-JSON response */ }
  if (!res.ok || !data || !data.payment_status) {
    const msg = data && typeof data.message === "string" && data.message
      ? data.message
      : "Could not read payment status";
    return reply(502, { error: msg });
  }

  const out = {
    payment_status: data.payment_status,
    pay_amount: data.pay_amount
  };
  if (data.actually_paid !== undefined && data.actually_paid !== null) out.actually_paid = data.actually_paid;
  if (data.outcome_amount !== undefined && data.outcome_amount !== null) out.outcome_amount = data.outcome_amount;
  return reply(200, out);
};
