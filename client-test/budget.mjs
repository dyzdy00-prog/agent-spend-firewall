import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";

const DAY = 24 * 60 * 60 * 1000;
const BUDGET = 1_000_000n;    // $1.00 in any 24 hours; USDC has six decimals
const MAX_SECONDS = 600;      // refuse a signature that would stay valid longer than ten minutes
const signed = [];            // in memory: a restart forgets it, and a second process does not see it

export function payingFetch(account) {
  const client = new x402Client()
    .register("eip155:8453", new ExactEvmScheme(account))
    .setSpendControls({ maxAmountPerPayment: "$0.10" });
  client.onBeforePaymentCreation(async ({ selectedRequirements: ask }) => {
    // The seller wrote these fields and the client does not check their types: "500" or -100000000 must not get through.
    const seconds = ask.maxTimeoutSeconds;
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds > MAX_SECONDS) return { abort: true, reason: "valid for too long" };
    if (typeof ask.amount !== "string" || !/^\d+$/.test(ask.amount)) return { abort: true, reason: "not an amount" };
    const now = Date.now(), amount = BigInt(ask.amount);
    const total = signed.filter((p) => now - p.at < DAY).reduce((sum, p) => sum + p.amount, 0n);
    if (total + amount > BUDGET) return { abort: true, reason: "over the budget for 24 hours" };
    signed.push({ at: now, amount });   // counted before it is signed, so parallel calls cannot slip past
  });
  return wrapFetchWithPayment(fetch, client);
}
