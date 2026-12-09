// Sats Family — read a player's verified entitlements.
// GET ?playerId=... -> { entitlements: { rush:{starter,vipUntil}, merge:{...}, block:{...}, crush:{...} } }
// Cloudflare Pages Function: GET /api/entitlements (onRequest handler).
// Entitlements live in Cloudflare KV (ENTITLEMENTS binding), key
// playerId:game:pack — list by player prefix, get per key.
"use strict";

const PLAYER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const GAMES = ["rush", "merge", "block", "crush", "boss", "kitchen"];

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

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET") return reply(405, { error: "GET only" });

  const playerId = new URL(request.url).searchParams.get("playerId") || "";
  if (!PLAYER_ID_RE.test(playerId)) return reply(400, { error: "Invalid playerId" });

  const entitlements = {};
  GAMES.forEach((g) => { entitlements[g] = { starter: false, vipUntil: null, noads: false }; });

  const store = env.ENTITLEMENTS;
  if (!store) return reply(500, { error: "Entitlement store unavailable" });

  // KV list is paginated (up to 1000 keys per call) — walk the cursor.
  let keys = [];
  try {
    let cursor = undefined;
    do {
      const page = await store.list({ prefix: `${playerId}:`, cursor });
      keys = keys.concat(page.keys || []);
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  } catch (e) {
    return reply(500, { error: "Entitlement store unavailable" });
  }

  for (const k of keys) {
    const keyName = typeof k === "string" ? k : k.name;
    const parts = String(keyName).split(":");
    if (parts.length !== 3) continue;
    const [, game, pack] = parts;
    if (!entitlements[game]) continue;
    let rec = null;
    try { rec = await store.get(keyName, "json"); } catch (e) { rec = null; }
    if (!rec) continue;
    if (pack === "starter") entitlements[game].starter = true;
    if (pack === "vip" && typeof rec.vipUntil === "number") entitlements[game].vipUntil = rec.vipUntil;
    if (pack === "noads") entitlements[game].noads = true;
  }

  return reply(200, { entitlements });
}
