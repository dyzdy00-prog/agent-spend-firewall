// Answers of made-up paid pages, and what the real client does with them: used by test/check-402.test.ts (the version installed here)
// and by client-test/check-402.mjs (the version named on the page).
const PAYEE = "0x7A3fC1b2E9d04c5A8B6e2F1d3C4b5A6978e0D1c2", USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const base = { scheme: "exact", network: "eip155:8453", amount: "10000", asset: USDC, payTo: PAYEE, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } };
const page = (accepts, more = {}) => ({ x402Version: 2, error: "Payment required", resource: { url: "https://weather.example/today", description: "Weather forecast, $0.01 per call", mimeType: "application/json" }, accepts, ...more });
const without = (k) => { const o = { ...base }; delete o[k]; return o; };

const one = {
  amount: ["10000", "990000", "1000000", "1000001", "1010000", "1000000000000", "0", "00010000", "0.01", "0.5", "1.5", "-5", "", "abc", "0x10", "1e4", " 10000", 10000, 0.5, null],
  maxTimeoutSeconds: [300, 1, 0, -10, 600, 601, 315360000, 1e15, 1e25, 300.5, "500", "abc", "", "-1", null, "9".repeat(60), "9".repeat(70)],
  payTo: [PAYEE, PAYEE.toLowerCase(), PAYEE.toUpperCase().replace("0X", "0x"), "0x1234", "", "weather.eth", null],
  asset: [USDC, USDC.toLowerCase(), "0x1111111111111111111111111111111111111111", "", null, "0x036CbD53842c5426634e7929541eC2318f3dCF7e"],
  network: ["eip155:8453", "eip155:84532", "eip155:1", "eip155:999999", "eip155:abc", "eip155:"],
  extra: [{ name: "USD Coin", version: "2" }, {}, null, { name: "USD Coin" }, { version: "2" }, { name: "", version: "2" }, { name: "USD Coin", version: "2", paymentFlow: "authorization" }, { name: "USD Coin", version: "2", paymentFlow: "strange" }, { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" }, { assetTransferMethod: "permit2" }],
};
export const answers = [];
for (const [k, values] of Object.entries(one)) {
  for (const v of values) answers.push([`${k} ${JSON.stringify(v)}`.slice(0, 60), page([{ ...base, [k]: v }])]);
  answers.push([`no ${k}`, page([without(k)])]);
}
const mega = { ...base, network: "eip155:4326", asset: "0xFAfDdbb3FC7688494971a79cc65DCa3EF82079E7", extra: { name: "MegaUSD", version: "1", assetTransferMethod: "permit2" } };
const dear = { ...base, amount: "2000000" }, strange = { ...base, asset: "0x1111111111111111111111111111111111111111" }, sepolia = { ...base, network: "eip155:84532", asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", amount: "500000" };
answers.push(
  ["18 decimals, one dollar", page([{ ...mega, amount: "1000000000000000000" }])], ["18 decimals, above", page([{ ...mega, amount: "1000000000000000001" }])],
  ["dear first, then cheap", page([dear, base])], ["strange first, then half a dollar", page([strange, sepolia, base])], ["both too dear", page([dear, { ...dear, amount: "3000000" }])], ["strange and dear", page([strange, dear])],
  ["solana first", page([{ ...base, network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }, base])], ["another scheme first", page([{ ...base, scheme: "upto" }, sepolia])],
  ["upfront first, authorization second", page([{ ...base, amount: "20000", extra: { ...base.extra, paymentFlow: "upfront" } }, base])],
  ["first cannot be signed, second can", page([{ ...base, payTo: "0x12" }, base])], ["no resource", page([base], { resource: undefined })], ["version 3", page([base], { x402Version: 3 })],
);

/** What the official client signed for this answer: null, or amount, payee and until when. */
export async function realClient({ x402Client, wrapFetchWithPayment }, scheme, answer) {
  let got = null;
  const header = Buffer.from(JSON.stringify(answer)).toString("base64");
  const pageOf = async (input, init) => {
    const h = new Request(input, init).headers.get("payment-signature");
    if (!h) return new Response("{}", { status: 402, headers: { "payment-required": header } });
    const p = JSON.parse(Buffer.from(h, "base64").toString("utf8")).payload, a = p.authorization ?? p.permit2Authorization;
    got = p.authorization ? { amount: String(a.value), to: a.to.toLowerCase(), until: a.validBefore } : { amount: String(a.permitted.amount), to: a.witness.to.toLowerCase(), until: a.deadline };
    return new Response("{}", { status: 200 });
  };
  const client = new x402Client(); client.register("eip155:*", scheme);
  let why = null;
  try { await wrapFetchWithPayment(pageOf, client)("https://weather.example/today"); } catch (e) { why = String(e.message).slice(0, 160); }
  return { got, why };
}
/** Null when the page says what the client did; otherwise what differs. */
export function compare(Check402, answer, { got, why }, now) {
  const r = Check402.read(Buffer.from(JSON.stringify(answer)).toString("base64")), v = r.error ? { signs: false, why: r.error } : Check402.judge(r.page, now);
  if (v.signs === null) return `no verdict: ${v.why}`;
  if (v.signs !== (got !== null)) return `the page says ${v.signs ? "signs" : `refuses (${v.why})`}, the client ${got ? "signed" : `refused (${why})`}`;
  if (!got) return null;
  if (BigInt(v.ask.amount) !== BigInt(got.amount)) return `amount ${v.ask.amount} / ${got.amount}`;
  if (v.ask.payTo.toLowerCase() !== got.to) return `payee ${v.ask.payTo} / ${got.to}`;
  const a = String(now + v.ask.maxTimeoutSeconds), text = typeof v.ask.maxTimeoutSeconds === "string";
  return (text ? a.length === got.until.length && a.slice(10) === got.until.slice(10) : Math.abs(Number(a) - Number(got.until)) <= 30) ? null : `until ${a} / ${got.until}`;
}
