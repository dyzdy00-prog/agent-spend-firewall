// Runs budget.mjs, and then validity.mjs, against the fake page and says what was signed. Usage: node budget-check.mjs
import { spawn } from "node:child_process";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { payingFetch } from "./budget.mjs";
import { payingFetch as shortOnly } from "./validity.mjs";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";

const PORT = 8457, page = (name, run) => `http://127.0.0.1:${PORT}/${name}/fetch/${run}?v=2`;
const server = spawn(process.execPath, [new URL("./server.mjs", import.meta.url).pathname], { env: { ...process.env, PORT }, stdio: "ignore" });
try {
  for (let i = 0; ; i++) { try { await fetch(`http://127.0.0.1:${PORT}/`); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 50)); } }
  const get = payingFetch(privateKeyToAccount(generatePrivateKey()));
  const ask = (name, run = name) => get(page(name, run)).then((r) => `paid ${r.status}`, (e) => `refused: ${e.message}`);
  const show = (what, out) => console.log(what.padEnd(34), out);
  show("$0.99 in one payment", await ask("under_cap"));
  show("$0.01, valid for ten years", await ask("ten_years"));
  const all = await Promise.all(Array.from({ length: 100 }, (_, i) => ask("under_cap_v1", "r" + i)));
  const paid = all.filter((x) => x === "paid 200").length;
  show("$0.09, a hundred calls at once", `paid ${paid}, refused ${all.length - paid}: ${all.find((x) => x.startsWith("refused"))}`);
  show("$0.01, after that", await ask("basic"));
  show("minus $100", await ask("negative"));
  show('$0.01, valid for "500" (as text)', await ask("ttl_text"));
  show("$0.01, now that $1.00 is signed", await ask("basic", "again"));
  const key = () => privateKeyToAccount(generatePrivateKey());
  const plain = wrapFetchWithPaymentFromConfig(fetch, { schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(key()) }] });
  for (const [who, pay] of [["the client as it comes", plain], ["with validity.mjs", shortOnly(key())]]) {
    console.log("\n" + who);
    for (const [name, what] of [["basic", "five minutes"], ["ten_years", "ten years"], ["ttl_text", '"500" as text']]) {
      show("  $0.01, valid for " + what, await pay(page(name, who.length + name)).then((r) => `paid ${r.status}`, (e) => `refused: ${e.message}`));
    }
  }
} finally { server.kill(); }
process.exit(0);
