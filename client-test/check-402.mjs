// node check-402.mjs   Asks the client installed here about every answer in test/fixtures/402-answers.mjs and compares with docs/check-402/check.js.
import fs from "node:fs";
import vm from "node:vm";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { answers, compare, realClient } from "../test/fixtures/402-answers.mjs";

const box = { atob, TextDecoder, Uint8Array, BigInt };
vm.runInNewContext(fs.readFileSync(new URL("../docs/check-402/check.js", import.meta.url), "utf8"), box);
const scheme = new ExactEvmScheme(privateKeyToAccount(generatePrivateKey()));   // made in memory, holds nothing
let wrong = 0, signed = 0;
for (const [name, answer] of answers) {
  const now = Math.floor(Date.now() / 1000), real = await realClient({ x402Client, wrapFetchWithPayment }, scheme, answer), d = compare(box.Check402, answer, real, now);
  if (real.got) signed++;
  if (d) { wrong++; console.log(`${name}: ${d}`); }
}
let tokens = 0;
for (const [network, rows] of Object.entries(box.Check402.KNOWN)) for (const [asset, symbol, decimals] of rows) {
  const a = scheme.findDefaultAsset(asset, network); tokens++;
  if (a?.symbol !== symbol || a?.decimals !== decimals) { wrong++; console.log(`${network} ${asset}: ${symbol} ${decimals} on the page, ${JSON.stringify(a)} in the client`); }
}
const version = JSON.parse(fs.readFileSync(new URL("./node_modules/@x402/fetch/package.json", import.meta.url), "utf8")).version;
console.log(`@x402/fetch ${version}: ${answers.length} answers, ${signed} signed; ${tokens} known tokens; ${wrong} differences`);
process.exit(wrong ? 1 : 0);
