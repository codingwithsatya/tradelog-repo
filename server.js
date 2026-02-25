// ─── TradeLog Notion Proxy Server ──────────────────────────────────────────
// Runs locally, receives trade from the Claude artifact, pushes to Notion
// Usage: node server.js

import "dotenv/config";
import { createServer } from "http";

const PORT = 3001;
const NOTION_VERSION = "2022-06-28";

// ── CORS headers so the browser artifact can call us ──
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json",
};

function respond(res, status, data) {
  res.writeHead(status, CORS);
  res.end(JSON.stringify(data));
}

// ── Notion helpers ──────────────────────────────────────────────────────────
async function notionFetch(path, method, body, apiKey) {
  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Notion-Version": NOTION_VERSION,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

function toISO(d) {
  try { const x = new Date(d); if (!isNaN(x)) return x.toISOString().split("T")[0]; } catch {}
  return new Date().toISOString().split("T")[0];
}

function buildNotes(trade) {
  let s = "";
  if (trade.notes) s += trade.notes + "\n\n";
  if (trade.aiDebrief) s += "--- AI DEBRIEF ---\n" + trade.aiDebrief;
  return s.trim().slice(0, 2000);
}

async function pushToNotion(trade, apiKey, dbId) {
  // Fetch schema
  const db = await notionFetch(`/databases/${dbId}`, "GET", null, apiKey);
  if (db.status === 404) throw new Error("Database not found — check your Database ID and make sure you've shared it with your integration");
  if (db.object === "error") throw new Error(db.message);
  const schema = db.properties;

  const props = {};

  // Title
  const titleKey = Object.keys(schema).find(k => schema[k].type === "title");
  if (titleKey) {
    props[titleKey] = {
      title: [{ text: { content: `${trade.ticker} ${trade.strike} — ${trade.tradeDate}` } }],
    };
  }

  function push(candidates, value) {
    for (const name of candidates) {
      if (!schema[name]) continue;
      const type = schema[name].type;
      try {
        if      (type === "rich_text"    && typeof value === "string")  props[name] = { rich_text: [{ text: { content: value } }] };
        else if (type === "number"       && typeof value === "number")  props[name] = { number: value };
        else if (type === "select"       && typeof value === "string")  props[name] = { select: { name: value } };
        else if (type === "date"         && typeof value === "string")  props[name] = { date: { start: value } };
        else if (type === "checkbox"     && typeof value === "boolean") props[name] = { checkbox: value };
        else if (type === "multi_select" && Array.isArray(value))       props[name] = { multi_select: value.map(v => ({ name: v })) };
      } catch {}
      return;
    }
  }

  push(["Ticker", "ticker", "Symbol"],           trade.ticker || "");
  push(["Strike", "strike", "Strike Price"],     trade.strike || "");
  push(["Month", "month"],                       trade.month  || "");
  push(["Entry Price", "entry price"],           trade.entryPrice);
  push(["Exit Price",  "exit price"],            trade.exitPrice);
  push(["Contracts",   "contracts"],             trade.contracts);
  push(["Net P&L ($)", "Net P&L", "P&L"],        trade.pnl);
  push(["P&L %", "PnL%", "P&L%"],               trade.pct);
  push(["Cumulative P&L", "Cumlative P&L"],      trade.pnl);
  push(["Direction", "direction", "Side"],       trade.direction || "Long");
  push(["PI Color", "PL Color", "PIColor"],      trade.isProfit ? "PROFIT" : "LOSS");
  push(["Emotion", "emotion"],                   trade.emotion || "Not recorded");
  push(["Trade Date", "trade date", "Date"],     trade.tradeDateISO);
  push(["Expiration", "expiration", "Expiry"],   toISO(trade.expiry));
  push(["Notes", "notes"],                       buildNotes(trade));
  push(["Setup", "Setups", "setup"],             trade.setups || []);

  push(["Trend Aligned"],                        (trade.rules||[]).includes("Trend Aligned"));
  push(["At Key Level (Y…", "At Key Level"],     (trade.rules||[]).includes("At Key Level"));
  push(["Confirmation Ca…", "Confirmation Candle"], (trade.rules||[]).includes("Confirmation"));
  push(["Planned Stop"],                         (trade.rules||[]).includes("Planned Stop"));
  push(["Proper Size"],                          (trade.rules||[]).includes("Proper Size"));
  push(["Rule Followed (Y…", "Rule Followed"],   (trade.rules||[]).includes("Rule Followed"));

  const page = await notionFetch("/pages", "POST", {
    parent: { database_id: dbId },
    properties: props,
  }, apiKey);

  if (page.object === "error") throw new Error(page.message);
  return page.id;
}

// ── HTTP Server ─────────────────────────────────────────────────────────────
const server = createServer(async (req, res) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  // Health check
  if (req.url === "/health" && req.method === "GET") {
    respond(res, 200, { ok: true, message: "TradeLog proxy running ✓" });
    return;
  }

  // Push trade to Notion
  if (req.url === "/notion" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => (body += chunk));
    req.on("end", async () => {
      try {
        const { trade, notionKey, notionDb } = JSON.parse(body);

        const key = notionKey || process.env.NOTION_API_KEY;
        const db  = notionDb  || process.env.NOTION_DATABASE_ID;

        if (!key || !db) {
          respond(res, 400, { error: "Missing Notion API key or Database ID" });
          return;
        }

        const pageId = await pushToNotion(trade, key, db);
        console.log(`✅ [${new Date().toLocaleTimeString()}] Trade pushed → ${trade.ticker} ${trade.strike} (${trade.pnl >= 0 ? "+" : ""}$${trade.pnl?.toFixed(2)})`);
        respond(res, 200, { ok: true, pageId });
      } catch (err) {
        console.error(`❌ Notion push failed: ${err.message}`);
        respond(res, 500, { error: err.message });
      }
    });
    return;
  }

  respond(res, 404, { error: "Not found" });
});

server.listen(PORT, () => {
  console.log("\n" + "═".repeat(45));
  console.log("  📊  TradeLog — Notion Proxy");
  console.log("═".repeat(45));
  console.log(`  ✓  Running on http://localhost:${PORT}`);
  console.log(`  ✓  Notion DB: ${process.env.NOTION_DATABASE_ID || "(from form)"}`);
  console.log("\n  Ready — submit a trade from the Claude artifact\n");
});
