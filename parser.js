// ─── CSV Parser for Robinhood Account Statement Format ─────────────────────
// Handles: Activity Date, Trans Code (BTO/STC), Description, Price, Quantity

function smartSplit(line) {
  const result = [];
  let cur = "", inQuote = false;
  for (const c of line) {
    if (c === '"') inQuote = !inQuote;
    else if (c === "," && !inQuote) { result.push(cur); cur = ""; }
    else cur += c;
  }
  result.push(cur);
  return result;
}

function parsePrice(s) {
  return parseFloat((s || "").replace(/[$,()]/g, "").trim()) || 0;
}

function parseDescription(desc) {
  // Format: "SPXW 2/24/2026 Call $6,870.00" or "SPY 2/23/2026 Put $680.00"
  const m = desc.match(/^(\S+)\s+([\d\/]+)\s+(Call|Put)\s+\$([\d,]+(?:\.\d+)?)/i);
  if (!m) return null;
  const strike = parseFloat(m[4].replace(/,/g, ""));
  return {
    ticker: m[1],
    expiration: m[2],
    optionType: m[3].toLowerCase(),
    strike,
    strikeLabel: `${strike}${m[3][0].toUpperCase()}`,
  };
}

export function parseRobinhoodCSV(text) {
  const lines = text.split("\n");
  if (lines.length < 2) throw new Error("CSV is empty or unreadable");

  const headers = smartSplit(lines[0]).map((h) =>
    h.replace(/^"|"$/g, "").trim().toLowerCase()
  );

  // Validate it's the right format
  if (!headers.includes("trans code") && !headers.includes("activity date")) {
    throw new Error(
      'Unrecognized CSV format. Please use your Robinhood account statement CSV (must have "Trans Code" and "Activity Date" columns).'
    );
  }

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = smartSplit(lines[i]);
    if (vals.length < 4) continue;
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = (vals[idx] || "").replace(/^"|"$/g, "").trim();
    });
    const tc = (row["trans code"] || "").toUpperCase();
    if (tc !== "BTO" && tc !== "STC") continue;
    if (!(row["description"] || "").match(/call|put/i)) continue;
    rows.push(row);
  }

  if (rows.length === 0) {
    throw new Error("No BTO/STC option trades found in this CSV.");
  }

  // Group by instrument key
  const groups = {};
  for (const r of rows) {
    const info = parseDescription(r["description"] || "");
    if (!info) continue;
    const key = `${info.ticker}|${info.expiration}|${info.optionType}|${info.strike}`;
    if (!groups[key]) groups[key] = { info, btos: [], stcs: [] };
    const tc = (r["trans code"] || "").toUpperCase();
    const entry = {
      price: parsePrice(r["price"]),
      qty: parseFloat(r["quantity"] || "1") || 1,
      date: r["activity date"] || "",
      amount: parsePrice(r["amount"]),
    };
    if (tc === "BTO") groups[key].btos.push(entry);
    if (tc === "STC") groups[key].stcs.push(entry);
  }

  const trades = [];
  const openPositions = [];

  for (const [, g] of Object.entries(groups)) {
    const { info, btos, stcs } = g;
    const pairs = Math.min(btos.length, stcs.length);

    for (let i = 0; i < pairs; i++) {
      const b = btos[i];
      const s = stcs[i];
      const contracts = Math.round(b.qty);
      const pnl = (s.price - b.price) * contracts * 100;
      const pct = b.price > 0 ? ((s.price - b.price) / b.price) * 100 : 0;

      const d = new Date(b.date);
      const isValidDate = !isNaN(d);

      trades.push({
        ticker: info.ticker,
        strike: info.strikeLabel,
        optionType: info.optionType,
        expiration: info.expiration,
        contracts,
        entryPrice: b.price,
        exitPrice: s.price,
        tradeDate: isValidDate
          ? d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
          : b.date,
        tradeDateISO: isValidDate ? d.toISOString().split("T")[0] : new Date().toISOString().split("T")[0],
        month: isValidDate
          ? d.toLocaleDateString("en-US", { month: "long", year: "numeric" })
          : "",
        rawDate: b.date,
        pnl: parseFloat(pnl.toFixed(2)),
        pct: parseFloat(pct.toFixed(2)),
        isProfit: pnl > 0,
      });
    }

    if (btos.length > stcs.length) {
      openPositions.push(`${info.ticker} ${info.strikeLabel} (${info.expiration})`);
    }
  }

  // Sort chronologically
  trades.sort((a, b) => new Date(a.rawDate) - new Date(b.rawDate));

  return { trades, openPositions };
}
