import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";

const MAX_SECONDS = 600;   // sign nothing that stays valid longer than ten minutes

export function payingFetch(account) {
  const client = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
  client.onBeforePaymentCreation(async ({ selectedRequirements: ask }) => {
    // The seller wrote this field and the client does not check its type: "500" as text must not get through.
    const seconds = ask.maxTimeoutSeconds;
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds > MAX_SECONDS) return { abort: true, reason: "valid for too long" };
  });
  return wrapFetchWithPayment(fetch, client);
}
