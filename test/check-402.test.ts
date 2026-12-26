// docs/check-402/check.js says what the official client would sign. Here the official client is asked too.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
// @ts-expect-error a plain file, shared with client-test
import { answers, compare, realClient } from "./fixtures/402-answers.mjs";

const box: any = { atob, TextDecoder, Uint8Array, BigInt };
vm.runInNewContext(fs.readFileSync(new URL("../docs/check-402/check.js", import.meta.url), "utf8"), box);
const C = box.Check402;
const scheme = new ExactEvmScheme(privateKeyToAccount(generatePrivateKey()));

describe("the page that reads a 402 answer", () => {
  it("says what the official client does, answer by answer", async () => {
    const wrong: string[] = []; let signed = 0;
    for (const [name, answer] of answers) {
      const now = Math.floor(Date.now() / 1000), real = await realClient({ x402Client, wrapFetchWithPayment }, scheme, answer), d = compare(C, answer, real, now);
      if (real.got) signed++;
      if (d) wrong.push(`${name}: ${d}`);
    }
    assert.deepEqual(wrong, []);
    assert.ok(signed >= 20 && answers.length - signed >= 20, `${signed} of ${answers.length} signed: both kinds have to be there`);
  });

  it("finds the request in a header, a header line, JSON and what curl prints", () => {
    const p = answers[0]![1], json = JSON.stringify(p), b64 = Buffer.from(json).toString("base64");
    for (const text of [json, JSON.stringify(p, null, 2), b64, `PAYMENT-REQUIRED: ${b64}`, `HTTP/2 402 \r\ncontent-type: application/json\r\npayment-required: ${b64}\r\n\r\n{}`, `< payment-required: ${b64}\n<\n{"error":"x"}`, `HTTP/1.1 402\n\n${json}\n`])
      assert.equal(JSON.stringify(C.read(text).page), json, text.slice(0, 40));
    assert.match(C.read("").error, /Paste the answer/);
    assert.match(C.read("hello").error, /No request to pay found/);
    assert.match(C.read("hello there how much is this page going to cost me today my friend").error, /No request to pay found/);
    assert.equal(JSON.stringify(C.read(`HTTP/2 402\nreport-to: {"group":"a"}\n\n${json}`).page), json);
    assert.match(C.read(`payment-required: ${b64.slice(0, 50)}`).error, /cut short/);
    assert.match(C.read("{}").error, /no list of ways to pay/);
    assert.match(C.read('{"x402Version":2,"accepts":[]}').error, /empty or broken/);
    assert.match(C.read('{"x402Version":2,"accepts":[null]}').error, /empty or broken/);
  });

  it("points at a price that is not the described one, a long time and a time given as text", () => {
    const see = (change: object) => { const p = structuredClone(answers[0]![1]) as any; Object.assign(p.accepts[0], change); return C.notes(p, C.judge(p, 1_800_000_000)); };
    assert.equal(see({}).length, 1);
    assert.match(see({ amount: "990000" })[0], /as \$0\.01 and asks for \$0\.99/);
    assert.match(see({ maxTimeoutSeconds: 315_360_000 })[0], /used for 10 years\./);
    assert.match(see({ maxTimeoutSeconds: 5400 })[0], /used for 1 hour 30 minutes\./);
    assert.match(see({ maxTimeoutSeconds: "500" })[0], /is text/);
    assert.equal(C.units("1000000000000", 6), "1,000,000.00");
    assert.equal(C.units("1500", 6), "0.0015");
    const old = { x402Version: 1, accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "990000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x1", maxTimeoutSeconds: 60, description: "$0.01" }] };
    assert.equal(C.judge(old, 0).signs, null);
    assert.match(C.notes(old, C.judge(old, 0))[0], /asks for \$0\.99/);
  });
});
