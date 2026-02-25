// ─── TradeLog Backend ───────────────────────────────────────────────────────
// Drop a Robinhood CSV into ./watch-folder
// → Parses all BTO/STC pairs
// → Gets Claude AI debrief for each trade
// → Creates Notion entries automatically

import "dotenv/config";
import fs from "fs";
import path from "path";
import { readFile, rename, mkdir } from "fs/promises";
import chokidar from "chokidar";
import Anthropic from "@anthropic-ai/sdk";
import { parseRobinhoodCSV } from "./parser.js";
import { initNotion, createTradeInNotion } from "./notion.js";

// ── Validate env vars ──────────────────────────────────────────────────────
const required = ["ANTHROPIC_API_KEY", "NOTION_API_KEY", "NOTION_DATABASE_ID"];
for (const key of required) {
  if (!process.env[key] || process.env[key].startsWith("your_")) {
    console.error(`❌ Missing ${key} in .env file`);
    console.error(`   Copy .env.example → .env and fill in your keys`);
    process.exit(1);
  }
}

// ── Init clients ───────────────────────────────────────────────────────────
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
initNotion(process.env.NOTION_API_KEY);

const WATCH_DIR = path.resolve(process.env.WATCH_FOLDER || "./watch-folder");
const PROCESSED_DIR = path.resolve(process.env.PROCESSED_FOLDER || "./processed");

// Ensure folders exist
await mkdir(WATCH_DIR, { recursive: true });
await mkdir(PROCESSED_DIR, { recursive: true });

// ── Logging helper ─────────────────────────────────────────────────────────
function log(emoji, msg) {
  const time = new Date().toLocaleTimeString();
  console.log(`[${time}] ${emoji}  ${msg}`);
}

// ── AI Debrief ─────────────────────────────────────────────────────────────
async function getAIDebrief(trade) {
  const checkedRules = Object.entries(trade.checks || {})
    .map(([k, v]) => `${v ? "✓" : "✗"} ${k}`)
    .join(", ");

  const message = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 600,
    messages: [
      {
        role: "user",
        content: `You are a sharp trading coach. Be direct and specific. Under 200 words total.

TRADE: ${trade.ticker} ${trade.strike} ${trade.optionType?.toUpperCase() || ""}
Entry $${trade.entryPrice} → Exit $${trade.exitPrice} | ${trade.contracts} contract(s)
P&L: ${trade.pnl >= 0 ? "+" : ""}$${trade.pnl.toFixed(2)} (${trade.pct.toFixed(1)}%)
Date: ${trade.tradeDate} | Expiry: ${trade.expiration}

Give:
1. **What went right** – 1-2 sentences
2. **What went wrong / to improve** – 1-2 sentences
3. **Process Score: X/10** – execution quality
4. **Mental Game: X/10** – discipline score
5. **Next trade focus:** – 1 specific actionable sentence

Be honest. No fluff.`,
      },
    ],
  });

  return message.content[0].text;
}

// ── Process one CSV file ───────────────────────────────────────────────────
async function processCSV(filePath) {
  const fileName = path.basename(filePath);
  log("📂", `New file detected: ${fileName}`);

  try {
    const text = await readFile(filePath, "utf-8");
    const { trades, openPositions } = parseRobinhoodCSV(text);

    log("✅", `Parsed ${trades.length} trade(s) from ${fileName}`);

    if (openPositions.length > 0) {
      log("⚠️ ", `Open positions skipped (no close yet): ${openPositions.join(", ")}`);
    }

    if (trades.length === 0) {
      log("⚠️ ", "No completed trades found. Moving to processed.");
      await moveToProcessed(filePath, fileName);
      return;
    }

    // Calculate cumulative P&L
    let cumPnl = 0;
    for (const trade of trades) {
      cumPnl += trade.pnl;
      trade.cumPnl = parseFloat(cumPnl.toFixed(2));
      trade.sourceFile = fileName;
    }

    // Process each trade
    let successCount = 0;
    for (let i = 0; i < trades.length; i++) {
      const trade = trades[i];
      const label = `${trade.ticker} ${trade.strike} (${trade.pnl >= 0 ? "+" : ""}$${trade.pnl.toFixed(2)})`;

      log("🤖", `[${i + 1}/${trades.length}] Getting AI debrief for ${label}...`);

      try {
        trade.aiDebrief = await getAIDebrief(trade);
        log("✨", `AI debrief done for ${label}`);
      } catch (err) {
        log("⚠️ ", `AI debrief failed for ${label}: ${err.message}`);
        trade.aiDebrief = null;
      }

      log("📝", `Creating Notion entry for ${label}...`);

      try {
        const pageId = await createTradeInNotion(trade, process.env.NOTION_DATABASE_ID);
        log("🔍", `Properties pushed successfully`);
        log("✅", `Notion entry created → ${pageId}`);
        successCount++;
      } catch (err) {
        log("❌", `Notion failed for ${label}: ${err.message}`);
      }

      // Small delay to respect rate limits
      if (i < trades.length - 1) await sleep(500);
    }

    // Summary
    const totalPnl = trades.reduce((s, t) => s + t.pnl, 0);
    const wins = trades.filter((t) => t.isProfit).length;
    console.log("\n" + "─".repeat(50));
    log("🏁", `Done! ${successCount}/${trades.length} trades pushed to Notion`);
    log("💰", `Day P&L: ${totalPnl >= 0 ? "+" : ""}$${totalPnl.toFixed(2)} | Win rate: ${wins}/${trades.length}`);
    console.log("─".repeat(50) + "\n");

    // Move file to processed
    await moveToProcessed(filePath, fileName);
  } catch (err) {
    log("❌", `Failed to process ${fileName}: ${err.message}`);
    // Move to processed with error suffix so it doesn't loop
    await moveToProcessed(filePath, `ERROR_${fileName}`);
  }
}

// ── Move file after processing ─────────────────────────────────────────────
async function moveToProcessed(filePath, fileName) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dest = path.join(PROCESSED_DIR, `${timestamp}_${fileName}`);
  await rename(filePath, dest);
  log("📁", `Moved to processed: ${path.basename(dest)}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Folder Watcher ─────────────────────────────────────────────────────────
const processing = new Set();

const watcher = chokidar.watch(WATCH_DIR, {
  ignored: /(^|[\/\\])\../, // ignore dotfiles
  persistent: true,
  awaitWriteFinish: { stabilityThreshold: 1000, pollInterval: 200 },
});

watcher.on("add", async (filePath) => {
  if (!filePath.endsWith(".csv")) return;
  if (processing.has(filePath)) return;

  processing.add(filePath);
  await processCSV(filePath);
  processing.delete(filePath);
});

// ── Startup ────────────────────────────────────────────────────────────────
console.log("\n" + "═".repeat(50));
console.log("  📊  TradeLog Backend — Started");
console.log("═".repeat(50));
log("👀", `Watching: ${WATCH_DIR}`);
log("📁", `Processed: ${PROCESSED_DIR}`);
log("🗄️ ", `Notion DB: ${process.env.NOTION_DATABASE_ID}`);
console.log("\n  Drop any Robinhood CSV into the watch folder\n");
