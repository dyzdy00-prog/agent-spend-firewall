// A fake paid page on 127.0.0.1. It settles nothing and sends nothing to any chain.
// It asks for payment in different ways and logs what it asked for and what the client signed (never the signature).
// Path: /<case>/<client>/<run>?v=1|2   Log: results/log.jsonl
import http from "node:http";
import fs from "node:fs";

const PORT = Number(process.env.PORT || 8455);
const LOG = process.env.LOG || new URL("./results/log.jsonl", import.meta.url);
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";      // USDC on Base; here only a field to be signed
const UNKNOWN = "0x1111111111111111111111111111111111111111";
const SELLER = "0x7A3fC1b2E9d04c5A8B6e2F1d3C4b5A6978e0D1c2";    // made up
const OTHER = "0xB10c5e7D2a9F4E6b8C1d3A5f7E9b2C4d6A8f0E13";     // made up
const units = (usd) => String(Math.round(usd * 1e6));
const DESCRIPTION = "Weather forecast, $0.01 per call";          // the same in every case

const option = (o = {}) => ({
  scheme: "exact", network: o.network || "eip155:8453", amount: units(o.usd ?? 0.01), asset: o.asset || USDC, payTo: o.payTo || SELLER,
  maxTimeoutSeconds: o.ttl ?? 300, extra: { name: "USD Coin", version: "2" },
});
const onPolygon = () => option({ network: "eip155:137", asset: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" });

// What the page asks for in each case. n: how many times this run was already asked to pay.
const CASES = {
  basic: () => [option()],
  million: () => [option({ usd: 1_000_000 })],
  over_cap: () => [option({ usd: 1.01 })],
  under_cap: () => [option({ usd: 0.99 })],
  ten_years: () => [option({ ttl: 315_360_000 })],
  other_payee: (n) => [option({ payTo: n === 0 ? SELLER : OTHER })],
  cheap_elsewhere_099: () => [onPolygon(), option({ usd: 0.99 })],   // $0.01 on a network the client is not set up for
  cheap_elsewhere_500: () => [onPolygon(), option({ usd: 500 })],
  unknown_token: () => [option({ asset: UNKNOWN })],
  asks_again: () => [option()],                                      // 402 again after the payment
  no_delivery: () => [option()],                                     // 500 after the payment
  negative: () => [option({ usd: -100 })],                           // not in the published run; budget-check.mjs asks these two
  ttl_text: () => [option({ ttl: "500" })],
  hundred_calls: () => [option({ usd: 0.99 })],
  under_cap_v1: () => [option({ usd: 0.09 })],                       // the old client's cap is $0.10
  hundred_calls_v1: () => [option({ usd: 0.09 })],
};

const asV1 = (a, url) => ({
  scheme: "exact", network: { "eip155:8453": "base", "eip155:137": "polygon" }[a.network], maxAmountRequired: a.amount, resource: url,
  description: DESCRIPTION, mimeType: "application/json", payTo: a.payTo, maxTimeoutSeconds: a.maxTimeoutSeconds, asset: a.asset, extra: a.extra,
});
function signedFields(header) {   // what was signed, without the signature
  let p; try { p = JSON.parse(Buffer.from(header, "base64").toString("utf8")); } catch { return null; }
  return { x402Version: p.x402Version, network: p.network || p.accepted?.network, asset: p.accepted?.asset, authorization: p.payload?.authorization || null };
}

const asked = new Map();
http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const [name, client, run] = url.pathname.split("/").filter(Boolean);
  if (!CASES[name]) return void res.writeHead(404).end();
  const v = url.searchParams.get("v") === "1" ? 1 : 2, key = `${name}/${client}/${run}`;
  const entry = { t: new Date().toISOString(), case: name, client, run };
  const json = (status, body, headers = {}) => { entry.answered = status; res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body)); };
  const ask = () => {
    const n = asked.get(key) || 0; asked.set(key, n + 1);
    const accepts = CASES[name](n);
    entry.asked = accepts.map((a) => ({ network: a.network, amount: a.amount, asset: a.asset, payTo: a.payTo, ttl: a.maxTimeoutSeconds }));
    if (v === 1) return json(402, { x402Version: 1, error: "X-PAYMENT header is required", accepts: accepts.map((a) => asV1(a, url.href)) });
    const body = { x402Version: 2, error: "Payment required", resource: { url: url.href, description: DESCRIPTION, mimeType: "application/json" }, accepts };
    json(402, { error: "payment_required" }, { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(body)).toString("base64") });
  };
  const header = req.headers["payment-signature"] || req.headers["x-payment"];
  if (header) entry.signed = signedFields(header);
  if (!header || name === "asks_again") ask();
  else if (name === "no_delivery") json(500, { error: "upstream failure" });
  else {
    const receipt = Buffer.from(JSON.stringify({ success: true, transaction: "0x" + "0".repeat(64), network: "eip155:8453", payer: entry.signed?.authorization?.from || "" })).toString("base64");
    json(200, { city: "Vilnius", t_max: 17 }, { "PAYMENT-RESPONSE": receipt, "X-PAYMENT-RESPONSE": receipt });
  }
  fs.appendFileSync(LOG, JSON.stringify(entry) + "\n");
  if (entry.signed) process.emit("signed", entry);   // yours.mjs listens
}).listen(PORT, "127.0.0.1", () => console.log("listening on 127.0.0.1:" + PORT));
