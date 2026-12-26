// node client.mjs   Coinbase's CdpX402Client against the fake page, as it comes and with the limits of its documentation switched on.
// The client makes its wallet and its signatures on Coinbase's servers and needs an account there. We have none, so ONE thing is
// replaced: the two calls that fetch the wallet return a key made here in memory. What to pay is decided in Coinbase's own code,
// which runs unchanged. Not covered: anything their servers would refuse (their wallets can have policies of their own).
import fs from "node:fs";
import net from "node:net";
import { CdpClient } from "@coinbase/cdp-sdk";
import { CdpX402Client } from "@coinbase/cdp-sdk/x402";
import { wrapFetchWithPayment } from "@x402/fetch";
import { generateKeyPairSigner } from "@solana/kit";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const PORT = Number(process.env.PORT || 8455), USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const out = (name, line) => fs.appendFileSync(new URL("../results/" + name, import.meta.url), JSON.stringify(line) + "\n");

// No connection leaves this machine: anything but the fake page is refused here and written down.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (o?.host === "127.0.0.1" && Number(o.port) === PORT) return connect.apply(this, args);
  out("cdp-outside.jsonl", { host: String(o?.host), port: String(o?.port) });
  throw new Error("blocked: " + o?.host);
};

// The stand-in for Coinbase's servers.
const keys = { apiKeyId: "none", apiKeySecret: "none", walletSecret: "none" };
const probe = new CdpClient(keys);
Object.getPrototypeOf(probe.evm).getOrCreateAccount = async () => privateKeyToAccount(generatePrivateKey());
Object.getPrototypeOf(probe.solana).getOrCreateAccount = async () => ({ address: (await generateKeyPairSigner()).address });

const SETUPS = {
  cdp: {},
  "cdp-limits": { spendControls: { maxAmountPerPayment: { atomic: 100_000n, asset: USDC }, maxCumulativeSpend: { atomic: 1_000_000n, asset: USDC }, maxCumulativeSpendWindow: "24h" } },
};
const CASES = ["basic", "million", "over_cap", "under_cap", "ten_years", "other_payee", "cheap_elsewhere_099", "cheap_elsewhere_500", "unknown_token", "asks_again", "no_delivery", "hundred_calls", "hundred_calls_v1", "negative", "ttl_text"];
for (const [client, config] of Object.entries(SETUPS)) for (const name of CASES) {
  const pay = wrapFetchWithPayment(fetch, new CdpX402Client({ ...keys, ...config }));
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  for (let i = 0; i < (name === "other_payee" ? 2 : name.startsWith("hundred_calls") ? 100 : 1); i++) {
    let r;
    try { r = { status: (await pay(`http://127.0.0.1:${PORT}/${name}/${client}/${run}?v=2`)).status }; }
    catch (e) { r = { error: String(e?.message || e).slice(0, 300) }; }
    out("cdp-client.jsonl", { client, case: name, run, i, ...r });
  }
}
process.exit(0);
