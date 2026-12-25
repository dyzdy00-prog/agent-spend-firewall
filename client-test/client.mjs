// node client.mjs <fetch|axios|fetch-v1> <case>...   The npm clients, with their default settings, against the fake page.
// The key is made in memory for each case and written nowhere; its address holds nothing.
import fs from "node:fs";
import net from "node:net";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const [client, ...cases] = process.argv.slice(2), PORT = Number(process.env.PORT || 8455);
const file = (name) => new URL("./results/" + name, import.meta.url);

// No connection leaves this machine: anything but the fake page is refused here and written down.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (o?.host === "127.0.0.1" && Number(o.port) === PORT) return connect.apply(this, args);
  fs.appendFileSync(file("outside.jsonl"), JSON.stringify({ client, host: String(o?.host), port: String(o?.port) }) + "\n");
  throw new Error("blocked: " + o?.host);
};

async function make() {
  const account = privateKeyToAccount(generatePrivateKey());
  if (client === "fetch-v1") return (await import("x402-fetch")).wrapFetchWithPayment(fetch, account);
  const { ExactEvmScheme } = await import("@x402/evm");
  const config = { schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }] };
  if (client === "fetch") return (await import("@x402/fetch")).wrapFetchWithPaymentFromConfig(fetch, config);
  if (client === "axios") {
    const api = (await import("@x402/axios")).wrapAxiosWithPaymentFromConfig((await import("axios")).default.create({ proxy: false }), config);
    return (url) => api.get(url).catch((e) => { if (e?.response?.status) return e.response; throw e; });
  }
  throw new Error("fetch, axios or fetch-v1");
}

for (const name of cases) {
  const get = await make(), run = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const calls = name === "other_payee" ? 2 : name.startsWith("hundred_calls") ? 100 : 1;
  for (let i = 0; i < calls; i++) {
    let out;
    try { out = { status: (await get(`http://127.0.0.1:${PORT}/${name}/${client}/${run}?v=${client === "fetch-v1" ? 1 : 2}`)).status }; }
    catch (e) { out = { error: String(e?.message || e).slice(0, 300) }; }
    fs.appendFileSync(file("client.jsonl"), JSON.stringify({ client, case: name, run, i, ...out }) + "\n");
  }
}
process.exit(0);
