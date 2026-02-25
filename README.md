# 📊 TradeLog — Notion Proxy Server

Two ways to use:

---

## Option A — Manual trade entry (with Claude artifact)

1. Fill in `.env` with your Notion keys
2. Run the proxy:
```bash
npm start
```
3. Open the Claude artifact in your project
4. Paste/upload chart, fill trade details, hit submit
5. Trade + AI debrief appears in Notion automatically

---

## Option B — CSV auto-import

Drop a Robinhood CSV into `watch-folder/` → all trades push to Notion.

---

## Setup

```bash
cp .env.example .env   # fill in your keys
npm install
npm start              # keep this running while you trade
```

## .env keys needed

| Key | Where |
|-----|-------|
| `NOTION_API_KEY` | notion.so/profile/integrations → your integration → Secret |
| `NOTION_DATABASE_ID` | From your database URL: notion.so/[THIS_PART]?v=... |

## Ports
- Proxy server: `http://localhost:3001`
- Health check: `http://localhost:3001/health`
