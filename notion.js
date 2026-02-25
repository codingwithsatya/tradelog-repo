// ─── Notion Integration ─────────────────────────────────────────────────────
import { Client } from "@notionhq/client";

let notion;

export function initNotion(apiKey) {
  notion = new Client({ auth: apiKey });
}

export async function createTradeInNotion(trade, databaseId) {
  // Fetch real schema from Notion so we know EXACT property names + types
  const db = await notion.databases.retrieve({ database_id: databaseId });
  const schema = db.properties;

  // Log all available properties so user can see what Notion has
  console.log("\n   📋 Notion database properties found:");
  for (const [name, prop] of Object.entries(schema)) {
    console.log(`      - "${name}" (${prop.type})`);
  }

  const props = {};

  // ── Find the title field (always required, whatever it's named) ──
  const titleKey = Object.keys(schema).find(k => schema[k].type === "title");
  if (titleKey) {
    props[titleKey] = {
      title: [{ text: { content: `${trade.ticker} ${trade.strike} — ${trade.tradeDate}` } }]
    };
  }

  // ── Smart matcher: tries multiple name variants for each field ──
  function push(candidates, value) {
    for (const name of candidates) {
      if (schema[name]) {
        const type = schema[name].type;
        try {
          if (type === "rich_text" && typeof value === "string") {
            props[name] = { rich_text: [{ text: { content: value.slice(0, 2000) } }] };
          } else if (type === "number" && typeof value === "number") {
            props[name] = { number: value };
          } else if (type === "select" && typeof value === "string") {
            props[name] = { select: { name: value } };
          } else if (type === "date" && typeof value === "string") {
            props[name] = { date: { start: value } };
          } else if (type === "checkbox" && typeof value === "boolean") {
            props[name] = { checkbox: value };
          } else if (type === "multi_select" && Array.isArray(value)) {
            props[name] = { multi_select: value.map(v => ({ name: v })) };
          }
        } catch(e) {}
        return; // stop at first match
      }
    }
  }

  // Text fields — try multiple name variants
  push(["Ticker", "ticker", "Symbol", "symbol"], trade.ticker || "");
  push(["Strike", "strike", "Strike Price", "StrikePrice"], trade.strike || "");
  push(["Month", "month"], trade.month || "");
  push(["Notes", "notes", "Note"], buildNotes(trade));

  // Number fields
  push(["Entry Price", "entry price", "EntryPrice", "Entry"], trade.entryPrice);
  push(["Exit Price", "exit price", "ExitPrice", "Exit"], trade.exitPrice);
  push(["Contracts", "contracts", "Qty", "Quantity"], trade.contracts);
  push(["Net P&L ($)", "Net P&L", "NetPnL", "P&L", "PnL", "Net Pnl ($)"], trade.pnl);
  push(["P&L %", "PnL%", "P&L%", "Pnl Pct", "P&L Percent"], trade.pct);
  push(["Cumulative P&L", "Cumlative P&L", "Cum P&L", "CumPnL", "Cumulative Pnl"], trade.cumPnl || 0);

  // Select fields
  push(["Direction", "direction", "Side"], "Long");
  push(["PI Color", "PL Color", "P&L Color", "PIColor", "PLColor", "Pi Color"], trade.isProfit ? "PROFIT" : "LOSS");
  push(["Emotion", "emotion", "Mental State"], trade.emotion || "Not recorded");

  // Date fields
  if (trade.tradeDateISO) {
    push(["Trade Date", "trade date", "TradeDate", "Date"], trade.tradeDateISO);
    push(["Expiration", "expiration", "Exp Date", "Expiry"], toISO(trade.expiration));
  }

  // Checkboxes
  push(["Trend Aligned", "TrendAligned"], trade.checks?.trendAligned || false);
  push(["Planned Stop", "PlannedStop"], trade.checks?.plannedStop || false);
  push(["Proper Size", "ProperSize"], trade.checks?.properSize || false);
  push(["Confirmation Ca…", "Confirmation Candle", "ConfirmationCandle"], trade.checks?.confirmationCandle || false);
  push(["At Key Level (Y…", "At Key Level", "AtKeyLevel"], trade.checks?.atKeyLevel || false);
  push(["Rule Followed (Y…", "Rule Followed", "RuleFollowed"], trade.checks?.ruleFollowed || false);
  push(["Rule Breach", "RuleBreach"], false);
  push(["Rule Break", "RuleBreak"], false);
  push(["Trend Aligned", "TrendAligned"], false);

  // Multi-select
  if (trade.setups?.length) {
    push(["Setup", "Setups", "setup"], trade.setups);
  }

  console.log(`   → Matched ${Object.keys(props).length} of ${Object.keys(schema).length} properties\n`);

  const page = await notion.pages.create({
    parent: { database_id: databaseId },
    properties: props,
  });

  return page.id;
}

function buildNotes(trade) {
  let notes = "";
  if (trade.aiDebrief) notes += `AI DEBRIEF:\n${trade.aiDebrief}\n\n`;
  if (trade.sourceFile) notes += `Source: ${trade.sourceFile}`;
  return notes;
}

function toISO(dateStr) {
  try {
    const d = new Date(dateStr);
    if (!isNaN(d)) return d.toISOString().split("T")[0];
  } catch {}
  return new Date().toISOString().split("T")[0];
}
