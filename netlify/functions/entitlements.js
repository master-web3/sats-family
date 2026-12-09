// Sats Family — read a player's verified entitlements.
// GET ?playerId=... -> { entitlements: { rush:{starter,vipUntil}, merge:{...}, block:{...}, crush:{...} } }
// Netlify Functions v2 (ESM default-export handler; Blobs auto-configures).
"use strict";

import { getStore } from "@netlify/blobs";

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

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET") return reply(405, { error: "GET only" });

  const playerId = new URL(req.url).searchParams.get("playerId") || "";
  if (!PLAYER_ID_RE.test(playerId)) return reply(400, { error: "Invalid playerId" });

  const entitlements = {};
  GAMES.forEach((g) => { entitlements[g] = { starter: false, vipUntil: null, noads: false }; });

  const store = getStore("entitlements");
  let listing;
  try {
    listing = await store.list({ prefix: `${playerId}:` });
  } catch (e) {
    return reply(500, { error: "Entitlement store unavailable" });
  }

  const blobs = (listing && listing.blobs) || [];
  for (const blob of blobs) {
    const parts = String(blob.key).split(":");
    if (parts.length !== 3) continue;
    const [, game, pack] = parts;
    if (!entitlements[game]) continue;
    let rec = null;
    try { rec = await store.get(blob.key, { type: "json" }); } catch (e) { rec = null; }
    if (!rec) continue;
    if (pack === "starter") entitlements[game].starter = true;
    if (pack === "vip" && typeof rec.vipUntil === "number") entitlements[game].vipUntil = rec.vipUntil;
    if (pack === "noads") entitlements[game].noads = true;
  }

  return reply(200, { entitlements });
};
