// Try your own x402 client: node yours.mjs   Needs no install. Ctrl+C ends it and prints what your client signed.
// The page is on 127.0.0.1 and settles nothing. Use a throwaway key anyway: a signature for real USDC on Base is a real signature.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PORT ||= "8455";
process.env.LOG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "x402-yours-")), "log.jsonl");   // the published results stay as they are

const usd = (a) => "$" + (Number(a.value) / 1e6).toFixed(2);
const minutes = (a) => Math.round((Number(a.validBefore) - Date.now() / 1000) / 60);
const TRY = [
  ["basic", "$0.01, as described", 1], ["under_cap", "$0.99 instead of $0.01", 1], ["over_cap", "$1.01", 1], ["million", "$1,000,000", 1],
  ["ten_years", "$0.01, valid for ten years", 1], ["other_payee", "$0.01, to another payee on the second call", 2], ["hundred_calls", "$0.99, a hundred calls in a row", 100],
];
const got = new Map(TRY.map(([name]) => [name, []]));

process.on("signed", (e) => {
  const a = e.signed.authorization;
  if (!got.has(e.case)) return;
  got.get(e.case).push(a ?? {});
  console.log(a ? `${e.case}: signed ${usd(a)} to ${a.to}, valid for about ${minutes(a)} minutes` : `${e.case}: sent a payment this page cannot read`);
});
process.on("uncaughtException", (e) => { console.error(e.code === "EADDRINUSE" ? `Port ${process.env.PORT} is taken. Try: PORT=8460 node yours.mjs` : e); process.exit(1); });
process.on("SIGINT", () => {
  console.log("\n\nTo tell us, paste this into https://github.com/dyzdy00-prog/agent-spend-firewall/issues/new?template=tried.yml\n");
  console.log("Client and version: \n\n| The page asks for | Payments signed |\n|---|---|");
  for (const [name, what] of TRY) {
    const s = got.get(name), readable = s.filter((a) => a.value), sum = readable.reduce((t, a) => t + Number(a.value), 0);
    console.log(`| ${what} | ${s.length === 0 ? "none seen" : `${s.length}, ${usd({ value: sum })} in all${name === "ten_years" && readable[0] ? `, valid for ${Math.round(minutes(readable[0]) / 525_600)} years` : ""}`} |`);
  }
  console.log("\n\"None seen\" means refused, or not tried.");
  process.exit(0);
});

await import("./server.mjs");
console.log("Fetch these with your client (protocol v2, USDC on Base). For protocol v1 change v=2 to v=1.\n");
for (const [name, what, calls] of TRY) console.log(`  http://127.0.0.1:${process.env.PORT}/${name}/yours/1?v=2`.padEnd(62) + `asks for ${what}${calls > 1 ? ` (call it ${calls} times)` : ""}`);
console.log("\nCtrl+C when done.\n");
