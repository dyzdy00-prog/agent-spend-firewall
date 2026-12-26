// M8 tests: admin API, approvals, /app. Local fake seller (node:http), no network, no funds.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { RULE_WORDS } from "../src/notify.ts";
import { csvCell, fmtUsd6, inHours, isAgentHours, loadConfig, parseConfig, parseRuns, parseSchedules, runDigest, runLine, startFirewall, watchesOf } from "../src/firewall.ts";
import type { AgentTemplates, FetchResult, FirewallOptions, PracticeScenarios, Run, RunningFirewall, Schedule } from "../src/firewall.ts";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const NET = "eip155:84532";
const PAYEE = "0x2222222222222222222222222222222222222222";
const TOKEN = "tok-agent-1-very-secret";
const ADMIN = "admin-token-very-secret";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "asf-console-"));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

// ---- fake seller (same approach as firewall.test.ts)
interface Seen { path: string; paid: PaymentPayload | null }
interface Seller { host: string; seen: Seen[]; price: Map<string, PaymentRequirements[]>; empty: Set<string>; slow: { ms: number; open: number; peak: number; until: number }; close(): Promise<void> }
const req = (over: Partial<PaymentRequirements> = {}): PaymentRequirements =>
  ({ scheme: "exact", network: NET, asset: USDC, amount: "10000", payTo: PAYEE, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" }, ...over });

async function startSeller(): Promise<Seller> {
  const seen: Seen[] = [];
  const price: Seller["price"] = new Map();
  const empty = new Set<string>(); // paths that take the payment and answer 200 with nothing
  // ms: delay before a paid answer, so two requests can overlap; peak = most paid answers held at once.
  // until: hold every paid answer until this many are open at once, so "they overlap" does not depend on how fast the machine is.
  const slow = { ms: 0, open: 0, peak: 0, until: 0 };
  const held: (() => void)[] = [];
  const flush = () => { for (const f of held.splice(0)) f(); };
  const server = http.createServer((rq, rs) => {
    const p = (rq.url ?? "/").split("?")[0]!;
    const sig = rq.headers["payment-signature"];
    const paid = typeof sig === "string" ? (decodePaymentSignatureHeader(sig) as unknown as PaymentPayload) : null;
    seen.push({ path: p, paid });
    if (paid) {
      slow.open++; slow.peak = Math.max(slow.peak, slow.open);
      const answer = () => {
        slow.open--;
        rs.writeHead(200, { "payment-response": encodePaymentResponseHeader({ success: true, transaction: "0xabc123", network: paid.accepted.network, payer: "x" } as never) });
        rs.end(empty.has(p) ? "  \n" : "paid content");
      };
      if (slow.until > 0) {
        held.push(answer);
        // If the requests never overlap the first one is let go in the end, and the test fails on its count instead of hanging.
        if (slow.open >= slow.until) flush(); else setTimeout(flush, 20_000).unref();
        return;
      }
      return void (slow.ms > 0 ? setTimeout(answer, slow.ms) : answer());
    }
    if (p.startsWith("/free")) { rs.writeHead(200); return void rs.end("free content"); }
    const pr: PaymentRequired = { x402Version: 2, error: "payment required", resource: { url: "http://x/" }, accepts: price.get(p) ?? [req()] };
    rs.writeHead(402, { "payment-required": encodePaymentRequiredHeader(pr) });
    rs.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { host: `127.0.0.1:${port}`, seen, price, empty, slow, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

interface Rig {
  fw: RunningFirewall; seller: Seller; base: string; file: string; logPath: string;
  call(u: string, token?: string): Promise<{ status: number; json: FetchResult }>;
  adm(method: string, p: string, body?: unknown, token?: string | null): Promise<{ status: number; json: any; text: string; headers: Headers }>;
  paidCount(): number;
}

async function rig(over: { admin?: boolean | "placeholder"; agentBudget?: string; approveAbove?: string; timeoutMs?: number; persisted?: boolean; policy?: Record<string, unknown>; extra?: Record<string, unknown>; practice?: (host: string) => PracticeScenarios; templates?: AgentTemplates; notifier?: FirewallOptions["notifier"] } = {}): Promise<Rig> {
  const seller = await startSeller();
  const dir = fs.mkdtempSync(path.join(tmpRoot, "r-"));
  const logPath = path.join(dir, "decisions.jsonl");
  const raw: Record<string, unknown> = {
    listen: { host: "127.0.0.1", port: 0 }, keyDir: path.join(dir, "keys"), storePath: path.join(dir, "state.db"), logPath,
    svmRpcUrl: "http://127.0.0.1:1", allowPrivateHosts: [seller.host],
    agents: { [sha(TOKEN)]: "agent-1" },
    assets: [{ network: NET, asset: USDC, decimals: 6, usd_per_unit: "1", evm_domain: { name: "USDC", version: "2" } }],
    policy: {
      networks: [NET], cap_usd: "1", budget_usd: "10", window_s: 3600, max_validity_s: 300, min_amount_usd: "0.000001",
      max_signatures_per_window: 100, known_hosts_only: false, payees: { [seller.host]: { evm: [PAYEE] } },
      block_after_undelivered: 0, undelivered_window_s: 3600, agents: { "agent-1": { budget_usd: over.agentBudget ?? "5" } },
      ...over.policy,
    },
    ...over.extra,
  };
  if (over.admin !== false) raw["adminTokenSha256"] = over.admin === "placeholder" ? "REPLACE_WITH_SHA256_HEX_OF_THE_ADMIN_TOKEN" : sha(ADMIN);
  if (over.approveAbove !== undefined) raw["approve_above_usd"] = over.approveAbove;
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify(raw, null, 2), { mode: 0o600 });
  const cfg = loadConfig(file);
  const opts: FirewallOptions = {};
  if (over.practice !== undefined) opts.practice = over.practice(seller.host);
  if (over.notifier !== undefined) opts.notifier = over.notifier;
  if (over.templates !== undefined) opts.templates = over.templates;
  if (over.persisted !== false) opts.configPath = file;
  if (over.timeoutMs !== undefined) opts.approvalTimeoutMs = over.timeoutMs;
  const fw = await startFirewall(cfg, opts);
  const base = `http://127.0.0.1:${fw.port}`;
  const call = async (u: string, token: string = TOKEN) => {
    const r = await fetch(`${base}/fetch`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ url: u }) });
    return { status: r.status, json: (await r.json()) as FetchResult };
  };
  const adm = async (method: string, p: string, body?: unknown, token: string | null = ADMIN) => {
    const h: Record<string, string> = {};
    if (token !== null) h["authorization"] = `Bearer ${token}`;
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(`${base}${p}`, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* csv or html */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  return { fw, seller, base, file, logPath, call, adm, paidCount: () => seller.seen.filter((s) => s.paid).length };
}
async function done(r: Rig) { await r.fw.close(); await r.seller.close(); }
const readLog = (r: Rig) => (fs.existsSync(r.logPath) ? fs.readFileSync(r.logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitPending(r: Rig, n: number): Promise<any[]> {
  for (let i = 0; i < 200; i++) {
    const p = (await r.adm("GET", "/admin/approvals")).json.pending as any[];
    if (p.length >= n) return p;
    await sleep(25);
  }
  throw new Error(`fewer than ${n} pending approvals`);
}

describe("M8 console", () => {
  it("a question with a wrong admin token is refused and counted for the owner; one with no token, or with the right one, is not counted", async () => {
    const r = await rig();
    try {
      const first = (await r.adm("GET", "/admin/state")).json.wrong_admin_tokens;
      assert.deepEqual(first, { count: 0, last_ms: null, since_ms: null });
      assert.equal((await r.adm("GET", "/admin/state", undefined, null)).status, 401);
      assert.equal((await fetch(`${r.base}/admin/state`, { headers: { authorization: `Basic ${ADMIN}` } })).status, 401);
      assert.equal((await r.adm("GET", "/admin/state")).json.wrong_admin_tokens.count, 0, "a question without a token was counted as a wrong one");
      const before = Date.now();
      assert.equal((await r.adm("GET", "/admin/state", undefined, "not-the-token")).status, 401);
      assert.equal((await r.adm("POST", "/admin/pause", { paused: true }, ADMIN + "x")).status, 401);
      // The same wrong token straight away, as a console's several questions at once: the same try.
      await Promise.all([1, 2, 3].map(() => r.adm("GET", "/admin/approvals", undefined, ADMIN + "x")));
      const now = (await r.adm("GET", "/admin/state")).json.wrong_admin_tokens;
      assert.equal(now.count, 2);
      assert.ok(now.last_ms >= before && now.last_ms <= Date.now(), `last_ms ${now.last_ms}`);
      assert.equal((await r.adm("GET", "/admin/state")).json.paused, false, "a wrong token changed something");
      assert.ok(now.since_ms >= before && now.since_ms <= now.last_ms, `since_ms ${now.since_ms}`);

      // Stopped and started again on the same files: the count, its start and its last time are as they were, and it goes on from there.
      const kept = path.join(path.dirname(r.file), "admin-tries.json");
      await r.fw.close();
      assert.deepEqual(JSON.parse(fs.readFileSync(kept, "utf8")), now);
      assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(kept, "utf8").includes("not-the-token"), false, "a token that was tried was written down");
      const again = await startFirewall(loadConfig(r.file), { configPath: r.file });
      try {
        const adm2 = async (token: string) => (await (await fetch(`http://127.0.0.1:${again.port}/admin/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as any;
        assert.deepEqual((await adm2(ADMIN)).wrong_admin_tokens, now, "the count did not come through the restart");
        await adm2("another-wrong-one");
        const more = (await adm2(ADMIN)).wrong_admin_tokens;
        assert.deepEqual([more.count, more.since_ms], [3, now.since_ms]);
      } finally { await again.close(); }
      // A file that is not ours is not believed.
      fs.writeFileSync(kept, '{"count":"many","last_ms":1,"since_ms":1}');
      const third = await startFirewall(loadConfig(r.file), { configPath: r.file });
      try { assert.deepEqual(((await (await fetch(`http://127.0.0.1:${third.port}/admin/state`, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as any).wrong_admin_tokens, { count: 0, last_ms: null, since_ms: null }); }
      finally { await third.close(); }
    } finally { await r.fw.close().catch(() => {}); await r.seller.close(); }
  });

  it("a try with a wrong admin token is told where the owner's alerts go: once, not again for the next try straight after, and not at all when that kind is switched off", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    try {
      await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK });
      const told = () => net.texts.filter((t) => t.startsWith("A wrong admin token was tried at the console"));
      assert.equal((await r.adm("GET", "/admin/state", undefined, "guess-one")).status, 401);
      await sleep(200);
      assert.deepEqual(told(), ["A wrong admin token was tried at the console, for the first time. The firewall refused it. A console left open with an old token counts; if it was not that, someone who can reach the console's address is trying tokens."]);
      // Another token straight after: counted, and the owner is not written to again within the quiet stretch for one kind.
      assert.equal((await r.adm("GET", "/admin/state", undefined, "guess-two")).status, 401);
      await sleep(200);
      assert.equal(told().length, 1);
      assert.equal((await r.adm("GET", "/admin/state")).json.wrong_admin_tokens.count, 2);
      const log = (await r.adm("GET", "/admin/alerts/log")).json.log as Array<{ type: string }>;
      assert.equal(log.filter((x) => x.type === "token").length, 1, "the alert is not in the list of what was sent");
    } finally { await done(r); }
    const net2 = fakeNet();
    const q = await rig({ notifier: { fetch: net2.f } });
    try {
      await q.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK });
      assert.equal((await q.adm("PUT", "/admin/alerts/muted", ["token"])).status, 200);
      assert.equal((await q.adm("GET", "/admin/state", undefined, "guess-one")).status, 401);
      await sleep(200);
      assert.equal(net2.texts.some((t) => t.startsWith("A wrong admin token")), false, "a kind the owner switched off was sent");
      assert.equal((await q.adm("GET", "/admin/state")).json.wrong_admin_tokens.count, 1, "switched off as a message, it must still be counted");
    } finally { await done(q); }
  });

  it("the admin token replaced while the firewall runs: the old one opens nothing at once, the new one does, the config holds its hash, and the owner's own last questions are not counted as guesses", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    try {
      await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK });
      const st0 = (await r.adm("GET", "/admin/state")).json;
      assert.equal(st0.can_replace_token, true);
      assert.equal(st0.admin_token_since_ms, null, "a config that does not say when its token was made was given a time");
      const t0 = Date.now();
      assert.equal((await r.adm("POST", "/admin/token", undefined, "not-the-token")).status, 401);
      const made = await r.adm("POST", "/admin/token");
      assert.equal(made.status, 200);
      assert.match(made.json.token, /^[0-9a-f]{64}$/);
      assert.equal(made.json.file, null, "no token file was named to this firewall");
      const before = Date.now();
      assert.equal((await r.adm("POST", "/admin/token", undefined, "not-the-token")).json.replaced_ms, undefined, "a wrong token that was never this firewall's was told of the replacement");
      const refused = await r.adm("GET", "/admin/state");
      assert.equal(refused.status, 401, "the old token still opens the console");
      // the holder of the replaced token is told that it was replaced and when; any other wrong token is told nothing
      assert.deepEqual(Object.keys(refused.json).sort(), ["error", "replaced_ms"]);
      assert.ok(refused.json.replaced_ms >= before - 5000 && refused.json.replaced_ms <= Date.now(), `replaced_ms ${refused.json.replaced_ms}`);
      assert.deepEqual((await r.adm("GET", "/admin/state", undefined, "f".repeat(64))).json, { error: "unauthorized" });
      const state = await r.adm("GET", "/admin/state", undefined, made.json.token);
      assert.equal(state.status, 200);
      // wrong tries: one token before and after the change (one try, asked twice within moments), and another wrong token; the old token just after the change is refused and not counted
      assert.equal(state.json.wrong_admin_tokens.count, 2);
      const raw = JSON.parse(fs.readFileSync(r.file, "utf8"));
      assert.equal(raw.adminTokenSha256, sha(made.json.token));
      // when the token now in force was made: in the state, in the config, and still there for a firewall started on that config
      assert.ok(state.json.admin_token_since_ms >= t0 && state.json.admin_token_since_ms <= Date.now(), `admin_token_since_ms ${state.json.admin_token_since_ms}`);
      assert.equal(raw.adminTokenSince, state.json.admin_token_since_ms);
      assert.equal(loadConfig(r.file).adminTokenSince, raw.adminTokenSince);
      const badFile = path.join(path.dirname(r.file), "bad.json");
      for (const bad of ["yesterday", -1, 1.5]) { fs.writeFileSync(badFile, JSON.stringify({ ...raw, adminTokenSince: bad })); assert.throws(() => loadConfig(badFile), /adminTokenSince must be a time/, String(bad)); }
      assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
      const first = (await r.adm("GET", "/admin/changes", undefined, made.json.token)).json.changes[0];
      assert.deepEqual([first.what, first.key], ["token", "admin_token"]);
      assert.equal(JSON.stringify(first).includes(made.json.token), false, "the token itself was written into the list of changes");
      await sleep(200);
      assert.ok(net.texts.includes("Rules changed in the console: the admin token was replaced, and the one before it opens nothing. If this was not you, someone else has your admin token."), net.texts.join(" | "));
      assert.equal(net.texts.join(" ").includes(made.json.token), false, "the token itself was sent in an alert");
    } finally { await done(r); }
  });

  it("a payment the firewall cannot write down as not delivered is still told to the agent as paid and not delivered, not as an error", async () => {
    const r = await rig();
    try {
      r.seller.empty.add("/nothing");
      // The state file loses the table that remembers sellers who took money and sent nothing: every write to it now fails.
      const db = new DatabaseSync(path.join(path.dirname(r.file), "state.db"));
      db.exec("DROP TABLE undelivered"); db.close();
      const got = await r.call(`http://${r.seller.host}/nothing`);
      assert.equal(got.status, 200, `the agent was answered ${got.status} ${JSON.stringify(got.json).slice(0, 200)}`);
      assert.equal(got.json.paid?.usd6, "10000", "the agent was not told that it paid");
      assert.equal(r.paidCount(), 1);
      const line = readLog(r).at(-1);
      assert.deepEqual([line.allow, line.delivered, line.sellerError], [true, false, "empty_response"], "the decision log does not say paid and not delivered");
    } finally { await done(r); }
  });

  it("every /admin route is 404 without adminTokenSha256, and with the example placeholder", async () => {
    for (const admin of [false, "placeholder"] as const) {
      const r = await rig({ admin });
      try {
        for (const [m, p] of [["GET", "/admin/state"], ["PUT", "/admin/rules"], ["POST", "/admin/agents"], ["DELETE", "/admin/agents/x"], ["GET", "/admin/approvals"], ["POST", "/admin/approvals/ab"], ["GET", "/admin/activity"], ["GET", "/admin/export.csv"]] as const) {
          assert.equal((await r.adm(m, p, undefined, ADMIN)).status, 404, `${m} ${p}`);
        }
      } finally { await done(r); }
    }
  });

  it("wrong, missing and malformed admin tokens -> 401; an agent token is not an admin token", async () => {
    const r = await rig();
    try {
      assert.equal((await r.adm("GET", "/admin/state", undefined, "wrong")).status, 401);
      assert.equal((await r.adm("GET", "/admin/state", undefined, null)).status, 401);
      assert.equal((await r.adm("GET", "/admin/state", undefined, TOKEN)).status, 401);
      const basic = await fetch(`${r.base}/admin/state`, { headers: { authorization: `Basic ${ADMIN}` } });
      assert.equal(basic.status, 401);
      assert.equal((await r.adm("PUT", "/admin/rules", { cap_usd: "0.5" }, "wrong")).status, 401);
      assert.equal((await r.adm("GET", "/admin/state")).status, 200);
    } finally { await done(r); }
  });

  it("GET /admin/state shape; persisted false without a config path", async () => {
    const r = await rig({ persisted: false });
    try {
      const s = (await r.adm("GET", "/admin/state")).json;
      assert.equal(s.persisted, false);
      assert.deepEqual(Object.keys(s.rules).sort(), ["approval_timeout_s", "approve_above_usd", "auto_pause_after", "block_after_undelivered", "budget_usd", "cache_ttl_s", "cap_usd", "daily_budget_usd", "host_budget_usd", "host_daily_budget_usd", "known_hosts_only", "max_price_jump", "max_price_vs_catalog", "monthly_budget_usd", "new_seller_cap_usd", "share_cache", "weekly_budget_usd", "window_s"]);
      assert.deepEqual(s.agents, [{ id: "agent-1", budget_usd: "5", cap_usd: null, daily_budget_usd: null, weekly_budget_usd: null, monthly_budget_usd: null, seller_daily_budget_usd: null, hosts: null, alerts: null, spent_day_usd: "0.00", revoked: false, paused: false, paused_until_ms: null, ends_ms: null, ended: false, hours: null, off_hours: false, auto_paused_after: null }]);
      assert.deepEqual(s.networks, [NET]);
      assert.equal(s.pending, 0);
      assert.match(s.addresses.evm, /^0x[0-9a-fA-F]{40}$/);
      // memory-only changes still apply
      assert.equal((await r.adm("PUT", "/admin/rules", { cap_usd: "0.5" })).json.rules.cap_usd, "0.5");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.cap_usd, "1");
    } finally { await done(r); }
  });

  it("rules: each validation failure changes neither the running policy nor the file", async () => {
    const r = await rig();
    try {
      const before = fs.readFileSync(r.file, "utf8");
      const still = (j: any) => JSON.stringify({ ...j, clock: null });   // the clock moves between two readings; nothing else may
      const stateBefore = still((await r.adm("GET", "/admin/state")).json);
      const bad: unknown[] = [
        { cap_usd: "0" }, { cap_usd: "abc" }, { cap_usd: 1 }, { cap_usd: "0.1234567" }, { cap_usd: "-1" },
        { budget_usd: "0.5", cap_usd: "1" }, { budget_usd: "0.5" },
        { approve_above_usd: "1" }, { approve_above_usd: "2" }, { approve_above_usd: "x" }, { cap_usd: "0.4", approve_above_usd: "0.4" },
        { window_s: 59 }, { window_s: 2_592_001 }, { window_s: 60.5 }, { window_s: "3600" },
        { block_after_undelivered: -1 }, { block_after_undelivered: 101 },
        { known_hosts_only: "yes" }, { max_price_vs_catalog: 0.5 }, { max_price_vs_catalog: "3" },
        { cache_ttl_s: -1 }, { cache_ttl_s: 2_592_001 }, { surprise: 1 },
      ];
      for (const b of bad) {
        const res = await r.adm("PUT", "/admin/rules", b);
        assert.equal(res.status, 400, JSON.stringify(b));
        assert.equal(typeof res.json.error, "string");
      }
      assert.equal((await r.adm("PUT", "/admin/rules", [1])).status, 400);
      assert.equal(fs.readFileSync(r.file, "utf8"), before);
      assert.equal(still((await r.adm("GET", "/admin/state")).json), stateBefore);
    } finally { await done(r); }
  });

  it("rules: checkPolicy runs on the merged policy", async () => {
    const r = await rig({ policy: { block_after_undelivered: 0, undelivered_window_s: 0 } });
    try {
      const before = fs.readFileSync(r.file, "utf8");
      const res = await r.adm("PUT", "/admin/rules", { block_after_undelivered: 5 });
      assert.equal(res.status, 400);
      assert.match(res.json.error, /undelivered_window_s/);
      assert.equal(fs.readFileSync(r.file, "utf8"), before);
    } finally { await done(r); }
  });

  it("rules: a valid change applies to the next /fetch, is written 0600 with other keys untouched, and survives a reload", async () => {
    const r = await rig();
    try {
      const rawBefore = JSON.parse(fs.readFileSync(r.file, "utf8"));
      assert.equal((await r.call(`http://${r.seller.host}/a`)).json.paid?.usd6, "10000");
      const res = await r.adm("PUT", "/admin/rules", { cap_usd: "0.005", budget_usd: "2", window_s: 120, approve_above_usd: "0.004", known_hosts_only: true, max_price_vs_catalog: 4, cache_ttl_s: 60, block_after_undelivered: 3 });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.rules, { cap_usd: "0.005", budget_usd: "2", window_s: 120, approve_above_usd: "0.004", block_after_undelivered: 3, known_hosts_only: true, max_price_vs_catalog: 4, cache_ttl_s: 60, new_seller_cap_usd: null, max_price_jump: null, auto_pause_after: null, share_cache: false, daily_budget_usd: null, weekly_budget_usd: null, monthly_budget_usd: null, host_budget_usd: null, host_daily_budget_usd: null, approval_timeout_s: 120 });
      const n1 = await r.call(`http://${r.seller.host}/b`);
      assert.equal(n1.json.refused?.code, "CAP");
      const rawAfter = JSON.parse(fs.readFileSync(r.file, "utf8"));
      assert.equal(rawAfter.policy.cap_usd, "0.005");
      assert.equal(rawAfter.approve_above_usd, "0.004");
      assert.equal(rawAfter.max_price_vs_catalog, 4);
      assert.equal(rawAfter.cache_ttl_s, 60);
      assert.equal(rawAfter.storePath, rawBefore.storePath);
      assert.deepEqual(rawAfter.agents, rawBefore.agents);
      assert.deepEqual(rawAfter.policy.payees, rawBefore.policy.payees);
      assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
      assert.deepEqual(fs.readdirSync(path.dirname(r.file)).filter((f) => f.includes(".tmp-")), []);
      const reloaded = loadConfig(r.file);
      assert.equal(reloaded.policy.cap_usd, "0.005");
      assert.equal(reloaded.policy.window_s, 120);
      assert.equal(reloaded.policy.known_hosts_only, true);
      assert.equal(reloaded.approve_above_usd, "0.004");
      assert.equal(reloaded.max_price_vs_catalog, 4);
      // null removes the optional keys
      const off = await r.adm("PUT", "/admin/rules", { approve_above_usd: null, max_price_vs_catalog: null });
      assert.equal(off.json.rules.approve_above_usd, null);
      assert.equal(off.json.rules.max_price_vs_catalog, null);
      const rawOff = JSON.parse(fs.readFileSync(r.file, "utf8"));
      assert.equal("approve_above_usd" in rawOff, false);
      assert.equal("max_price_vs_catalog" in rawOff, false);
    } finally { await done(r); }
  });

  it("agents: created token works for /fetch, /report, /search; only its hash is stored; revoke -> 401 and persisted", async () => {
    const r = await rig();
    try {
      const created = await r.adm("POST", "/admin/agents", { id: "research", budget_usd: "0.10", cap_usd: null });
      assert.equal(created.status, 201);
      const token = created.json.token as string;
      assert.equal(created.json.id, "research");
      assert.match(token, /^[0-9a-f]{64}$/);
      assert.deepEqual(Object.keys(created.json).sort(), ["id", "token"]);

      const f = await r.call(`http://${r.seller.host}/a`, token);
      assert.equal(f.json.paid?.usd6, "10000");
      assert.equal((await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
      assert.notEqual((await fetch(`${r.base}/search?q=x`, { headers: { authorization: `Bearer ${token}` } })).status, 401);

      // the token is nowhere: not in the config file, state, activity, log; its hash is
      const file = fs.readFileSync(r.file, "utf8");
      assert.equal(file.includes(token), false);
      assert.equal(file.includes(sha(token)), true);
      const raw = JSON.parse(file);
      assert.equal(raw.agents[sha(token)], "research");
      assert.deepEqual(raw.policy.agents.research, { budget_usd: "0.10" });
      for (const p of ["/admin/state", "/admin/activity", "/admin/export.csv"]) assert.equal((await r.adm("GET", p)).text.includes(token), false, p);
      assert.equal(fs.readFileSync(r.logPath, "utf8").includes(token), false);
      const st = (await r.adm("GET", "/admin/state")).json;
      assert.deepEqual(st.agents.find((a: any) => a.id === "research"), { id: "research", budget_usd: "0.10", cap_usd: null, daily_budget_usd: null, weekly_budget_usd: null, monthly_budget_usd: null, seller_daily_budget_usd: null, hosts: null, alerts: null, spent_day_usd: "0.01", revoked: false, paused: false, paused_until_ms: null, ends_ms: null, ended: false, hours: null, off_hours: false, auto_paused_after: null });

      // the new agent obeys its own budget (0.10): 10 payments of 0.01 fit, the 11th does not
      for (let i = 0; i < 9; i++) assert.equal((await r.call(`http://${r.seller.host}/p${i}`, token)).json.paid?.usd6, "10000");
      assert.equal((await r.call(`http://${r.seller.host}/over`, token)).json.refused?.code, "AGENT_BUDGET");

      // duplicates and bad input
      assert.equal((await r.adm("POST", "/admin/agents", { id: "research", budget_usd: "1" })).status, 409);
      assert.equal((await r.adm("POST", "/admin/agents", { id: "agent-1", budget_usd: "1" })).status, 409);
      for (const b of [{ id: "Bad", budget_usd: "1" }, { id: "", budget_usd: "1" }, { id: "x".repeat(41), budget_usd: "1" }, { id: "ok", budget_usd: "abc" }, { id: "ok", budget_usd: "0" }, { id: "ok", budget_usd: "1", cap_usd: "x" }, { id: "__proto__", budget_usd: "1" }]) {
        assert.equal((await r.adm("POST", "/admin/agents", b)).status, 400, JSON.stringify(b));
      }

      // revoke
      assert.equal((await r.adm("DELETE", "/admin/agents/nobody")).status, 404);
      assert.equal((await r.adm("DELETE", "/admin/agents/research")).status, 200);
      assert.equal((await r.call(`http://${r.seller.host}/z`, token)).status, 401);
      assert.equal((await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
      const st2 = (await r.adm("GET", "/admin/state")).json;
      assert.equal(st2.agents.find((a: any) => a.id === "research").revoked, true);
      assert.equal(st2.agents.find((a: any) => a.id === "agent-1").revoked, false);
      assert.equal((await r.call(`http://${r.seller.host}/y`)).status, 200); // other agents unaffected
      const reloaded = loadConfig(r.file);
      assert.equal(sha(token) in reloaded.agents, false);
      assert.deepEqual(reloaded.revokedAgents, ["research"]);
      assert.equal(Object.hasOwn(reloaded.agents, sha(TOKEN)), true);
      assert.equal((await r.adm("POST", "/admin/agents", { id: "research", budget_usd: "1" })).status, 409);
    } finally { await done(r); }
  });

  it("approvals: approve signs and pays; the log line says approved", async () => {
    const r = await rig({ approveAbove: "0.30" });
    try {
      r.seller.price.set("/big", [req({ amount: "400000" })]);
      const pending = r.call(`http://${r.seller.host}/big/secret/path`);
      r.seller.price.set("/big/secret/path", [req({ amount: "400000" })]);
      const list = await waitPending(r, 1);
      assert.equal(list.length, 1);
      const a = list[0];
      assert.deepEqual(Object.keys(a).sort(), ["agent", "expiresAt", "host", "id", "network", "payee", "ts", "usd"]);
      assert.equal(a.agent, "agent-1"); assert.equal(a.host, r.seller.host); assert.equal(a.network, NET);
      assert.equal(a.usd, "0.40"); assert.equal(a.payee, PAYEE);
      assert.ok(a.expiresAt > a.ts);
      assert.equal(JSON.stringify(a).includes("secret"), false);
      assert.equal(r.paidCount(), 0);
      assert.equal((await r.adm("GET", "/admin/state")).json.pending, 1);
      assert.equal((await r.adm("POST", `/admin/approvals/${a.id}`, { decision: "maybe" })).status, 400);
      assert.equal((await r.adm("POST", `/admin/approvals/${a.id}`, { decision: "approve" })).status, 200);
      const res = await pending;
      assert.equal(res.json.paid?.usd6, "400000");
      assert.equal(res.json.refused, null);
      assert.equal(r.paidCount(), 1);
      assert.equal((await r.adm("POST", `/admin/approvals/${a.id}`, { decision: "approve" })).status, 404); // already decided
      const last = readLog(r).at(-1);
      assert.equal(last.allow, true); assert.equal(last.approved, true); assert.equal(last.delivered, true);
      // a payment at or below the threshold never waits
      assert.equal((await r.call(`http://${r.seller.host}/small`)).json.paid?.usd6, "10000");
      assert.equal((await r.adm("GET", "/admin/approvals")).json.pending.length, 0);
    } finally { await done(r); }
  });

  it("approvals: pending counts against the budget; deny signs nothing and releases it", async () => {
    const r = await rig({ approveAbove: "0.30", agentBudget: "0.50" });
    try {
      for (const p of ["/a", "/b", "/c"]) r.seller.price.set(p, [req({ amount: "400000" })]);
      const first = r.call(`http://${r.seller.host}/a`);
      const [a] = await waitPending(r, 1);
      // reservation is visible to the budget while pending
      const second = await r.call(`http://${r.seller.host}/b`);
      assert.equal(second.json.refused?.code, "AGENT_BUDGET");
      assert.equal((await r.adm("POST", `/admin/approvals/${a.id}`, { decision: "deny" })).status, 200);
      const res = await first;
      assert.deepEqual(res.json.refused, { code: "APPROVAL", reason: "owner denied" });
      assert.equal(res.json.paid, null);
      assert.equal(r.paidCount(), 0);
      const line = readLog(r).filter((e) => e.code === "APPROVAL").at(-1);
      assert.equal(line.allow, false); assert.equal(line.reason, "owner denied");
      // the reservation is gone: the same payment can be asked for (and approved) again
      const third = r.call(`http://${r.seller.host}/c`);
      const [c] = await waitPending(r, 1);
      assert.equal((await r.adm("POST", `/admin/approvals/${c.id}`, { decision: "approve" })).status, 200);
      assert.equal((await third).json.paid?.usd6, "400000");
      assert.equal(r.paidCount(), 1);
      // 0.40 of 0.50 spent now: a second 0.40 is over budget again
      assert.equal((await r.call(`http://${r.seller.host}/b`)).json.refused?.code, "AGENT_BUDGET");
    } finally { await done(r); }
  });

  it("approvals: no answer in time -> APPROVAL, nothing signed, reservation released", async () => {
    const r = await rig({ approveAbove: "0.30", agentBudget: "0.50", timeoutMs: 250 });
    try {
      r.seller.price.set("/a", [req({ amount: "400000" })]);
      const t0 = Date.now();
      const res = await r.call(`http://${r.seller.host}/a`);
      assert.ok(Date.now() - t0 >= 200);
      assert.deepEqual(res.json.refused, { code: "APPROVAL", reason: "no answer in time" });
      assert.equal(r.paidCount(), 0);
      assert.equal((await r.adm("GET", "/admin/approvals")).json.pending.length, 0);
      const line = readLog(r).at(-1);
      assert.equal(line.allow, false); assert.equal(line.code, "APPROVAL");
      // released: asking again reaches the approval step again (not AGENT_BUDGET)
      const again = await r.call(`http://${r.seller.host}/a`);
      assert.equal(again.json.refused?.reason, "no answer in time");
    } finally { await done(r); }
  });

  it("approvals: at most 20 pending; the 21st is refused immediately", async () => {
    const r = await rig({ approveAbove: "0.001", timeoutMs: 20_000 });
    try {
      const calls: Promise<{ status: number; json: FetchResult }>[] = [];
      for (let i = 0; i < 20; i++) calls.push(r.call(`http://${r.seller.host}/p${i}`));
      const list = await waitPending(r, 20);
      assert.equal(list.length, 20);
      const extra = await r.call(`http://${r.seller.host}/p20`);
      assert.deepEqual(extra.json.refused, { code: "APPROVAL", reason: "too many pending" });
      assert.equal(r.paidCount(), 0);
      for (const a of list) await r.adm("POST", `/admin/approvals/${a.id}`, { decision: "deny" });
      for (const c of await Promise.all(calls)) assert.equal(c.json.refused?.reason, "owner denied");
      assert.equal(r.paidCount(), 0);
      assert.equal((await r.adm("GET", "/admin/approvals")).json.pending.length, 0);
    } finally { await done(r); }
  });

  it("closing the firewall answers waiting requests (denied) instead of hanging", async () => {
    const r = await rig({ approveAbove: "0.001", timeoutMs: 20_000 });
    const p = r.call(`http://${r.seller.host}/a`).catch(() => null);
    await waitPending(r, 1);
    await done(r);
    await p; // resolves or the connection drops; it must not hang
    assert.equal(r.paidCount(), 0);
  });

  it("activity and export: newest first, formula cells escaped", async () => {
    const r = await rig();
    try {
      r.seller.price.set("/evil", [req({ payTo: "=HYPERLINK(\"http://evil\",\"x\")" })]);
      await r.call(`http://${r.seller.host}/ok`);
      const evil = await r.call(`http://${r.seller.host}/evil`);
      assert.ok(evil.json.refused);
      const act = (await r.adm("GET", "/admin/activity?limit=1")).json;
      assert.equal(act.entries.length, 1);
      assert.equal(act.entries[0].allow, false);
      assert.equal((await r.adm("GET", "/admin/activity?limit=0")).status, 400);
      assert.equal((await r.adm("GET", "/admin/activity")).json.entries.length, 2);
      const csv = await r.adm("GET", "/admin/export.csv");
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get("content-type") ?? "", /^text\/csv/);
      const lines = csv.text.trimEnd().split("\n");
      assert.equal(lines[0], "ts,agent,host,network,usd,payee,decision,code,reason,delivered,tx");
      assert.equal(lines.length, 3);
      assert.match(lines[1]!, /,agent-1,.*,0\.01,0x2222.*,allow,,,true,0xabc123$/);
      assert.ok(csv.text.includes(`"'=HYPERLINK(""http://evil"",""x"")"`), csv.text);
      assert.equal(/(^|,)=/.test(csv.text), false);
    } finally { await done(r); }
  });

  it("csvCell and fmtUsd6 helpers", () => {
    for (const c of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) assert.ok(csvCell(c).replace(/^"/, "").startsWith("'"), c);
    assert.equal(csvCell("plain"), "plain");
    assert.equal(csvCell("a,b"), `"a,b"`);
    assert.equal(csvCell(undefined), "");
    assert.equal(csvCell(true), "true");
    assert.equal(fmtUsd6(400000n), "0.40");
    assert.equal(fmtUsd6(10000n), "0.01");
    assert.equal(fmtUsd6(1n), "0.000001");
    assert.equal(fmtUsd6(5_000_000n), "5.00");
  });

  it("GET /app serves src/console.html with the CSP header (404 while the file is missing)", async () => {
    const r = await rig();
    try {
      const file = path.join(import.meta.dirname, "..", "src", "console.html");
      const res = await fetch(`${r.base}/app`);
      if (fs.existsSync(file)) {
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; connect-src 'self'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
        assert.equal(await res.text(), fs.readFileSync(file, "utf8"));
      } else {
        assert.equal(res.status, 404);
      }
      // no admin token needed for the static page; foreign Host header still refused
      assert.equal((await fetch(`${r.base}/app`, { method: "POST" })).status, 404);
    } finally { await done(r); }
  });

  it("parseConfig: adminTokenSha256, approve_above_usd, approval_timeout_s", () => {
    const base = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "bench", "config.example.json"), "utf8"));
    base.agents = { [sha("t")]: "bench-agent" };
    assert.equal(parseConfig({ ...base, adminTokenSha256: "REPLACE_WITH_SHA256_HEX_OF_THE_ADMIN_TOKEN" }).adminTokenSha256, undefined);
    assert.equal(parseConfig({ ...base, adminTokenSha256: sha("a") }).adminTokenSha256, sha("a"));
    assert.throws(() => parseConfig({ ...base, adminTokenSha256: "nope" }), /adminTokenSha256/);
    assert.equal(parseConfig(base).approval_timeout_s, 120);
    assert.equal(parseConfig({ ...base, approval_timeout_s: 10 }).approval_timeout_s, 10);
    for (const v of [9, 3601, 1.5, "60"]) assert.throws(() => parseConfig({ ...base, approval_timeout_s: v }), /approval_timeout_s/);
    assert.equal(parseConfig({ ...base, approve_above_usd: "0.25" }).approve_above_usd, "0.25");
    assert.throws(() => parseConfig({ ...base, approve_above_usd: "abc" }), /approve_above_usd/);
    assert.equal(parseConfig(base).approve_above_usd, undefined);
  });

  it("POST /admin/practice is 404 and state.practice is empty unless practice scenarios were given", async () => {
    const r = await rig();
    try {
      assert.deepEqual((await r.adm("GET", "/admin/state")).json.practice, []);
      assert.equal((await r.adm("POST", "/admin/practice", { agent: "agent-1", scenario: "buy" })).status, 404);
      assert.equal(r.seller.seen.length, 0);
    } finally { await done(r); }
  });

  it("a change made in the console is told once on the alert channel, one message for one save", async () => {
    const net = fakeNet(), sent = net.texts;
    const r = await rig({ notifier: { fetch: net.f } });
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      const st = (await r.adm("GET", "/admin/state")).json;
      for (const k of Object.keys(st.rules)) assert.ok(Object.hasOwn(RULE_WORDS, k), `no words for the rule ${k}`);
      assert.equal((await r.adm("PUT", "/admin/rules", { cap_usd: st.rules.cap_usd })).status, 200);          // nothing changed: nothing told
      assert.equal((await r.adm("PUT", "/admin/rules", { max_price_jump: 2, auto_pause_after: 5 })).status, 200);
      assert.equal((await r.adm("PUT", `/admin/sellers/${encodeURIComponent(r.seller.host)}`, { blocked: true })).status, 200);
      // the owner can switch a kind off: a change made after that is written down and not told
      assert.equal((await r.adm("PUT", "/admin/alerts/muted", ["everything"])).status, 400);
      assert.deepEqual((await r.adm("PUT", "/admin/alerts/muted", ["rules", "price"])).json.alerts.muted, ["price", "rules"]);
      assert.equal((await r.adm("PUT", "/admin/rules", { max_price_jump: 3 })).status, 200);
      assert.deepEqual((await r.adm("PUT", "/admin/alerts/muted", [])).json.alerts.muted, []);
      await sleep(200);
      assert.equal((await r.adm("GET", "/admin/changes")).json.changes.find((c: any) => c.key === "max_price_jump").now, 3);
      assert.deepEqual(sent, [
        "Rules changed in the console: Pause an agent after this many refusals in a row: off to 5; Same address, higher price, times: off to 2. If this was not you, someone else has your admin token.",
        `Rules changed in the console: seller ${r.seller.host} blocked. If this was not you, someone else has your admin token.`,
        // muting "rules" is itself silent; switching it back on is told
        "Rules changed in the console: Kinds of message switched off: price rises, changed rules to none. If this was not you, someone else has your admin token.",
      ]);
    } finally { await done(r); }
  });

  it("changes to the alert settings are written down without the address, and turning alerts off is the channel's last message", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    try {
      await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK });
      await r.adm("PUT", "/admin/alerts/quiet", { from: 22, to: 7 });
      await r.adm("PUT", "/admin/alerts/quiet", null);
      await r.adm("PUT", "/admin/alerts/summaries", ["daily"]);
      await r.adm("PUT", "/admin/alerts/muted", ["price"]);
      await r.adm("PUT", "/admin/agents/agent-1/alerts", { kind: "discord", url: HOOK });
      await r.adm("DELETE", "/admin/alerts");
      await sleep(200);
      const list = (await r.adm("GET", "/admin/changes")).json.changes.reverse().map((c: any) => [c.what, c.agent ?? null, c.key, c.was, c.now]);
      assert.deepEqual(list, [
        ["alerts", null, "channel", null, "discord, discord.com"],
        ["alerts", null, "quiet", null, "22:00 to 07:00"],
        ["alerts", null, "quiet", "22:00 to 07:00", null],
        ["alerts", null, "summaries", ["daily", "weekly", "monthly"], ["daily"]],
        ["alerts", null, "muted", [], ["price"]],
        ["agent", "agent-1", "alerts", null, "discord, discord.com"],
        ["alerts", null, "channel", "discord, discord.com", null],
      ]);
      assert.equal(JSON.stringify(list).includes("webhooks"), false);
      assert.equal(net.texts.some((t) => t.includes("Alert channel: off to")), false); // a first channel is not news to itself
      assert.equal(net.texts.filter((t) => t === "Rules changed in the console: Alert channel: discord, discord.com to off. If this was not you, someone else has your admin token.").length, 1);
      assert.ok(net.texts.includes("Rules changed in the console: Kinds of message switched off: none to price rises. If this was not you, someone else has your admin token."));
    } finally { await done(r); }
  });

  it("GET /admin/changes lists what the owner changed, newest first, and only real changes", async () => {
    const r = await rig();
    try {
      assert.deepEqual((await r.adm("GET", "/admin/changes")).json.changes, []);
      assert.equal((await r.adm("GET", "/admin/state")).json.connect, null); // only `npm start` knows where its files are
      assert.equal((await r.adm("GET", "/admin/changes", undefined, null)).status, 401);
      const cap0 = (await r.adm("GET", "/admin/state")).json.rules.cap_usd;
      assert.equal((await r.adm("PUT", "/admin/rules", { cap_usd: cap0, max_price_jump: 2 })).status, 200);   // the cap is the same: one change, not two
      assert.equal((await r.adm("PUT", "/admin/pause", { paused: true })).status, 200);
      assert.equal((await r.adm("PUT", "/admin/pause", { paused: true })).status, 200);                        // already paused: nothing to note
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { daily_budget_usd: "0.5", hosts: ["data.example"] })).status, 200);
      const list = (await r.adm("GET", "/admin/changes")).json.changes;
      assert.deepEqual(list.map((c: any) => [c.what, c.agent ?? null, c.key, c.was, c.now]), [
        ["agent", "agent-1", "hosts", null, ["data.example"]],
        ["agent", "agent-1", "daily_budget_usd", null, "0.5"],
        ["pause", null, "paused", false, true],
        ["rule", null, "max_price_jump", null, 2],
      ]);
      assert.ok(list.every((c: any) => typeof c.ts === "number"));
    } finally { await done(r); }
  });

  it("practice: a named scenario runs through the normal fetch path as the chosen agent", async () => {
    const practice = (host: string): PracticeScenarios => {
      const table: Record<string, string[]> = { buy: [`http://${host}/a`], two: [`http://${host}/b`, `http://${host}/c`], big: [`http://${host}/big`], none: [] };
      return { settlement: "simulated", names: Object.keys(table), urls: (n) => table[n] ?? [] };
    };
    const r = await rig({ practice });
    try {
      r.seller.price.set("/big", [req({ amount: "2000000" })]);
      assert.deepEqual((await r.adm("GET", "/admin/state")).json.practice, ["buy", "two", "big", "none"]);
      assert.equal((await r.adm("GET", "/admin/state")).json.practice_settlement, "simulated");
      assert.equal((await r.adm("POST", "/admin/practice", { agent: "agent-1", scenario: "buy" }, null)).status, 401);

      const ok = await r.adm("POST", "/admin/practice", { agent: "agent-1", scenario: "buy" });
      assert.equal(ok.status, 200);
      assert.deepEqual(Object.keys(ok.json).sort(), ["cached", "paid", "refused", "status"]);
      assert.equal(ok.json.status, 200);
      assert.equal(ok.json.paid.usd6, "10000");
      assert.equal(ok.json.refused, null);
      assert.equal(r.paidCount(), 1);

      const two = await r.adm("POST", "/admin/practice", { agent: "agent-1", scenario: "two" });
      assert.equal(two.status, 200);
      assert.deepEqual(r.seller.seen.filter((x) => x.paid).map((x) => x.path), ["/a", "/b", "/c"]);

      const big = await r.adm("POST", "/admin/practice", { agent: "agent-1", scenario: "big" });
      assert.equal(big.json.refused.code, "CAP");
      assert.equal(big.json.paid, null);

      const log = readLog(r);
      assert.equal(log.length, 4);
      assert.ok(log.every((e: any) => e.agent === "agent-1"));

      const before = r.seller.seen.length;
      for (const body of [{ agent: "agent-1", scenario: "nope" }, { agent: "agent-1", scenario: "none" }, { agent: "ghost", scenario: "buy" }, { agent: "agent-1" }, { scenario: "buy" },
        { agent: "agent-1", scenario: `http://${r.seller.host}/a` }, []]) {
        assert.equal((await r.adm("POST", "/admin/practice", body)).status, 400, JSON.stringify(body));
      }
      assert.equal((await r.adm("DELETE", "/admin/agents/agent-1")).status, 200);
      const rev = await r.adm("POST", "/admin/practice", { agent: "agent-1", scenario: "buy" });
      assert.equal(rev.status, 400);
      assert.equal(rev.json.error, "agent: revoked");
      assert.equal(r.seller.seen.length, before);
    } finally { await done(r); }
  });

  // ---- ready-made agents
  it("runs: 404 without templates; a run records its steps and result; one at a time per agent", async () => {
    const none = await rig();
    try {
      assert.deepEqual((await none.adm("GET", "/admin/state")).json.templates, []);
      assert.equal((await none.adm("GET", "/admin/runs")).status, 404);
      assert.equal((await none.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "x" })).status, 404);
    } finally { await done(none); }

    let release: () => void = () => {};
    const gate = new Promise<void>((res) => { release = res; });
    const seen: string[] = [];
    const templates: AgentTemplates = {
      list: [{ id: "researcher", name: "Researcher", about: "buys notes" }],
      run: async (template, agent, task, onStep) => {
        seen.push(`${template}|${agent}|${task}`);
        if (task === "explode") throw new Error("secret detail");
        onStep({ kind: "bought", title: "T".repeat(500), host: "h.example", usd: "0.01", detail: "paid and delivered" });
        await gate;
        onStep({ kind: "stopped", title: "Second", host: "h.example", usd: "5.00", detail: "CAP: above cap" });
        return { receipt: { paidUsd: "0.01" } };
      },
    };
    const r = await rig({ templates });
    try {
      assert.deepEqual((await r.adm("GET", "/admin/state")).json.templates, [{ id: "researcher", name: "Researcher", about: "buys notes" }]);
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "x" }, null)).status, 401);
      for (const bad of [{ agent: "nobody", template: "researcher", task: "x" }, { agent: "agent-1", template: "other", task: "x" }, { agent: "agent-1", template: "researcher", task: "  " }, { agent: "agent-1", template: "researcher", task: "x".repeat(201) }, { agent: "agent-1", template: "researcher" }]) {
        assert.equal((await r.adm("POST", "/admin/runs", bad)).status, 400, JSON.stringify(bad).slice(0, 60));
      }
      assert.equal(seen.length, 0);

      const started = await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: " solar\npanels " });
      assert.equal(started.status, 200);
      assert.equal(started.json.task, "solar panels");
      assert.equal(started.json.done, false);
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "second" })).status, 409);
      await sleep(20);
      let list = (await r.adm("GET", "/admin/runs")).json.runs;
      assert.equal(list.length, 1);
      assert.equal(list[0].steps.length, 1);
      assert.equal(list[0].steps[0].title.length, 80);
      release();
      await sleep(20);
      list = (await r.adm("GET", "/admin/runs")).json.runs;
      assert.equal(list[0].done, true);
      assert.equal(list[0].error, null);
      assert.deepEqual(list[0].steps.map((s: any) => s.kind), ["bought", "stopped"]);
      assert.deepEqual(list[0].result, { receipt: { paidUsd: "0.01" } });
      assert.deepEqual(seen, ["researcher|agent-1|solar panels"]);

      const failed = await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "explode" });
      assert.equal(failed.status, 200);
      await sleep(20);
      list = (await r.adm("GET", "/admin/runs")).json.runs;
      assert.equal(list.length, 2);
      assert.equal(list[0].error, "the run failed");
      assert.equal(JSON.stringify(list).includes("secret detail"), false);

      assert.equal((await r.adm("DELETE", "/admin/agents/agent-1")).status, 200);
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "x" })).json.error, "agent: revoked");
    } finally { await done(r); }
  });

  // ---- owner alerts
  const HOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEF";
  const fakeNet = () => {
    const texts: string[] = [];
    const f = (async (_u: any, init: any) => { texts.push(JSON.parse(init.body).content); return new Response("ok", { status: 200 }); }) as typeof fetch;
    return { texts, f };
  };

  it("a scheduled run tells the owner how it went; a run started by hand and a Watcher do not", async () => {
    const run = (result: unknown, error: string | null = null): Run => ({ id: "r", agent: "a", template: "researcher", task: "t", started: 1, ended: 2, done: true, error, steps: [], result });
    assert.equal(runDigest(run({ receipt: { paidUsd: "0.04", bought: 3, stopped: 1, undelivered: 0, cached: 2 } })), "$0.04 paid, 3 bought, 2 from cache, 1 stopped by the firewall");
    assert.equal(runDigest(run({ receipt: { paidUsd: "0.01", bought: 0, undelivered: 1 }, error: "no listing delivered" })), "$0.01 paid, 1 paid and not delivered, ended early: no listing delivered");
    assert.equal(runDigest(run({ receipt: { paidUsd: "<b>" } })), "$0.00 paid");
    assert.equal(runDigest(run(null, "the run failed")), "the run failed");
    assert.equal(runDigest(run({ kind: "watcher", receipt: { paidUsd: "0.01", changed: 1 } })), null);

    const net = fakeNet();
    const templates: AgentTemplates = {
      list: [{ id: "researcher", name: "Researcher", about: "buys notes" }, { id: "watcher", name: "Watcher", about: "looks again" }],
      run: async (template) => (template === "watcher" ? { kind: "watcher", receipt: { paidUsd: "0.01", checked: 1, changed: 1 } } : { receipt: { paidUsd: "0.03", bought: 2, stopped: 1 } }),
    };
    const r = await rig({ templates, notifier: { fetch: net.f } });
    try {
      await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK });
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "by hand" })).status, 200);
      await sleep(20);
      assert.deepEqual(net.texts, []);
      const a = await r.adm("POST", "/admin/schedules", { agent: "agent-1", template: "researcher", task: "daily news", every_s: 3600 });
      assert.equal(r.fw.tickSchedules(a.json.next + 5), 1);
      await sleep(30);
      assert.deepEqual(net.texts, ['Scheduled run: agent-1, "daily news": $0.03 paid, 2 bought, 1 stopped by the firewall. Open the console, Agents, to read it.']);
      const b = await r.adm("POST", "/admin/schedules", { agent: "agent-1", template: "watcher", task: "river", every_s: 3600 });
      assert.equal(r.fw.tickSchedules(b.json.next + 5), 1);
      await sleep(30);
      assert.equal(net.texts.length, 1);
      assert.deepEqual((await r.adm("GET", "/admin/alerts/log")).json.log.map((x: any) => [x.type, x.task, x.ok]), [["run", "daily news", true]]);
    } finally { await done(r); }
  });

  it("watchesOf: one entry per agent, template and task; looks oldest first; schedules joined", () => {
    const run = (id: string, started: number, task: string, result: unknown, over: Partial<Run> = {}): Run =>
      ({ id, agent: "a", template: "watcher", task, started, ended: started + 1, done: true, error: null, steps: [], result, ...over });
    const look = (value: string, met: boolean, changed: number, first = 0) =>
      ({ kind: "watcher", field: "level", value, met, receipt: { checked: 1, changed, first, paidUsd: "0.01" } });
    const runs: Run[] = [
      run("r6", 600, "river | level > 4", { kind: "watcher", receipt: { checked: 0, changed: 0, first: 0 }, error: "stopped" }),
      run("r5", 500, "river | level > 4", look("4.6", true, 1)),
      run("r4", 400, "notes", { kind: "researcher", receipt: {} }, { template: "researcher" }),
      run("r3", 300, "river | level > 4", look("3.9", false, 0)),
      run("r2", 200, "river | level > 4", look("3.9", false, 0), { agent: "b" }),
      run("r1", 100, "news", { kind: "watcher", receipt: { checked: 1, changed: 0, first: 1 } }),
      run("r0", 50, "river | level > 4", look("9", true, 1), { done: false }),
    ];
    const sched = (id: string, over: Partial<Schedule>): Schedule =>
      ({ id, agent: "a", template: "watcher", task: "river | level > 4", every_s: 3600, enabled: true, created: 1, next: 4200, last: null, lastAt: null, ...over });
    const out = watchesOf(runs, [sched("s1", { enabled: false }), sched("s2", {}), sched("s3", { task: "tide" }), sched("s4", { template: "shopper", task: "socks" })]);
    assert.deepEqual(out.map((w) => `${w.agent}|${w.task}`), ["a|river | level > 4", "b|river | level > 4", "a|news", "a|tide"]);
    const river = out[0]!;
    assert.equal(river.looks, 3);
    assert.equal(river.field, "level");
    assert.equal(river.last?.id, "r6");
    assert.deepEqual(river.points, [
      { id: "r3", ts: 300, value: "3.9", met: false, state: "same", paid: "0.01" },
      { id: "r5", ts: 500, value: "4.6", met: true, state: "changed", paid: "0.01" },
      { id: "r6", ts: 600, value: null, met: null, state: "none", paid: "0" },
    ]);
    assert.deepEqual(river.schedule, { id: "s2", every_s: 3600, enabled: true, next: 4200 });
    assert.equal(out[1]!.schedule, null);
    assert.deepEqual(out[2]!.points, [{ id: "r1", ts: 100, value: null, met: null, state: "first", paid: "0" }]);
    assert.deepEqual({ ...out[3]!, schedule: out[3]!.schedule?.id }, { agent: "a", template: "watcher", task: "tide", field: null, looks: 0, points: [], last: null, schedule: "s3" });

    const many = Array.from({ length: 40 }, (_, i) => run(`m${i}`, 1000 - i, "river", look(String(i), false, 0)));
    const long = watchesOf(many, [])[0]!;
    assert.equal(long.looks, 40);
    assert.equal(long.points.length, 30);
    assert.equal(long.points[29]!.id, "m0");
    assert.equal(long.points[0]!.id, "m29");
  });

  it("watches: 404 without templates; finished Watcher runs and a schedule come back as one watch", async () => {
    const none = await rig();
    try { assert.equal((await none.adm("GET", "/admin/watches")).status, 404); } finally { await done(none); }
    let level = 3;
    const forgotten: string[] = [];
    const templates: AgentTemplates = {
      list: [{ id: "watcher", name: "Watcher", about: "buys the same answer again" }],
      forget: (t, a, task) => { forgotten.push(`${t}|${a}|${task}`); },
      run: async (_t, _a, task) => {
        level += 1;
        return { kind: "watcher", task, notes: [], field: "level", value: String(level), met: level > 4, receipt: { checked: 1, changed: level === 5 ? 1 : 0, first: level === 4 ? 1 : 0, paidUsd: "0.01" } };
      },
    };
    const r = await rig({ templates });
    try {
      assert.equal((await r.adm("GET", "/admin/watches", undefined, null)).status, 401);
      assert.deepEqual((await r.adm("GET", "/admin/watches")).json, { watches: [] });
      for (let i = 0; i < 2; i++) {
        assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "watcher", task: "river | level > 4" })).status, 200);
        await sleep(15);
      }
      assert.equal((await r.adm("POST", "/admin/schedules", { agent: "agent-1", template: "watcher", task: "river | level > 4", every_s: 3600 })).status, 200);
      const list = (await r.adm("GET", "/admin/watches")).json.watches;
      assert.equal(list.length, 1);
      assert.equal(list[0].looks, 2);
      assert.deepEqual(list[0].points.map((q: any) => [q.value, q.met, q.state, q.paid]), [["4", false, "first", "0.01"], ["5", true, "changed", "0.01"]]);
      assert.equal(list[0].last.result.value, "5");
      assert.equal(list[0].schedule.every_s, 3600);

      // forgetting a watch takes its looks and its schedule, and nothing else
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "watcher", task: "tide" })).status, 200);
      await sleep(15);
      const w = { agent: "agent-1", template: "watcher", task: "river | level > 4" };
      assert.equal((await r.adm("POST", "/admin/watches/forget", w, null)).status, 401);
      assert.equal((await r.adm("POST", "/admin/watches/forget", { agent: "agent-1", template: "watcher" })).status, 400);
      assert.equal((await r.adm("POST", "/admin/watches/forget", { ...w, task: "nothing" })).status, 404);
      assert.deepEqual((await r.adm("POST", "/admin/watches/forget", w)).json, { runs: 2, schedules: 1 });
      assert.deepEqual(forgotten, ["watcher|agent-1|river | level > 4"]);
      assert.deepEqual((await r.adm("GET", "/admin/watches")).json.watches.map((x: any) => x.task), ["tide"]);
      assert.deepEqual((await r.adm("GET", "/admin/schedules")).json, { schedules: [] });
      const kept = fs.readFileSync(path.join(path.dirname(r.logPath), "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).task);
      assert.deepEqual(kept, ["tide"]);
      assert.equal((await r.adm("POST", "/admin/watches/forget", w)).status, 404);
    } finally { await done(r); }
  });

  it("run history: finished runs are written next to the state file, filtered by agent and limit", async () => {
    const templates: AgentTemplates = {
      list: [{ id: "researcher", name: "Researcher", about: "buys notes" }],
      run: async (_t, _a, task) => ({ task, notes: [{ title: "N", text: "x".repeat(5000), host: "h.example" }], receipt: { paidUsd: "0.01" } }),
    };
    const r = await rig({ templates });
    const file = path.join(path.dirname(r.logPath), "runs.jsonl");
    try {
      assert.equal(fs.existsSync(file), false);
      await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "0.05", cap_usd: null });
      for (const [agent, task] of [["agent-1", "one"], ["second", "two"], ["agent-1", "three"]]) {
        assert.equal((await r.adm("POST", "/admin/runs", { agent, template: "researcher", task })).status, 200);
        await sleep(15);
      }
      const all = (await r.adm("GET", "/admin/runs")).json.runs;
      assert.deepEqual(all.map((x: any) => x.task), ["three", "two", "one"]);
      assert.ok(all.every((x: any) => x.done && typeof x.ended === "number" && x.ended >= x.started));
      assert.deepEqual((await r.adm("GET", "/admin/runs?agent=agent-1")).json.runs.map((x: any) => x.task), ["three", "one"]);
      assert.deepEqual((await r.adm("GET", "/admin/runs?limit=1")).json.runs.map((x: any) => x.task), ["three"]);
      assert.deepEqual((await r.adm("GET", "/admin/runs?agent=nobody")).json.runs, []);
      for (const bad of ["0", "201", "x", "1.5"]) assert.equal((await r.adm("GET", `/admin/runs?limit=${bad}`)).status, 400, bad);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      const text = fs.readFileSync(file, "utf8");
      assert.equal(text.trimEnd().split("\n").length, 3);
      // what a restart would load: the same three, newest first, with long notes cut
      const back = parseRuns(text);
      assert.deepEqual(back.map((x) => x.task), ["three", "two", "one"]);
      assert.equal((back[0]!.result as any).notes[0].text.length, 1000);
      assert.equal((back[0]!.result as any).receipt.paidUsd, "0.01");
    } finally { await done(r); }
  });

  it("schedules: created, run when due as the agent, skipped with a reason, paused, deleted, kept in a file", async () => {
    let release: () => void = () => {};
    const seen: string[] = [];
    const templates: AgentTemplates = {
      list: [{ id: "researcher", name: "Researcher", about: "buys notes" }],
      run: async (template, agent, task) => {
        seen.push(`${template}|${agent}|${task}`);
        if (task === "slow") await new Promise<void>((res) => { release = res; });
        return { receipt: { paidUsd: "0.00" } };
      },
    };
    const none = await rig();
    try {
      assert.equal((await none.adm("GET", "/admin/schedules")).status, 404);
      assert.equal((await none.adm("POST", "/admin/schedules", { agent: "agent-1", template: "researcher", task: "x", every_s: 3600 })).status, 404);
      assert.equal(none.fw.tickSchedules(), 0);
    } finally { await done(none); }

    const r = await rig({ templates });
    const file = path.join(path.dirname(r.logPath), "schedules.json");
    try {
      assert.deepEqual((await r.adm("GET", "/admin/schedules")).json, { schedules: [] });
      assert.equal((await r.adm("POST", "/admin/schedules", { agent: "agent-1", template: "researcher", task: "x", every_s: 3600 }, null)).status, 401);
      const ok = { agent: "agent-1", template: "researcher", task: "daily news", every_s: 3600 };
      for (const bad of [{ ...ok, agent: "nobody" }, { ...ok, template: "x" }, { ...ok, task: "" }, { ...ok, task: "y".repeat(201) }, { ...ok, every_s: 299 }, { ...ok, every_s: 7 * 86400 + 1 }, { ...ok, every_s: 3600.5 }, { ...ok, every_s: "3600" }, {}]) {
        assert.equal((await r.adm("POST", "/admin/schedules", bad)).status, 400, JSON.stringify(bad).slice(0, 70));
      }
      assert.equal(fs.existsSync(file), false);

      const t0 = Math.floor(Date.now() / 1000);
      const made = await r.adm("POST", "/admin/schedules", ok);
      assert.equal(made.status, 200);
      const id = made.json.id as string;
      assert.equal(made.json.enabled, true);
      assert.equal(made.json.last, null);
      assert.ok(made.json.next >= t0 + 3600 && made.json.next <= t0 + 3602);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(parseSchedules(fs.readFileSync(file, "utf8")).map((x) => x.task), ["daily news"]);

      // not due yet: creating a schedule runs nothing
      assert.equal(r.fw.tickSchedules(), 0);
      assert.deepEqual(seen, []);
      // due: it runs once as that agent and the next time moves one interval on
      const due = made.json.next + 5;
      assert.equal(r.fw.tickSchedules(due), 1);
      await sleep(15);
      assert.deepEqual(seen, ["researcher|agent-1|daily news"]);
      assert.equal(r.fw.tickSchedules(due), 0);
      let list = (await r.adm("GET", "/admin/schedules")).json.schedules;
      assert.equal(list[0].last, "ran");
      assert.equal(list[0].lastAt, due);
      assert.equal(list[0].next, due + 3600);
      const runs = (await r.adm("GET", "/admin/runs")).json.runs;
      assert.equal(runs[0].schedule, id);
      assert.equal(runs[0].task, "daily news");

      // the agent is busy with another task: skipped with the reason, tried again one interval later
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "slow" })).status, 200);
      assert.equal(r.fw.tickSchedules(due + 3600), 0);
      list = (await r.adm("GET", "/admin/schedules")).json.schedules;
      assert.equal(list[0].last, "skipped: this agent is already running a task");
      assert.equal(list[0].next, due + 7200);
      release();
      await sleep(15);

      // paused: never runs; resumed: the interval counts from now
      assert.equal((await r.adm("PUT", `/admin/schedules/${id}`, { enabled: "no" })).status, 400);
      assert.equal((await r.adm("PUT", "/admin/schedules/ffff", { enabled: false })).status, 404);
      assert.equal((await r.adm("PUT", `/admin/schedules/${id}`, { enabled: false })).json.enabled, false);
      assert.equal(r.fw.tickSchedules(due + 999999), 0);
      const t1 = Math.floor(Date.now() / 1000);
      const on = (await r.adm("PUT", `/admin/schedules/${id}`, { enabled: true })).json;
      assert.ok(on.enabled && on.next >= t1 + 3600 && on.next <= t1 + 3602);

      // a revoked agent's schedule is skipped, not run
      await r.adm("POST", "/admin/agents", { id: "temp", budget_usd: "0.05", cap_usd: null });
      const second = (await r.adm("POST", "/admin/schedules", { agent: "temp", template: "researcher", task: "other", every_s: 300 })).json;
      assert.equal((await r.adm("DELETE", "/admin/agents/temp")).status, 200);
      assert.equal(r.fw.tickSchedules(second.next + 1), 0);
      list = (await r.adm("GET", "/admin/schedules")).json.schedules;
      assert.equal(list[1].last, "skipped: agent: revoked");

      // at most 20; delete removes it from the list and the file
      for (let i = list.length; i < 20; i++) assert.equal((await r.adm("POST", "/admin/schedules", { ...ok, task: `n${i}` })).status, 200);
      assert.equal((await r.adm("POST", "/admin/schedules", ok)).status, 400);
      const del = await r.adm("DELETE", `/admin/schedules/${id}`);
      assert.equal(del.status, 200);
      assert.equal(del.json.schedules.length, 19);
      assert.equal((await r.adm("DELETE", `/admin/schedules/${id}`)).status, 404);
      assert.equal(parseSchedules(fs.readFileSync(file, "utf8")).some((x) => x.id === id), false);
    } finally { release(); await done(r); }
  });

  it("parseSchedules drops what is not a schedule", () => {
    const good = { id: "a1", agent: "a", template: "researcher", task: "t", every_s: 3600, enabled: true, created: 1, next: 2, last: null, lastAt: null };
    const text = JSON.stringify([good, { ...good, id: "" }, { ...good, every_s: 10 }, { ...good, next: -1 }, { ...good, task: "x".repeat(201) }, null, "x", { ...good, id: "b2", enabled: "yes", last: "ran", lastAt: 9 }]);
    assert.deepEqual(parseSchedules(text), [good, { ...good, id: "b2", enabled: false, last: "ran", lastAt: 9 }]);
    assert.deepEqual(parseSchedules("not json"), []);
    assert.deepEqual(parseSchedules("{}"), []);
    assert.equal(parseSchedules(JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ ...good, id: `s${i}` })))).length, 20);
  });

  it("runLine and parseRuns: bounded lines, bad lines skipped, newest first, at most max", () => {
    const run = (i: number, over: Partial<Run> = {}): Run => ({ id: `r${i}`, agent: "a", template: "researcher", task: `t${i}`, started: 1000 + i, ended: 1001 + i, done: true, error: null,
      steps: [{ kind: "bought", title: "T", host: "h.example", usd: "0.01", detail: "paid and delivered" }], result: { receipt: {} }, ...over });
    const big = run(1, { result: { notes: Array.from({ length: 200 }, () => ({ title: "N", text: "y".repeat(900), host: "h" })), receipt: { paidUsd: "1" } } });
    const line = runLine(big);
    assert.ok(Buffer.byteLength(line) <= 64 * 1024);
    assert.deepEqual((JSON.parse(line).result as any).notes, []);
    assert.equal((JSON.parse(line).result as any).receipt.paidUsd, "1");
    assert.equal(JSON.parse(runLine(run(2, { result: "z".repeat(70000) }))).result, null);
    assert.equal(runLine(run(3)).includes("\n"), false);
    const text = [runLine(run(1)), "not json", "{}", JSON.stringify({ id: 5, agent: "a" }), "", runLine(run(2, { error: "the run failed", result: null })), JSON.stringify({ ...run(3), steps: "nope" }), runLine(run(4))].join("\n");
    const got = parseRuns(text);
    assert.deepEqual(got.map((x) => x.id), ["r4", "r2", "r1"]);
    assert.equal(got[1]!.error, "the run failed");
    assert.equal(got[0]!.done, true);
    assert.deepEqual(parseRuns(text, 2).map((x) => x.id), ["r4", "r2"]);
    assert.deepEqual(parseRuns(""), []);
    const odd = parseRuns(JSON.stringify({ ...run(9), ended: "soon", steps: [null, { kind: "k".repeat(500) }] }));
    assert.equal(odd[0]!.ended, null);
    assert.deepEqual(odd[0]!.steps, [{ kind: "k".repeat(160), title: "", host: "", usd: "", detail: "" }]);
  });

  it("new seller limit: small first payments only, the ordinary cap after one delivery; set and cleared through the rules", async () => {
    const r = await rig();
    const u = (p: string) => `http://${r.seller.host}${p}`;
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.rules.new_seller_cap_usd, null);
      for (const bad of ["0", "1", "2", 0.005, "abc", true]) assert.equal((await r.adm("PUT", "/admin/rules", { new_seller_cap_usd: bad })).status, 400, String(bad));
      const set = await r.adm("PUT", "/admin/rules", { new_seller_cap_usd: "0.005" });
      assert.equal(set.status, 200);
      assert.equal(set.json.rules.new_seller_cap_usd, "0.005");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.new_seller_cap_usd, "0.005");
      // lowering the cap to the new-seller limit or below is refused: the limit must stay below the cap
      assert.equal((await r.adm("PUT", "/admin/rules", { cap_usd: "0.005" })).status, 400);

      // $0.01 to a seller that never delivered: refused, nothing signed
      const first = await r.call(u("/big"));
      assert.equal(first.json.refused?.code, "NEW_SELLER");
      assert.equal(r.paidCount(), 0);
      // $0.004 is under the limit: paid and delivered
      r.seller.price.set("/small", [req({ amount: "4000" })]);
      const small = await r.call(u("/small"));
      assert.equal(small.json.paid?.usd6, "4000");
      assert.equal(small.json.body, "paid content");
      // the seller has delivered once: $0.01 goes through
      assert.equal((await r.call(u("/big"))).json.paid?.usd6, "10000");
      assert.equal(r.paidCount(), 2);
      const log = readLog(r);
      assert.deepEqual(log.map((e: any) => e.code ?? "ok"), ["NEW_SELLER", "ok", "ok"]);

      const off = await r.adm("PUT", "/admin/rules", { new_seller_cap_usd: null });
      assert.equal(off.json.rules.new_seller_cap_usd, null);
      assert.equal("new_seller_cap_usd" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy, false);
    } finally { await done(r); }
  });

  it("new seller limit: a seller that takes the first small payment and delivers nothing stays limited", async () => {
    const r = await rig({ policy: { new_seller_cap_usd: "0.005" } });
    const u = (p: string) => `http://${r.seller.host}${p}`;
    try {
      r.seller.price.set("/small", [req({ amount: "4000" })]);
      r.seller.empty.add("/small");
      const lost = await r.call(u("/small"));
      assert.equal(lost.json.paid?.usd6, "4000");
      assert.equal(lost.json.body.trim(), "");
      const e = readLog(r)[0];
      assert.equal(e.delivered, false);
      assert.equal(e.sellerError, "empty_response");
      assert.equal(r.fw.firewall.summaryOf(1).undelivered, 1);
      assert.equal((await r.call(u("/big"))).json.refused?.code, "NEW_SELLER");
    } finally { await done(r); }
  });

  it("price memory: the same address asking far more than last time is refused; the query does not make it new", async () => {
    const r = await rig();
    const u = (p: string) => `http://${r.seller.host}${p}`;
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.rules.max_price_jump, null);
      for (const bad of [0.5, 1001, "2", true]) assert.equal((await r.adm("PUT", "/admin/rules", { max_price_jump: bad })).status, 400, String(bad));
      // off: any price up to the cap is paid, and remembered
      assert.equal((await r.call(u("/data?n=1"))).json.paid?.usd6, "10000");
      r.seller.price.set("/data", [req({ amount: "90000" })]);
      assert.equal((await r.call(u("/data?n=2"))).json.paid?.usd6, "90000");

      const set = await r.adm("PUT", "/admin/rules", { max_price_jump: 2 });
      assert.equal(set.json.rules.max_price_jump, 2);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).max_price_jump, 2);
      // last delivered price is $0.09: exactly twice is allowed, one atom more is not
      r.seller.price.set("/data", [req({ amount: "180000" })]);
      assert.equal((await r.call(u("/data?n=3"))).json.paid?.usd6, "180000");
      r.seller.price.set("/data", [req({ amount: "360001" })]);
      const paidBefore = r.paidCount();
      const jump = await r.call(u("/data?n=4"));
      assert.equal(jump.json.refused?.code, "PRICE_JUMP");
      assert.equal(jump.json.refused?.reason, "asks $0.360001, last time this address cost $0.18");
      assert.equal(r.paidCount(), paidBefore);
      const e = readLog(r).at(-1);
      assert.equal(e.code, "PRICE_JUMP");
      assert.equal(e.allow, false);
      // a cheaper quote is fine and becomes the new memory; another address on the same host has no memory
      r.seller.price.set("/data", [req({ amount: "5000" })]);
      assert.equal((await r.call(u("/data?n=5"))).json.paid?.usd6, "5000");
      r.seller.price.set("/data", [req({ amount: "10001" })]);
      assert.equal((await r.call(u("/data?n=6"))).json.refused?.code, "PRICE_JUMP");
      r.seller.price.set("/other", [req({ amount: "900000" })]);
      assert.equal((await r.call(u("/other"))).json.paid?.usd6, "900000");

      const off = await r.adm("PUT", "/admin/rules", { max_price_jump: null });
      assert.equal(off.json.rules.max_price_jump, null);
      assert.equal("max_price_jump" in JSON.parse(fs.readFileSync(r.file, "utf8")), false);
      assert.equal((await r.call(u("/data?n=7"))).json.paid?.usd6, "10001");
    } finally { await done(r); }
  });

  it("price memory: a purchase that was not delivered is not remembered as the price", async () => {
    const r = await rig({ extra: { max_price_jump: 2 } });
    const u = (p: string) => `http://${r.seller.host}${p}`;
    try {
      r.seller.price.set("/d", [req({ amount: "1000" })]);
      r.seller.empty.add("/d");
      assert.equal((await r.call(u("/d?n=1"))).json.paid?.usd6, "1000");
      r.seller.empty.delete("/d");
      r.seller.price.set("/d", [req({ amount: "50000" })]);
      assert.equal((await r.call(u("/d?n=2"))).json.paid?.usd6, "50000");
      r.seller.price.set("/d", [req({ amount: "100001" })]);
      assert.equal((await r.call(u("/d?n=3"))).json.refused?.code, "PRICE_JUMP");
    } finally { await done(r); }
  });

  it("the same paid address asked for twice at once is paid once; the second answer comes from the cache", async () => {
    const r = await rig({ extra: { cache_ttl_s: 60 } });
    const u = `http://${r.seller.host}/report`;
    try {
      r.seller.slow.ms = 150;
      const [a, b, c] = await Promise.all([r.call(u), r.call(u), r.call(u)]);
      assert.equal(r.paidCount(), 1);
      const kinds = [a, b, c].map((x) => (x.json.paid ? "paid" : x.json.cached ? "cached" : "other")).sort();
      assert.deepEqual(kinds, ["cached", "cached", "paid"]);
      for (const x of [a, b, c]) assert.equal(x.json.body, "paid content");
      assert.deepEqual(readLog(r).map((e: any) => (e.cached ? "cached" : "paid")).sort(), ["cached", "cached", "paid"]);
      assert.equal(r.seller.slow.peak, 1); // the seller never held two paid requests for it
      // different addresses do not wait for each other: the seller holds both paid requests at the same moment
      r.seller.seen.length = 0;
      r.seller.slow.peak = 0;
      r.seller.slow.ms = 0;
      r.seller.slow.until = 2; // the first paid answer waits for the second request to arrive
      await Promise.all([r.call(`${u}?n=1`), r.call(`${u}?n=2`)]);
      assert.equal(r.paidCount(), 2);
      assert.equal(r.seller.slow.peak, 2, "two different addresses were served one after the other");
    } finally { await done(r); }
  });

  it("two requests at once for an address that is not delivered: both pay, one after the other; without a cache nothing waits", async () => {
    const r = await rig({ extra: { cache_ttl_s: 60 } });
    const u = `http://${r.seller.host}/lost`;
    try {
      r.seller.empty.add("/lost");
      r.seller.slow.ms = 60;
      const [a, b] = await Promise.all([r.call(u), r.call(u)]);
      assert.equal(r.paidCount(), 2); // nothing was delivered, so there was nothing to share
      assert.ok(a.json.paid && b.json.paid);
    } finally { await done(r); }
    const plain = await rig(); // cache off: the old behaviour, every request pays
    try {
      plain.seller.slow.ms = 60;
      const u2 = `http://${plain.seller.host}/x`;
      await Promise.all([plain.call(u2), plain.call(u2)]);
      assert.equal(plain.paidCount(), 2);
    } finally { await done(plain); }
  });

  it("shared purchases: off by default; when on, another agent gets the cached answer and the log says who paid", async () => {
    const r = await rig({ extra: { cache_ttl_s: 60 } });
    const u = `http://${r.seller.host}/data`;
    try {
      const made = await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null });
      const second = made.json.token as string;
      assert.equal((await r.adm("GET", "/admin/state")).json.rules.share_cache, false);
      // off: each agent pays for its own copy
      assert.equal((await r.call(u)).json.paid?.usd6, "10000");
      assert.equal((await r.call(u, second)).json.paid?.usd6, "10000");
      assert.equal(r.paidCount(), 2);

      assert.equal((await r.adm("PUT", "/admin/rules", { share_cache: "yes" })).status, 400);
      // How long a payment waits for the owner: 10 s to an hour, saved to the config.
      for (const v of [9, 3601, 1.5, "60", null]) assert.equal((await r.adm("PUT", "/admin/rules", { approval_timeout_s: v })).status, 400);
      const wait = await r.adm("PUT", "/admin/rules", { approval_timeout_s: 300 });
      assert.equal(wait.json.rules.approval_timeout_s, 300);
      assert.equal((await r.adm("GET", "/admin/state")).json.approval_timeout_s, 300);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).approval_timeout_s, 300);
      const on = await r.adm("PUT", "/admin/rules", { share_cache: true });
      assert.equal(on.json.rules.share_cache, true);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).share_cache, true);

      // on: the first agent buys a new address, the second gets it for nothing
      const first = await r.call(`${u}?n=2`);
      assert.equal(first.json.paid?.usd6, "10000");
      const reuse = await r.call(`${u}?n=2`, second);
      assert.equal(reuse.json.paid, null);
      assert.deepEqual({ usd6: reuse.json.cached?.usd6, from: reuse.json.cached?.from }, { usd6: "10000", from: "agent-1" });
      assert.equal(reuse.json.body, "paid content");
      assert.equal(r.paidCount(), 3);
      const e = readLog(r).at(-1);
      assert.deepEqual([e.agent, e.cached, e.cachedFrom], ["second", true, "agent-1"]);
      // the agent that paid sees its own copy without a "from"
      const own = await r.call(`${u}?n=2`);
      assert.equal(own.json.cached?.from, undefined);
      assert.equal(readLog(r).at(-1).cachedFrom, undefined);
      // the second agent's spend did not move
      assert.equal((await r.adm("GET", "/admin/activity?limit=50")).json.entries.filter((x: any) => x.agent === "second" && x.allow && !x.cached).length, 1);

      // two agents at once for a new address: one payment
      r.seller.slow.ms = 120;
      const before = r.paidCount();
      const [x, y] = await Promise.all([r.call(`${u}?n=3`), r.call(`${u}?n=3`, second)]);
      assert.equal(r.paidCount(), before + 1);
      assert.deepEqual([x, y].map((v) => (v.json.paid ? "paid" : "cached")).sort(), ["cached", "paid"]);

      // off again: the second agent pays for its own copy of an address the first one holds
      await r.adm("PUT", "/admin/rules", { share_cache: false, daily_budget_usd: null, weekly_budget_usd: null, monthly_budget_usd: null, host_budget_usd: null, host_daily_budget_usd: null });
      r.seller.slow.ms = 0;
      await r.call(`${u}?n=4`);
      assert.equal((await r.call(`${u}?n=4`, second)).json.paid?.usd6, "10000");
    } finally { await done(r); }
  });

  it("shared purchases: an agent limited to other hosts does not get a shared answer from this one", async () => {
    const NARROW = "tok-narrow-0123456789abcdef";
    const r = await rig({
      extra: { cache_ttl_s: 60, share_cache: true, agents: { [sha(TOKEN)]: "agent-1", [sha(NARROW)]: "narrow", [sha("tok-wide-0123456789abcdef")]: "wide" } },
      policy: { agents: { "agent-1": { budget_usd: "5" }, narrow: { budget_usd: "1", hosts: ["other.example"] }, wide: { budget_usd: "1" } } },
    });
    const u = `http://${r.seller.host}/data`;
    try {
      assert.equal((await r.call(u)).json.paid?.usd6, "10000");
      // an agent without a host list shares
      assert.equal((await r.call(u, "tok-wide-0123456789abcdef")).json.cached?.from, "agent-1");
      // the limited agent gets nothing from the cache and its own attempt is refused by its host list
      const no = await r.call(u, NARROW);
      assert.equal(no.json.cached, undefined);
      assert.equal(no.json.refused?.code, "HOST");
      assert.equal(no.json.body.includes("paid content"), false);
      assert.equal(r.paidCount(), 1);
    } finally { await done(r); }
  });

  it("reader key: write-only; state says only whether one is set; kept out of the config file", async () => {
    const r = await rig({ persisted: true });
    const key = "sk-test-reader-0123456789abcdef";
    const file = path.join(path.dirname(r.logPath), "anthropic.key");
    try {
      fs.rmSync(file, { force: true });
      assert.equal(r.fw.firewall.readerKey.status().source === "file", false);
      assert.equal((await r.adm("PUT", "/admin/reader", { key: "short" })).status, 400);
      assert.equal((await r.adm("PUT", "/admin/reader", {})).status, 400);
      assert.equal(fs.existsSync(file), false);
      const set = await r.adm("PUT", "/admin/reader", { key });
      assert.equal(set.status, 200);
      assert.deepEqual(set.json.reader, { configured: true, source: "file" });
      assert.equal(JSON.stringify(set.json).includes(key), false);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(r.fw.firewall.readerKey.get(), key);
      assert.equal(fs.readFileSync(r.file, "utf8").includes(key), false);
      const st = await r.adm("GET", "/admin/state");
      assert.equal(JSON.stringify(st.json).includes(key), false);
      const del = await r.adm("DELETE", "/admin/reader");
      assert.equal(del.status, 200);
      assert.equal(del.json.reader.source === "file", false);
      assert.equal(fs.existsSync(file), false);
    } finally { await done(r); }
  });

  it("alerts: off by default; the target is write-only and kept out of the config file", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.alerts, null);
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK }, null)).status, 401);
      assert.equal((await r.adm("POST", "/admin/alerts/test")).status, 400);
      assert.equal((await r.adm("GET", "/admin/alerts/log", undefined, null)).status, 401);
      assert.deepEqual((await r.adm("GET", "/admin/alerts/log")).json, { log: [] });
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: "https://evil.example/api/webhooks/1/abc" })).status, 400);
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK, extra: true })).status, 400);

      const put = await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK });
      assert.equal(put.status, 200);
      assert.deepEqual(put.json.alerts, { kind: "discord", where: "discord.com", sent: 0, failed: 0, last_error: null, quiet: null, held: 0, summaries: ["daily", "weekly", "monthly"], muted: [] });
      assert.equal((await r.adm("PUT", "/admin/alerts/quiet", { from: 22, to: 7 }, null)).status, 401);
      assert.equal((await r.adm("PUT", "/admin/alerts/quiet", { from: 7, to: 7 })).status, 400);
      assert.deepEqual((await r.adm("PUT", "/admin/alerts/quiet", { from: 22, to: 7 })).json.alerts.quiet, { from: 22, to: 7 });
      assert.equal((await r.adm("PUT", "/admin/alerts/quiet", null)).json.alerts.quiet, null);
      assert.equal(put.text.includes("abcdefghij"), false);
      assert.equal(fs.readFileSync(r.file, "utf8").includes("discord"), false);
      const stored = path.join(path.dirname(r.file), "notify.json");
      assert.equal(fs.statSync(stored).mode & 0o777, 0o600);

      const t = await r.adm("POST", "/admin/alerts/test");
      assert.deepEqual(t.json, { ok: true });
      // the two changes to the quiet hours above are told too (or held, at night), so only the test message is counted here
      const plain = () => net.texts.filter((x) => !x.startsWith("Rules changed in the console:") && !x.startsWith("While alerts were quiet:"));
      assert.equal(plain().length, 1);
      assert.ok((await r.adm("GET", "/admin/state")).json.alerts.sent >= 1);

      assert.equal((await r.adm("DELETE", "/admin/alerts")).json.alerts, null);
      assert.equal(fs.existsSync(stored), false);
    } finally { await done(r); }
  });

  it("alerts: a refusal, a waiting payment and an unanswered one reach the owner; the owner's own denial does not", async () => {
    const net = fakeNet();
    // Time enough for a busy machine to look at the waiting payment before it runs out.
    const r = await rig({ approveAbove: "0.30", timeoutMs: 2000, notifier: { fetch: net.f } });
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      r.seller.price.set("/huge", [req({ amount: "5000000" })]);
      for (let i = 0; i < 3; i++) assert.equal((await r.call(`http://${r.seller.host}/huge`)).json.refused?.code, "CAP");
      await sleep(30);
      assert.equal(net.texts.length, 1);
      assert.match(net.texts[0]!, /^Stopped: agent-1 to 127\.0\.0\.1:\d+, \$5\.00\. CAP: /);

      r.seller.price.set("/big", [req({ amount: "400000" })]);
      const denied = r.call(`http://${r.seller.host}/big`);
      const a = (await waitPending(r, 1))[0];
      await sleep(30);
      assert.equal(net.texts.length, 2);
      assert.match(net.texts[1]!, /^Approval needed: agent-1 wants to pay \$0\.40 to /);
      assert.equal((await r.adm("POST", `/admin/approvals/${a.id}`, { decision: "deny" })).status, 200);
      assert.equal((await denied).json.refused?.reason, "owner denied");
      await sleep(30);
      assert.equal(net.texts.length, 2);

      r.seller.price.set("/big2", [req({ amount: "400000" })]);
      const late = await r.call(`http://${r.seller.host}/big2`);
      assert.equal(late.json.refused?.reason, "no answer in time");
      await sleep(30);
      assert.equal(net.texts.length, 4);
      assert.match(net.texts[3]!, /APPROVAL: no answer in time/);
      assert.equal(r.paidCount(), 0);
    } finally { await done(r); }
  });

  it("alerts: the payment that takes an agent to 80% of its budget warns the owner once, before the stop", async () => {
    const net = fakeNet();
    const r = await rig({ agentBudget: "0.05", notifier: { fetch: net.f } });
    try {
      // alerts off: nothing is sent whatever is spent
      assert.equal((await r.call(`http://${r.seller.host}/p0`)).json.paid?.usd6, "10000");
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      for (const p of ["/p1", "/p2"]) assert.equal((await r.call(`http://${r.seller.host}${p}`)).json.paid?.usd6, "10000");
      await sleep(30);
      assert.equal(net.texts.length, 0);
      assert.equal((await r.call(`http://${r.seller.host}/p3`)).json.paid?.usd6, "10000");
      await sleep(30);
      assert.deepEqual(net.texts, ["Budget warning: agent-1 has used 80% of its budget, $0.04 of $0.05 in the current window. At 100% its payments stop. Raise it in the console, Agents."]);
      assert.equal((await r.call(`http://${r.seller.host}/p4`)).json.paid?.usd6, "10000");
      await sleep(30);
      assert.equal(net.texts.length, 1);
      assert.equal((await r.call(`http://${r.seller.host}/p5`)).json.refused?.code, "AGENT_BUDGET");
      await sleep(30);
      assert.equal(net.texts.length, 2);
      assert.match(net.texts[1]!, /^Stopped: agent-1 /);
      assert.equal(r.paidCount(), 5);
    } finally { await done(r); }
  });

  it("stop switch: while paused nothing is signed for any agent; free pages and cached answers still work; kept across a restart", async () => {
    const net = fakeNet();
    const r = await rig({ extra: { cache_ttl_s: 60 }, notifier: { fetch: net.f } });
    const u = (p: string) => `http://${r.seller.host}${p}`;
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.paused, false);
      for (const bad of [{}, { paused: "yes" }, { paused: 1 }, { paused: true, why: "x" }, []]) assert.equal((await r.adm("PUT", "/admin/pause", bad)).status, 400, JSON.stringify(bad));
      assert.equal((await r.adm("PUT", "/admin/pause", { paused: true }, null)).status, 401);
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      assert.equal((await r.call(u("/kept"))).json.paid?.usd6, "10000");
      const made = await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null });

      const on = await r.adm("PUT", "/admin/pause", { paused: true });
      assert.equal(on.status, 200);
      assert.deepEqual([on.json.paused, on.json.refused_waiting], [true, 0]);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).paused, true);

      for (const tok of [TOKEN, made.json.token as string]) {
        const no = await r.call(u("/new"), tok);
        assert.deepEqual([no.json.refused?.code, no.json.refused?.reason, no.json.paid], ["PAUSED", "payments are paused by the owner", null]);
      }
      assert.equal(r.paidCount(), 1);
      const e = readLog(r).at(-1);
      assert.deepEqual([e.allow, e.code, e.usd6], [false, "PAUSED", "10000"]);
      // what was already bought is still answered from the cache, and a free page is still fetched
      assert.equal((await r.call(u("/kept"))).json.cached?.usd6, "10000");
      const free = await r.call(u("/free"));
      assert.deepEqual([free.json.body, free.json.refused, free.json.paid], ["free content", null, null]);
      // the owner's own stop is not sent to the owner as an alert
      await sleep(30);
      // the pause itself is told as a change to the rules; the refusals it causes are not alerts
      assert.equal(net.texts.filter((t) => /PAUSED|paused/.test(t) && !t.startsWith("Rules changed in the console:")).length, 0);

      // a firewall started from the same config file is still paused
      assert.equal(loadConfig(r.file).paused, true);

      const off = await r.adm("PUT", "/admin/pause", { paused: false });
      assert.equal(off.json.paused, false);
      assert.equal("paused" in JSON.parse(fs.readFileSync(r.file, "utf8")), false);
      assert.equal((await r.call(u("/new"))).json.paid?.usd6, "10000");
      assert.equal(r.paidCount(), 2);
    } finally { await done(r); }
    assert.throws(() => { const f = path.join(tmpRoot, "bad-paused.json"); fs.writeFileSync(f, JSON.stringify({ paused: "yes" })); loadConfig(f); });
  });

  it("stop switch: a payment waiting for approval is refused when the pause starts, and its money is released", async () => {
    const r = await rig({ approveAbove: "0.30", agentBudget: "0.50" });
    try {
      r.seller.price.set("/big", [req({ amount: "400000" })]);
      const waitingCall = r.call(`http://${r.seller.host}/big`);
      assert.equal((await waitPending(r, 1)).length, 1);
      const on = await r.adm("PUT", "/admin/pause", { paused: true });
      assert.equal(on.json.refused_waiting, 1);
      assert.equal(on.json.pending, 0);
      const out = await waitingCall;
      assert.deepEqual([out.json.refused?.code, out.json.refused?.reason], ["PAUSED", "payments are paused by the owner"]);
      assert.equal(r.paidCount(), 0);
      assert.equal(readLog(r).at(-1).code, "PAUSED");
      // the reserved $0.40 is free again: after resuming, the same payment fits the $0.50 budget
      await r.adm("PUT", "/admin/pause", { paused: false });
      const again = r.call(`http://${r.seller.host}/big`);
      const list = await waitPending(r, 1);
      assert.equal((await r.adm("POST", `/admin/approvals/${list[0].id}`, { decision: "approve" })).status, 200);
      assert.equal((await again).json.paid?.usd6, "400000");
    } finally { await done(r); }
  });

  it("stop switch: scheduled runs are skipped and a manual run is refused while paused", async () => {
    const seen: string[] = [];
    const templates: AgentTemplates = { list: [{ id: "researcher", name: "Researcher", about: "buys notes" }], run: async (t, a, task) => { seen.push(task); return { receipt: { paidUsd: "0.00" } }; } };
    const r = await rig({ templates });
    try {
      const made = await r.adm("POST", "/admin/schedules", { agent: "agent-1", template: "researcher", task: "news", every_s: 3600 });
      const next = made.json.schedule?.next ?? made.json.next;
      await r.adm("PUT", "/admin/pause", { paused: true });
      const run = await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "now" });
      assert.equal(run.status, 409);
      assert.match(run.json.error, /paused/);
      assert.equal(r.fw.tickSchedules(next + 1), 0);
      assert.equal((await r.adm("GET", "/admin/schedules")).json.schedules[0].last, "skipped: payments are paused");
      assert.deepEqual(seen, []);
      await r.adm("PUT", "/admin/pause", { paused: false });
      assert.equal(r.fw.tickSchedules(next + 3601 + 1), 1);
      await sleep(20);
      assert.deepEqual(seen, ["news"]);
    } finally { await done(r); }
  });

  it("pause one agent: nothing is signed for it, the others keep paying; waiting approvals refused, runs and schedules skipped; kept in the config", async () => {
    const seen: string[] = [];
    const templates: AgentTemplates = { list: [{ id: "researcher", name: "Researcher", about: "buys notes" }], run: async (t, a, task) => { seen.push(task); return { receipt: { paidUsd: "0.00" } }; } };
    const r = await rig({ approveAbove: "0.30", agentBudget: "0.50", templates, extra: { cache_ttl_s: 60 } });
    const u = (p: string) => `http://${r.seller.host}${p}`;
    const limits = async (token: string) => ((await (await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${token}` } })).json()) as any).limits;
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      for (const bad of [{ paused: "yes" }, { paused: 1 }, { paused: null }]) assert.equal((await r.adm("PUT", "/admin/agents/agent-1", bad)).status, 400, JSON.stringify(bad));
      assert.equal((await r.adm("PUT", "/admin/agents/nobody", { paused: true })).status, 404);
      assert.equal((await r.call(u("/kept"))).json.paid?.usd6, "10000");
      const sched = await r.adm("POST", "/admin/schedules", { agent: "agent-1", template: "researcher", task: "news", every_s: 3600 });
      const next = sched.json.schedule?.next ?? sched.json.next;

      // a payment of this agent that waits for the owner is refused when the pause starts
      r.seller.price.set("/big", [req({ amount: "400000" })]);
      const waitingCall = r.call(u("/big"));
      assert.equal((await waitPending(r, 1)).length, 1);
      const on = await r.adm("PUT", "/admin/agents/agent-1", { paused: true });
      assert.equal(on.status, 200);
      assert.deepEqual([on.json.refused_waiting, on.json.pending, on.json.paused], [1, 0, false]);
      assert.deepEqual(on.json.agents.map((a: any) => [a.id, a.paused]), [["agent-1", true], ["second", false]]);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).pausedAgents, ["agent-1"]);
      assert.deepEqual(loadConfig(r.file).pausedAgents, ["agent-1"]);
      const out = await waitingCall;
      assert.deepEqual([out.json.refused?.code, out.json.refused?.reason], ["PAUSED", "this agent is paused by the owner"]);

      const no = await r.call(u("/new"));
      assert.deepEqual([no.json.refused?.code, no.json.refused?.reason, no.json.paid], ["PAUSED", "this agent is paused by the owner", null]);
      assert.deepEqual([readLog(r).at(-1).code, readLog(r).at(-1).agent], ["PAUSED", "agent-1"]);
      // the cache and free pages still answer it; the other agent is not touched
      assert.equal((await r.call(u("/kept"))).json.cached?.usd6, "10000");
      assert.equal((await r.call(u("/free"))).json.body, "free content");
      assert.equal((await r.call(u("/new"), second)).json.paid?.usd6, "10000");
      assert.equal(r.paidCount(), 2);
      const [mine, theirs] = [await limits(TOKEN), await limits(second)];
      assert.deepEqual([mine.paused, mine.canPayUsd6, theirs.paused], [true, "0", false]);
      assert.notEqual(theirs.canPayUsd6, "0");

      // its runs: a manual one is refused, a scheduled one is skipped; the other agent can run
      const run = await r.adm("POST", "/admin/runs", { agent: "agent-1", template: "researcher", task: "now" });
      assert.deepEqual([run.status, run.json.error], [409, "this agent is paused: resume it before running it"]);
      assert.equal(r.fw.tickSchedules(next + 1), 0);
      assert.equal((await r.adm("GET", "/admin/schedules")).json.schedules[0].last, "skipped: this agent is paused");
      assert.equal((await r.adm("POST", "/admin/runs", { agent: "second", template: "researcher", task: "other" })).status, 200);
      await sleep(20);
      assert.deepEqual(seen, ["other"]);

      // pausing twice changes nothing; resuming pays again and leaves no trace in the file
      await r.adm("PUT", "/admin/agents/agent-1", { paused: true });
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).pausedAgents, ["agent-1"]);
      const off = await r.adm("PUT", "/admin/agents/agent-1", { paused: false });
      assert.equal(off.json.agents[0].paused, false);
      assert.equal("pausedAgents" in JSON.parse(fs.readFileSync(r.file, "utf8")), false);
      assert.equal((await r.call(u("/new"))).json.paid?.usd6, "10000");
    } finally { await done(r); }
    assert.throws(() => { const f = path.join(tmpRoot, "bad-paused-agents.json"); fs.writeFileSync(f, JSON.stringify({ pausedAgents: "agent-1" })); loadConfig(f); });
  });

  it("auto pause: an agent refused N times in a row is paused by the firewall, the owner is told once, the file keeps it; a payment in between resets the count", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    const u = (p: string) => `http://${r.seller.host}${p}`;
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.rules.auto_pause_after, null);
      for (const bad of [1, 0, 2.5, "3", 1001, true]) assert.equal((await r.adm("PUT", "/admin/rules", { auto_pause_after: bad })).status, 400, String(bad));
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      r.seller.price.set("/huge", [req({ amount: "5000000" })]);

      // off: any number of refusals changes nothing
      for (let i = 0; i < 4; i++) assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.adm("GET", "/admin/state")).json.agents[0].paused, false);

      const set = await r.adm("PUT", "/admin/rules", { auto_pause_after: 3 });
      assert.equal(set.json.rules.auto_pause_after, 3);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).auto_pause_after, 3);
      assert.equal(loadConfig(r.file).auto_pause_after, 3);
      // the four refusals before the rule was on do count as a streak already running; a payment ends it
      assert.equal((await r.call(u("/ok1"))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.call(u("/ok2"))).json.paid?.usd6, "10000"); // two refusals, then a payment: the count starts again
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.adm("GET", "/admin/state")).json.agents[0].paused, false);
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP"); // the third in a row

      const st = (await r.adm("GET", "/admin/state")).json;
      assert.deepEqual(st.agents.map((a: any) => [a.id, a.paused, a.auto_paused_after]), [["agent-1", true, 3], ["second", false, null]]);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).pausedAgents, ["agent-1"]);
      const no = await r.call(u("/ok3"));
      assert.deepEqual([no.json.refused?.code, no.json.refused?.reason], ["PAUSED", "this agent is paused by the owner"]);
      // more refusals while paused do not pause or tell again; the other agent pays
      for (let i = 0; i < 4; i++) await r.call(u("/huge"));
      assert.equal((await r.call(u("/ok3"), second)).json.paid?.usd6, "10000");
      await sleep(40);
      const told = net.texts.filter((t) => /^Paused: /.test(t));
      assert.deepEqual(told, ["Paused: agent-1 was refused 3 times in a row, so the firewall paused it. Nothing is signed for it until you resume it in the console, Agents."]);

      // resumed by the owner: pays again, the note is gone, and it takes a full new streak to pause it again
      const off = await r.adm("PUT", "/admin/agents/agent-1", { paused: false });
      assert.deepEqual([off.json.agents[0].paused, off.json.agents[0].auto_paused_after], [false, null]);
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.call(u("/huge"))).json.refused?.code, "CAP");
      assert.equal((await r.adm("GET", "/admin/state")).json.agents[0].paused, false);
      assert.equal((await r.call(u("/ok3"))).json.paid?.usd6, "10000");

      const clear = await r.adm("PUT", "/admin/rules", { auto_pause_after: null });
      assert.equal(clear.json.rules.auto_pause_after, null);
      assert.equal("auto_pause_after" in JSON.parse(fs.readFileSync(r.file, "utf8")), false);
    } finally { await done(r); }
  });

  it("auto pause: the owner's own refusals (a denied approval) are not counted", async () => {
    const r = await rig({ approveAbove: "0.30", agentBudget: "5", extra: { auto_pause_after: 2 } });
    try {
      r.seller.price.set("/big", [req({ amount: "400000" })]);
      for (let i = 0; i < 3; i++) {
        const c = r.call(`http://${r.seller.host}/big`);
        const list = await waitPending(r, 1);
        await r.adm("POST", `/admin/approvals/${list[0].id}`, { decision: "deny" });
        assert.equal((await c).json.refused?.code, "APPROVAL");
      }
      assert.equal((await r.adm("GET", "/admin/state")).json.agents[0].paused, false);
    } finally { await done(r); }
  });

  it("report limits: the largest payment an agent can make right now follows the cap, both budgets, the daily limits and the stop switch", async () => {
    const r = await rig({ approveAbove: "0.50", policy: { budget_usd: "0.06", agents: { "agent-1": { budget_usd: "5", cap_usd: "0.04" } } } });
    const rep = async (token: string = TOKEN) => ((await (await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${token}` } })).json()) as any).limits;
    const u = (n: number) => `http://${r.seller.host}/l${n}`;
    try {
      // the agent's own per-payment limit is below the owner's; the shared budget is the tighter of the two budgets
      assert.deepEqual(await rep(), { paused: false, capUsd6: "40000", askAboveUsd6: "500000", windowLeftUsd6: "60000", dayLeftUsd6: null, canPayUsd6: "40000", why: null, resumesMs: null, endsMs: null, hours: null });
      const made = await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "0.02", cap_usd: null, daily_budget_usd: "0.03" });
      const second = made.json.token as string;
      assert.deepEqual(await rep(second), { paused: false, capUsd6: "1000000", askAboveUsd6: "500000", windowLeftUsd6: "20000", dayLeftUsd6: "30000", canPayUsd6: "20000", why: null, resumesMs: null, endsMs: null, hours: null });

      // what one agent spends leaves less in the shared budget for the other
      assert.equal((await r.call(u(1), second)).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(2), second)).json.paid?.usd6, "10000");
      assert.deepEqual(await rep(second), { paused: false, capUsd6: "1000000", askAboveUsd6: "500000", windowLeftUsd6: "0", dayLeftUsd6: "10000", canPayUsd6: "0", why: null, resumesMs: null, endsMs: null, hours: null });
      const one = await rep();
      assert.deepEqual([one.windowLeftUsd6, one.canPayUsd6], ["40000", "40000"]);
      // the number is honest: a payment of exactly that size is still allowed, and then nothing is left
      r.seller.price.set("/exact", [req({ amount: "40000" })]);
      assert.equal((await r.call(`http://${r.seller.host}/exact`)).json.paid?.usd6, "40000");
      assert.equal((await rep()).canPayUsd6, "0");
      assert.equal((await r.call(u(3))).json.refused?.code, "BUDGET");

      // a shared daily limit below everything else
      await r.adm("PUT", "/admin/rules", { budget_usd: "5", daily_budget_usd: "0.07" });
      const d = await rep();
      assert.deepEqual([d.windowLeftUsd6, d.dayLeftUsd6, d.canPayUsd6], ["4940000", "10000", "10000"]);

      // paused: nothing, whatever the limits say
      await r.adm("PUT", "/admin/pause", { paused: true });
      const p = await rep();
      assert.deepEqual([p.paused, p.canPayUsd6, p.dayLeftUsd6], [true, "0", "10000"]);
    } finally { await done(r); }
  });

  it("GET /admin/prices?since=: the addresses of any seller that delivered for more than the time before", async () => {
    const r = await rig({ policy: { cap_usd: "1" } });
    const u = (p: string, n: number) => `http://${r.seller.host}${p}?n=${n}`;
    try {
      assert.equal((await r.adm("GET", "/admin/prices?since=0", undefined, null)).status, 401);
      assert.equal((await r.adm("GET", "/admin/prices?since=soon")).status, 400);
      assert.deepEqual((await r.adm("GET", "/admin/prices?since=0")).json, { rises: [] });
      r.seller.price.set("/up", [req({ amount: "10000" })]);
      r.seller.price.set("/down", [req({ amount: "30000" })]);
      await r.call(u("/up", 1)); await r.call(u("/down", 1));
      assert.deepEqual((await r.adm("GET", "/admin/prices?since=0")).json.rises, [], "a first price is not a rise");
      r.seller.price.set("/up", [req({ amount: "20000" })]);
      r.seller.price.set("/down", [req({ amount: "10000" })]);
      await r.call(u("/up", 2)); await r.call(u("/down", 2));
      const rises = (await r.adm("GET", "/admin/prices?since=0")).json.rises;
      assert.deepEqual(rises.map((x: any) => [x.host, x.path, x.wasUsd, x.usd]), [[r.seller.host, "/up", "0.01", "0.02"]]);
      const later = Math.floor(Date.now() / 1000) + 60;
      assert.deepEqual((await r.adm("GET", `/admin/prices?since=${later}`)).json.rises, []);
    } finally { await done(r); }
  });

  it("an agent's daily limit for one seller: counted per agent and per seller, the other agent and the other seller are not touched", async () => {
    const r = await rig();
    const u = (n: number) => `http://${r.seller.host}/one${n}`;
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { seller_daily_budget_usd: "0" })).status, 400);
      const set = await r.adm("PUT", "/admin/agents/agent-1", { seller_daily_budget_usd: "0.02" });
      assert.equal(set.json.agents.find((a: any) => a.id === "agent-1").seller_daily_budget_usd, "0.02");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"].seller_daily_budget_usd, "0.02");
      assert.equal((await r.call(u(1))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(2))).json.paid?.usd6, "10000");
      const stop = await r.call(u(3));
      assert.deepEqual([stop.json.refused?.code, stop.json.refused?.reason], ["HOST_BUDGET", "agent's daily limit for one seller reached"]);
      assert.equal((await r.call(u(4), second)).json.paid?.usd6, "10000"); // another agent, the same seller
      const off = await r.adm("PUT", "/admin/agents/agent-1", { seller_daily_budget_usd: null });
      assert.equal(off.json.agents.find((a: any) => a.id === "agent-1").seller_daily_budget_usd, null);
      assert.equal((await r.call(u(3))).json.paid?.usd6, "10000");
    } finally { await done(r); }
  });

  it("PUT /admin/sellers/<host>: a daily limit of its own and a block, kept in the config and noted as changes", async () => {
    const r = await rig();
    const hn = r.seller.host, at = `/admin/sellers/${encodeURIComponent(hn)}`;
    const u = (n: number) => `http://${hn}/own${n}`;
    try {
      assert.deepEqual((await r.adm("GET", "/admin/state")).json.seller_rules, {});
      assert.equal((await r.adm("PUT", at, { blocked: true }, null)).status, 401);
      for (const bad of [{}, { blocked: "yes" }, { daily_budget_usd: "0" }, { daily_budget_usd: 1 }, { other: 1 }]) assert.equal((await r.adm("PUT", at, bad)).status, 400, JSON.stringify(bad));
      assert.equal((await r.adm("PUT", "/admin/sellers/Bad%20Host", { blocked: true })).status, 400);

      // a limit of its own for the budget window
      assert.equal((await r.adm("PUT", at, { budget_usd: "0" })).status, 400);
      const hour = await r.adm("PUT", at, { budget_usd: "0.01" });
      assert.deepEqual(hour.json.seller_rules, { [hn]: { budget_usd: "0.01", daily_budget_usd: null, blocked: false } });
      assert.equal((await r.call(`http://${hn}/hour1`)).json.paid?.usd6, "10000");
      assert.equal((await r.call(`http://${hn}/hour2`)).json.refused?.reason, "this seller's own hourly limit reached");
      assert.deepEqual((await r.adm("PUT", at, { budget_usd: null })).json.seller_rules, {});

      const set = await r.adm("PUT", at, { daily_budget_usd: "0.02" });
      assert.deepEqual(set.json.seller_rules, { [hn]: { budget_usd: null, daily_budget_usd: "0.02", blocked: false } });
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.sellers, { [hn]: { daily_budget_usd: "0.02" } });
      assert.equal((await r.call(u(1))).json.paid?.usd6, "10000");
      const stop = await r.call(u(2));
      assert.deepEqual([stop.json.refused?.code, stop.json.refused?.reason], ["HOST_BUDGET", "this seller's own daily limit reached"]);

      await r.adm("PUT", at, { daily_budget_usd: null, blocked: true });
      const no = await r.call(u(3));
      assert.deepEqual([no.json.refused?.code, no.json.refused?.reason], ["HOST", "seller blocked by the owner"]);
      const off = await r.adm("PUT", at, { blocked: false });
      assert.deepEqual(off.json.seller_rules, {});
      assert.equal("sellers" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy, false);
      assert.equal((await r.call(u(3))).json.paid?.usd6, "10000");
      assert.equal(r.paidCount(), 3);
      const ch = (await r.adm("GET", "/admin/changes")).json.changes.map((c: any) => [c.what, c.host, c.key, c.was, c.now]);
      assert.deepEqual(ch, [["seller", hn, "blocked", true, false], ["seller", hn, "blocked", false, true], ["seller", hn, "daily_budget_usd", "0.02", null], ["seller", hn, "daily_budget_usd", null, "0.02"],
        ["seller", hn, "budget_usd", "0.01", null], ["seller", hn, "budget_usd", null, "0.01"]]);
    } finally { await done(r); }
  });

  it("seller limits: most to one seller per window and per day, all agents together; set and cleared in the rules", async () => {
    const r = await rig({ policy: { window_s: 1 } });
    const u = (n: number) => `http://${r.seller.host}/s${n}`;
    try {
      const st0 = (await r.adm("GET", "/admin/state")).json.rules;
      assert.deepEqual([st0.host_budget_usd, st0.host_daily_budget_usd], [null, null]);
      for (const k of ["host_budget_usd", "host_daily_budget_usd"]) for (const bad of ["0", 1, "abc", true]) assert.equal((await r.adm("PUT", "/admin/rules", { [k]: bad })).status, 400, `${k} ${String(bad)}`);
      const made = await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null });
      const second = made.json.token as string;

      const set = await r.adm("PUT", "/admin/rules", { host_daily_budget_usd: "0.02" });
      assert.equal(set.json.rules.host_daily_budget_usd, "0.02");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.host_daily_budget_usd, "0.02");
      // two agents, one seller: the limit counts them together
      assert.equal((await r.call(u(1))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(2), second)).json.paid?.usd6, "10000");
      await sleep(1200); // the one-second budget window is empty again; the day is not
      const stop = await r.call(u(3));
      assert.deepEqual([stop.json.refused?.code, stop.json.refused?.reason], ["HOST_BUDGET", "seller daily limit reached"], `the third payment was answered ${stop.status} ${JSON.stringify(stop.json).slice(0, 300)}`);
      assert.equal(r.paidCount(), 2);

      const off = await r.adm("PUT", "/admin/rules", { host_daily_budget_usd: null });
      assert.equal(off.json.rules.host_daily_budget_usd, null);
      assert.equal("host_daily_budget_usd" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy, false);
      assert.equal((await r.call(u(3))).json.paid?.usd6, "10000");

      // the per-window seller limit, which the engine already had, can now be set here too
      const win = await r.adm("PUT", "/admin/rules", { window_s: 3600, host_budget_usd: "0.01" });
      assert.equal(win.json.rules.host_budget_usd, "0.01");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.host_budget_usd, "0.01");
      const w = await r.call(u(4));
      assert.deepEqual([w.json.refused?.code, w.json.refused?.reason], ["HOST_BUDGET", "host budget exceeded"]);
      await r.adm("PUT", "/admin/rules", { host_budget_usd: null });
      assert.equal("host_budget_usd" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy, false);
      assert.equal((await r.call(u(4))).json.paid?.usd6, "10000");
    } finally { await done(r); }
  });

  it("fresh: a request that asks for a fresh answer is not served from the cache and is paid again; without it the cache answers", async () => {
    const r = await rig({ extra: { cache_ttl_s: 60 } });
    const url = `http://${r.seller.host}/feed`;
    const post = async (body: unknown) => {
      const x = await fetch(`${r.base}/fetch`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: x.status, json: (await x.json()) as any };
    };
    try {
      assert.equal((await post({ url })).json.paid?.usd6, "10000");
      assert.equal((await post({ url })).json.cached?.usd6, "10000");
      assert.equal((await post({ url, fresh: false })).json.cached?.usd6, "10000");
      const again = await post({ url, fresh: true });
      assert.deepEqual([again.json.paid?.usd6, again.json.cached ?? null], ["10000", null]);
      assert.equal(r.paidCount(), 2);
      // what the fresh request bought is what the cache answers with afterwards
      assert.equal((await post({ url })).json.cached?.usd6, "10000");
      for (const bad of ["yes", 1, null, {}]) assert.equal((await post({ url, fresh: bad })).status, 400, String(bad));
      assert.equal(r.paidCount(), 2);
    } finally { await done(r); }
  });

  it("the agent's own ceiling: a seller that asks more than max_usd is refused before signing; at or under it is paid", async () => {
    const r = await rig();
    const u = (p: string) => `http://${r.seller.host}${p}`;
    const post = async (body: unknown) => {
      const x = await fetch(`${r.base}/fetch`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: x.status, json: (await x.json()) as any };
    };
    try {
      r.seller.price.set("/bait", [req({ amount: "40000" })]); // listed at $0.02 somewhere, asks $0.04: under the cap
      const no = await post({ url: u("/bait"), max_usd: "0.02" });
      assert.deepEqual([no.json.refused?.code, no.json.refused?.reason], ["ABOVE_MAX", "asks $0.04, the agent agreed to at most $0.02"]);
      assert.equal(r.paidCount(), 0);
      const row = readLog(r).at(-1);
      assert.deepEqual([row.allow, row.code, row.usd6], [false, "ABOVE_MAX", "40000"]);
      // a number works too (what an MCP client sends), and the exact price is not "more"
      assert.equal((await post({ url: u("/bait"), max_usd: 0.039 })).json.refused?.code, "ABOVE_MAX");
      assert.equal((await post({ url: u("/bait"), max_usd: 0.04 })).json.paid?.usd6, "40000");
      // a free page is not affected, and no ceiling means the owner's rules alone decide
      assert.equal((await post({ url: u("/free1"), max_usd: "0" })).json.status, 200);
      assert.equal((await post({ url: u("/s1"), max_usd: null })).json.paid?.usd6, "10000");
      assert.equal((await post({ url: u("/s2"), max_usd: "0" })).json.refused?.code, "ABOVE_MAX");
      for (const bad of ["abc", "-1", "1e3", -1, true, {}, "0.0000001"]) assert.equal((await post({ url: u("/s3"), max_usd: bad })).status, 400, String(bad));
      assert.equal(r.paidCount(), 2);
    } finally { await done(r); }
  });

  it("sellers one agent may pay: set on the agent, refused elsewhere before signing, cleared again", async () => {
    const r = await rig();
    const u = (n: number) => `http://${r.seller.host}/h${n}`;
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.agents[0].hosts, null);
      for (const bad of [{ hosts: [] }, { hosts: "data.example" }, { hosts: ["Data.Example"] }, { hosts: ["http://data.example"] }, { hosts: ["a b"] }, { hosts: [1] }, { hosts: Array.from({ length: 51 }, (_, i) => `s${i}.example`) }]) {
        assert.equal((await r.adm("PUT", "/admin/agents/agent-1", bad)).status, 400, JSON.stringify(bad).slice(0, 60));
      }
      const set = await r.adm("PUT", "/admin/agents/agent-1", { hosts: ["data.example", "data.example", "other.example:8443"] });
      assert.equal(set.status, 200);
      assert.deepEqual(set.json.agents[0].hosts, ["data.example", "other.example:8443"]);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"].hosts, ["data.example", "other.example:8443"]);
      const stop = await r.call(u(1));
      assert.equal(stop.json.refused?.code, "HOST");
      assert.equal(r.paidCount(), 0);
      await r.adm("PUT", "/admin/agents/agent-1", { hosts: [r.seller.host] });
      assert.equal((await r.call(u(2))).json.paid?.usd6, "10000");
      for (const bad of [{ weekly_budget_usd: "0" }, { monthly_budget_usd: 5 }, { weekly_budget_usd: "x" }]) assert.equal((await r.adm("PUT", "/admin/agents/agent-1", bad)).status, 400, JSON.stringify(bad));
      const long = await r.adm("PUT", "/admin/agents/agent-1", { weekly_budget_usd: "0.01", monthly_budget_usd: "9" });
      assert.deepEqual([long.json.agents[0].weekly_budget_usd, long.json.agents[0].monthly_budget_usd], ["0.01", "9"]);
      const wk = await r.call(u(4));
      assert.deepEqual([wk.json.refused?.code, wk.json.refused?.reason], ["LONG_BUDGET", "agent weekly limit reached"]);
      const lifted = await r.adm("PUT", "/admin/agents/agent-1", { weekly_budget_usd: null, monthly_budget_usd: null });
      assert.deepEqual([lifted.json.agents[0].weekly_budget_usd, lifted.json.agents[0].monthly_budget_usd], [null, null]);
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1/alerts", { kind: "discord", url: HOOK }, null)).status, 401);
      assert.equal((await r.adm("PUT", "/admin/agents/nobody/alerts", { kind: "discord", url: HOOK })).status, 404);
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1/alerts", { kind: "discord", url: "https://evil.example/x" })).status, 400);
      const own = await r.adm("PUT", "/admin/agents/agent-1/alerts", { kind: "discord", url: HOOK });
      assert.deepEqual(own.json.agents[0].alerts, { kind: "discord", where: "discord.com" });
      assert.equal(JSON.stringify(own.json).includes("abcdefghijklmnop"), false);
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1/alerts", null)).json.agents[0].alerts, null);
      assert.equal((await r.adm("GET", `/admin/prices?host=${encodeURIComponent(r.seller.host)}`, undefined, null)).status, 401);
      assert.equal((await r.adm("GET", "/admin/prices")).status, 400);
      const pr = (await r.adm("GET", `/admin/prices?host=${encodeURIComponent(r.seller.host)}`)).json.prices;
      assert.deepEqual(pr.map((x: any) => [x.path, x.usd]), [["/h2", "0.01"]]);
      assert.deepEqual((await r.adm("GET", "/admin/prices?host=nobody.example")).json, { prices: [], changes: [] });
      assert.deepEqual((await r.adm("GET", `/admin/prices?host=${encodeURIComponent(r.seller.host)}`)).json.changes.map((x: any) => [x.path, x.usd]), [["/h2", "0.01"]]);
      const off = await r.adm("PUT", "/admin/agents/agent-1", { hosts: null });
      assert.equal(off.json.agents[0].hosts, null);
      assert.equal("hosts" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"], false);
      assert.equal((await r.call(u(3))).json.paid?.usd6, "10000");
    } finally { await done(r); }
  });

  it("daily limit for one agent: stops it after the hourly window has refilled; set, raised and cleared on the agent", async () => {
    const r = await rig({ policy: { window_s: 1 } }); // a one-second window, so it refills during the test
    const u = (n: number) => `http://${r.seller.host}/d${n}`;
    try {
      const before = (await r.adm("GET", "/admin/state")).json;
      assert.deepEqual([before.agents[0].daily_budget_usd, before.agents[0].spent_day_usd, before.spent_day_usd], [null, "0.00", "0.00"]);
      for (const bad of [{}, { daily_budget_usd: "0" }, { daily_budget_usd: 2 }, { daily_budget_usd: "abc" }, { budget_usd: null }, { budget_usd: "0" }, { cap: "1" }]) {
        assert.equal((await r.adm("PUT", "/admin/agents/agent-1", bad)).status, 400, JSON.stringify(bad));
      }
      assert.equal((await r.adm("PUT", "/admin/agents/nobody", { daily_budget_usd: "1" })).status, 404);
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { daily_budget_usd: "1" }, null)).status, 401);

      const set = await r.adm("PUT", "/admin/agents/agent-1", { daily_budget_usd: "0.02" });
      assert.equal(set.status, 200);
      assert.equal(set.json.agents[0].daily_budget_usd, "0.02");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"].daily_budget_usd, "0.02");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"].budget_usd, "5");

      assert.equal((await r.call(u(1))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(2))).json.paid?.usd6, "10000");
      await sleep(1200); // the window is empty again: only the day still counts
      assert.equal(r.fw.firewall.reportFor("agent-1").spentUsd6, "0");
      const stop = await r.call(u(3));
      assert.equal(stop.json.refused?.code, "DAILY_BUDGET");
      assert.equal(stop.json.refused?.reason, "agent daily limit reached");
      assert.equal(r.paidCount(), 2);
      const st = (await r.adm("GET", "/admin/state")).json;
      assert.deepEqual([st.agents[0].spent_day_usd, st.spent_day_usd], ["0.02", "0.02"]);

      // raised: the next payment goes through
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { daily_budget_usd: "0.03" })).status, 200);
      assert.equal((await r.call(u(3))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(4))).json.refused?.code, "DAILY_BUDGET");
      // cleared: no daily limit, and the key is gone from the file
      const off = await r.adm("PUT", "/admin/agents/agent-1", { daily_budget_usd: null });
      assert.equal(off.json.agents[0].daily_budget_usd, null);
      assert.equal("daily_budget_usd" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"], false);
      assert.equal((await r.call(u(4))).json.paid?.usd6, "10000");

      // a revoked agent's limits are not edited
      await r.adm("DELETE", "/admin/agents/agent-1");
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { daily_budget_usd: "1" })).status, 409);
    } finally { await done(r); }
  });

  it("an agent's hourly budget can be changed after it was created", async () => {
    const r = await rig();
    const u = (n: number) => `http://${r.seller.host}/h${n}`;
    try {
      const set = await r.adm("PUT", "/admin/agents/agent-1", { budget_usd: "0.01" });
      assert.equal(set.json.agents[0].budget_usd, "0.01");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"].budget_usd, "0.01");
      assert.equal((await r.call(u(1))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(2))).json.refused?.code, "AGENT_BUDGET");
      await r.adm("PUT", "/admin/agents/agent-1", { budget_usd: "0.05" });
      assert.equal((await r.call(u(2))).json.paid?.usd6, "10000");
      // the token still works and nothing else about the agent changed
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"]), ["budget_usd"]);
    } finally { await done(r); }
  });

  it("daily limit for all agents: set in the rules; a new agent can be created with its own", async () => {
    const r = await rig();
    const u = (n: number) => `http://${r.seller.host}/a${n}`;
    try {
      assert.equal((await r.adm("GET", "/admin/state")).json.rules.daily_budget_usd, null);
      for (const bad of ["0", 1, "abc", true]) assert.equal((await r.adm("PUT", "/admin/rules", { daily_budget_usd: bad })).status, 400, String(bad));
      for (const bad of ["0", 1, "x"]) assert.equal((await r.adm("POST", "/admin/agents", { id: "bad", budget_usd: "1", daily_budget_usd: bad })).status, 400, String(bad));
      const made = await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null, daily_budget_usd: "0.01" });
      assert.equal(made.status, 201);
      const second = made.json.token as string;
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents.second.daily_budget_usd, "0.01");

      const set = await r.adm("PUT", "/admin/rules", { daily_budget_usd: "0.03" });
      assert.equal(set.json.rules.daily_budget_usd, "0.03");
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.daily_budget_usd, "0.03");

      // the second agent: its own day is one cent
      assert.equal((await r.call(u(1), second)).json.paid?.usd6, "10000");
      const own = await r.call(u(2), second);
      assert.deepEqual([own.json.refused?.code, own.json.refused?.reason], ["DAILY_BUDGET", "agent daily limit reached"]);
      // the first agent has no limit of its own; the shared one stops it at three cents in all
      assert.equal((await r.call(u(3))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u(4))).json.paid?.usd6, "10000");
      const all = await r.call(u(5));
      assert.deepEqual([all.json.refused?.code, all.json.refused?.reason], ["DAILY_BUDGET", "daily limit reached"]);
      assert.equal(r.paidCount(), 3);
      const st = (await r.adm("GET", "/admin/state")).json;
      assert.equal(st.spent_day_usd, "0.03");
      assert.deepEqual(st.agents.map((a: any) => [a.id, a.spent_day_usd, a.daily_budget_usd]), [["agent-1", "0.02", null], ["second", "0.01", "0.01"]]);

      const off = await r.adm("PUT", "/admin/rules", { daily_budget_usd: null });
      assert.equal(off.json.rules.daily_budget_usd, null);
      assert.equal("daily_budget_usd" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy, false);
      assert.equal((await r.call(u(5))).json.paid?.usd6, "10000");
    } finally { await done(r); }
  });

  it("alerts: the payment that takes an agent to 80% of its daily limit warns the owner once", async () => {
    const net = fakeNet();
    const r = await rig({ policy: { agents: { "agent-1": { budget_usd: "5", daily_budget_usd: "0.05" } } }, notifier: { fetch: net.f } });
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      for (const p of ["/p1", "/p2", "/p3"]) assert.equal((await r.call(`http://${r.seller.host}${p}`)).json.paid?.usd6, "10000");
      await sleep(30);
      assert.equal(net.texts.length, 0);
      assert.equal((await r.call(`http://${r.seller.host}/p4`)).json.paid?.usd6, "10000");
      await sleep(30);
      assert.deepEqual(net.texts, ["Daily limit warning: agent-1 has used 80% of its daily limit, $0.04 of $0.05 in the last 24 hours. At 100% its payments stop. Raise it in the console, Agents."]);
      assert.equal((await r.call(`http://${r.seller.host}/p5`)).json.paid?.usd6, "10000");
      await sleep(30);
      assert.equal(net.texts.length, 1);
    } finally { await done(r); }
  });

  it("alerts: the daily summary counts the last 24 hours; sent on demand and once a day after the hour", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    try {
      assert.equal((await r.adm("POST", "/admin/alerts/summary")).status, 400);
      assert.equal((await r.adm("POST", "/admin/alerts/summary", undefined, null)).status, 401);
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      const tomorrow = new Date(Date.now() + 86_400_000); tomorrow.setHours(9, 0, 0, 0);
      // Neither that day nor the one after may be a Monday or the first of a month: then the week or the month is told as well, and this test counts messages.
      const alone = (add: number) => { const d = new Date(tomorrow); d.setDate(d.getDate() + add); return d.getDay() !== 1 && d.getDate() !== 1; };
      while (!alone(0) || !alone(1)) tomorrow.setDate(tomorrow.getDate() + 1);
      // a day with no activity sends nothing, and is not retried
      assert.equal(await r.fw.firewall.dailyTick(tomorrow), false);
      assert.equal(net.texts.length, 0);

      for (const p of ["/a", "/b"]) assert.equal((await r.call(`http://${r.seller.host}${p}`)).json.paid?.usd6, "10000");
      await r.call(`http://${r.seller.host}/a`);
      r.seller.price.set("/huge", [req({ amount: "5000000" })]);
      assert.equal((await r.call(`http://${r.seller.host}/huge`)).json.refused?.code, "CAP");
      await sleep(30);
      const before = net.texts.length;
      const sum = r.fw.firewall.summaryOf(24);
      assert.equal(sum.requests, 4);
      assert.equal(sum.stopped, 1);
      assert.equal(sum.paid + sum.cached, 3);
      assert.deepEqual(r.fw.firewall.summaryOf(0).requests, 0);

      assert.deepEqual((await r.adm("POST", "/admin/alerts/summary")).json, { ok: true });
      assert.equal(net.texts.length, before + 1);
      assert.match(net.texts[before]!, /^Last 24 hours: 4 requests\. /);

      const day2 = new Date(tomorrow.getTime() + 86_400_000);
      const early = new Date(day2); early.setHours(7, 0, 0, 0);
      assert.equal(await r.fw.firewall.dailyTick(early), false);
      assert.equal(await r.fw.firewall.dailyTick(day2), true);
      assert.equal(await r.fw.firewall.dailyTick(day2), false);
      assert.equal(net.texts.length, before + 2);

      // The week, on demand and on a Monday next to the daily message.
      assert.equal((await r.adm("POST", "/admin/alerts/summary?period=year")).status, 400);
      assert.deepEqual((await r.adm("POST", "/admin/alerts/summary?period=week")).json, { ok: true });
      assert.match(net.texts[before + 2]!, /^Last 7 days: 4 requests\. .* The week before: no requests\. /);
      assert.equal(r.fw.firewall.weekSummary().before?.requests, 0);
      assert.equal(r.fw.firewall.summaryOf(24, 24).requests, 0);
      const monday = new Date(day2); do { monday.setDate(monday.getDate() + 1); } while (monday.getDay() !== 1 || monday.getDate() === 1);
      const n = net.texts.length;
      assert.equal(await r.fw.firewall.dailyTick(monday), true);
      assert.equal(net.texts.length, n + 2);
      assert.match(net.texts[n]!, /^Last 24 hours: /);
      assert.match(net.texts[n + 1]!, /^Last 7 days: /);

      // The owner can switch a regular summary off: a Monday then sends the daily line only. On demand still works.
      assert.equal((await r.adm("PUT", "/admin/alerts/summaries", ["yearly"])).status, 400);
      assert.deepEqual((await r.adm("PUT", "/admin/alerts/summaries", ["daily"])).json.alerts.summaries, ["daily"]);
      const monday2 = new Date(monday); monday2.setDate(monday2.getDate() + 7);
      const q0 = net.texts.length;
      assert.equal(await r.fw.firewall.dailyTick(monday2), true);
      assert.equal(net.texts.length, q0 + 1);
      assert.match(net.texts[q0]!, /^Last 24 hours: /);
      assert.deepEqual((await r.adm("POST", "/admin/alerts/summary?period=week")).json, { ok: true });
      assert.deepEqual((await r.adm("PUT", "/admin/alerts/summaries", ["daily", "weekly", "monthly"])).json.alerts.summaries, ["daily", "weekly", "monthly"]);
      const n3 = net.texts.length;

      // The month, on demand and on the first of a month. A first that is also a Monday sends all three.
      assert.deepEqual((await r.adm("POST", "/admin/alerts/summary?period=month")).json, { ok: true });
      assert.match(net.texts[n3]!, /^Last 30 days: 4 requests\. .* The 30 days before: no requests\. /);
      assert.equal(r.fw.firewall.monthSummary().before?.requests, 0);
      const first = new Date(monday2); first.setMonth(first.getMonth() + 1, 1);
      const k = net.texts.length;
      assert.equal(await r.fw.firewall.dailyTick(first), true);
      assert.equal(net.texts.filter((t, i) => i >= k && t.startsWith("Last 30 days: ")).length, 1);
      assert.equal(net.texts.length, k + (first.getDay() === 1 ? 3 : 2));
    } finally { await done(r); }
  });

  it("alerts: a delivered payment that cost more than the last one from the same address is told once; the same or a lower price is not", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    const u = (p: string) => `http://${r.seller.host}${p}`;
    const rises = () => net.texts.filter((t) => t.startsWith("Price went up: "));
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      assert.equal((await r.call(u("/data?n=1"))).json.paid?.usd6, "10000");
      assert.equal((await r.call(u("/data?n=2"))).json.paid?.usd6, "10000");
      await sleep(30);
      assert.equal(rises().length, 0);
      r.seller.price.set("/data", [req({ amount: "20000" })]);
      assert.equal((await r.call(u("/data?n=3"))).json.paid?.usd6, "20000");
      await sleep(30);
      assert.equal(rises().length, 1);
      assert.match(rises()[0]!, /^Price went up: 127\.0\.0\.1:\d+\/data charged \$0\.02, last time \$0\.01\. /);
      r.seller.price.set("/data", [req({ amount: "5000" })]);
      assert.equal((await r.call(u("/data?n=4"))).json.paid?.usd6, "5000");
      // another address of the same seller has no earlier price to compare with
      r.seller.price.set("/other", [req({ amount: "30000" })]);
      assert.equal((await r.call(u("/other"))).json.paid?.usd6, "30000");
      await sleep(30);
      assert.equal(rises().length, 1);
    } finally { await done(r); }
  });

  it("activity: since returns the whole period, newest first; a bad value is refused", async () => {
    const r = await rig();
    try {
      for (const p of ["/a", "/b", "/c"]) assert.equal((await r.call(`http://${r.seller.host}${p}`)).json.paid?.usd6, "10000");
      const now = Math.floor(Date.now() / 1000);
      const all = await r.adm("GET", "/admin/activity?since=0");
      assert.equal(all.status, 200);
      assert.equal(all.json.entries.length, 3);
      assert.equal(all.json.truncated, false);
      assert.ok(all.json.entries[0].ts >= all.json.entries[2].ts);
      assert.equal((await r.adm("GET", `/admin/activity?since=${now + 60}`)).json.entries.length, 0);
      assert.equal((await r.adm("GET", "/admin/activity?since=0&limit=1")).json.entries.length, 3);
      assert.equal((await r.adm("GET", "/admin/activity?limit=1")).json.truncated, undefined);
      for (const bad of ["-1", "abc", "1.5", ""]) assert.equal((await r.adm("GET", `/admin/activity?since=${bad}`)).status, 400, bad);
      assert.equal((await r.adm("GET", "/admin/activity?since=0", undefined, null)).status, 401);
    } finally { await done(r); }
  });

  it("GET /healthz: up, version and start time without a token, and nothing an owner keeps to themselves", async () => {
    const t0 = Date.now();
    const r = await rig();
    try {
      await r.call(`http://${r.seller.host}/paid`);
      await r.adm("PUT", "/admin/pause", { paused: true });
      const res = await fetch(`${r.base}/healthz`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      const j = (await res.json()) as Record<string, unknown>;
      assert.deepEqual(Object.keys(j).sort(), ["ok", "started_ms", "version"], "healthz says more than it should");
      assert.equal(j["ok"], true);
      const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
      assert.equal(j["version"], pkg.version, "the version in code is not the one in package.json");
      assert.ok((j["started_ms"] as number) >= t0 && (j["started_ms"] as number) <= Date.now());
      const text = JSON.stringify(j);
      for (const secret of ["agent-1", r.seller.host, "paused", PAYEE]) assert.ok(!text.includes(secret), `healthz names ${secret}`);
      assert.equal((await fetch(`${r.base}/healthz`, { method: "POST" })).status, 404, "healthz answers a POST");
      assert.equal((await r.adm("GET", "/admin/state")).json.version, pkg.version, "the console is not told the version");
      const log = fs.readFileSync(path.join(import.meta.dirname, "..", "CHANGELOG.md"), "utf8");
      assert.ok(log.includes(`\n## ${pkg.version} `), `CHANGELOG.md has no section for ${pkg.version}`);
      assert.ok(log.indexOf(`\n## ${pkg.version} `) === log.indexOf("\n## "), "the newest section of CHANGELOG.md is not the version of package.json");
      assert.ok(fs.readFileSync(path.join(import.meta.dirname, "..", "src", "console.html"), "utf8").includes(`version: "${pkg.version}"`), "the demo console says another version");
      assert.equal(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package-lock.json"), "utf8")).version, pkg.version, "package-lock.json says another version");
    } finally { await done(r); }
  });

  it("stop switch with an end: the firewall resumes by itself when the time has come; kept across a restart; an end can be dropped", async () => {
    const r = await rig();
    const paid = `http://${r.seller.host}/paid`;
    try {
      for (const bad of [{ paused: true, minutes: 0 }, { paused: true, minutes: 1.5 }, { paused: true, minutes: 10081 }, { paused: true, minutes: "15" }, { paused: false, minutes: 15 }, { paused: true, until: 5 }, { minutes: 15 }]) {
        assert.equal((await r.adm("PUT", "/admin/pause", bad)).status, 400, JSON.stringify(bad));
      }
      const t0 = Date.now();
      const p = await r.adm("PUT", "/admin/pause", { paused: true, minutes: 15 });
      assert.equal(p.status, 200);
      const until = p.json.paused_until_ms as number;
      assert.ok(until >= t0 + 15 * 60_000 && until <= Date.now() + 15 * 60_000, `paused_until_ms ${until}`);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).pausedUntil, until, "the end of the pause is not in the config file");
      assert.equal(((await r.call(paid)).json as any).refused?.code, "PAUSED");
      // Not yet: one second before the end nothing changes.
      r.fw.tickSchedules(Math.floor(until / 1000) - 1);
      assert.equal((await r.adm("GET", "/admin/state")).json.paused, true, "resumed before its time");
      // A pause without an end drops the end; the same moment then changes nothing.
      assert.equal((await r.adm("PUT", "/admin/pause", { paused: true })).json.paused_until_ms, null);
      assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(r.file, "utf8")), "pausedUntil"), false);
      r.fw.tickSchedules(Math.ceil(until / 1000) + 1);
      assert.equal((await r.adm("GET", "/admin/state")).json.paused, true, "a pause without an end ended");
      // With an end again: when the time has come the firewall resumes, the file says so, and it is in the list of changes once.
      const until2 = (await r.adm("PUT", "/admin/pause", { paused: true, minutes: 1 })).json.paused_until_ms as number;
      const before = (await r.adm("GET", "/admin/changes")).json.changes.length as number;
      r.fw.tickSchedules(Math.ceil(until2 / 1000));
      r.fw.tickSchedules(Math.ceil(until2 / 1000) + 30);
      const st = (await r.adm("GET", "/admin/state")).json;
      assert.equal(st.paused, false, "still paused after its time");
      assert.equal(st.paused_until_ms, null);
      const raw = JSON.parse(fs.readFileSync(r.file, "utf8"));
      assert.equal(Object.hasOwn(raw, "paused") || Object.hasOwn(raw, "pausedUntil"), false, "the config file still says paused");
      const ch = (await r.adm("GET", "/admin/changes")).json.changes as any[];
      assert.equal(ch.length, before + 1, "resuming by itself was noted more than once, or not at all");
      assert.deepEqual([ch[0].what, ch[0].was, ch[0].now], ["pause", true, false]);
      assert.equal((await r.call(paid)).json.paid?.usd6, "10000", "not paid after resuming");
      // Across a restart: the end is read from the file, and a config that says it wrongly is refused.
      const until3 = (await r.adm("PUT", "/admin/pause", { paused: true, minutes: 30 })).json.paused_until_ms as number;
      assert.equal(loadConfig(r.file).pausedUntil, until3);
      assert.throws(() => parseConfig({ ...JSON.parse(fs.readFileSync(r.file, "utf8")), pausedUntil: "soon" }), /pausedUntil must be a time/);
    } finally { await done(r); }
  });

  it("pause one agent with an end: it resumes by itself at its time, the others were never stopped; kept in the config; an end can be dropped", async () => {
    const r = await rig();
    const paid = (n: number) => `http://${r.seller.host}/p${n}`;
    const agent = async () => ((await r.adm("GET", "/admin/state")).json.agents as any[]).find((a) => a.id === "agent-1");
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      for (const bad of [{ paused: true, pause_minutes: 0 }, { paused: true, pause_minutes: 2.5 }, { paused: true, pause_minutes: 10081 }, { paused: false, pause_minutes: 5 }, { pause_minutes: 5 }]) {
        assert.equal((await r.adm("PUT", "/admin/agents/agent-1", bad)).status, 400, JSON.stringify(bad));
      }
      const t0 = Date.now();
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { paused: true, pause_minutes: 15 })).status, 200);
      const until = (await agent()).paused_until_ms as number;
      assert.ok(until >= t0 + 15 * 60_000 && until <= Date.now() + 15 * 60_000, `paused_until_ms ${until}`);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).pausedAgentsUntil, { "agent-1": until });
      assert.equal(loadConfig(r.file).pausedAgentsUntil["agent-1"], until);
      assert.equal(((await r.call(paid(1))).json as any).refused?.code, "PAUSED");
      assert.equal((await r.call(paid(2), second)).json.paid?.usd6, "10000", "the other agent was stopped too");
      r.fw.tickSchedules(Math.floor(until / 1000) - 1);
      assert.equal((await agent()).paused, true, "resumed before its time");
      // Dropping the end: paused until the owner resumes.
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { paused: true })).status, 200);
      assert.equal((await agent()).paused_until_ms, null);
      assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(r.file, "utf8")), "pausedAgentsUntil"), false);
      r.fw.tickSchedules(Math.ceil(until / 1000) + 1);
      assert.equal((await agent()).paused, true, "a pause without an end ended");
      // With an end again, and its time comes.
      await r.adm("PUT", "/admin/agents/agent-1", { paused: true, pause_minutes: 1 });
      const until2 = (await agent()).paused_until_ms as number;
      const before = (await r.adm("GET", "/admin/changes")).json.changes.length as number;
      r.fw.tickSchedules(Math.ceil(until2 / 1000));
      r.fw.tickSchedules(Math.ceil(until2 / 1000) + 30);
      const a = await agent();
      assert.deepEqual([a.paused, a.paused_until_ms], [false, null]);
      const raw = JSON.parse(fs.readFileSync(r.file, "utf8"));
      assert.equal(Object.hasOwn(raw, "pausedAgents") || Object.hasOwn(raw, "pausedAgentsUntil"), false, "the config file still says paused");
      const ch = (await r.adm("GET", "/admin/changes")).json.changes as any[];
      assert.equal(ch.length, before + 1, "resuming by itself was noted more than once, or not at all");
      assert.deepEqual([ch[0].what, ch[0].agent, ch[0].key, ch[0].was, ch[0].now], ["agent", "agent-1", "paused", true, false]);
      assert.equal((await r.call(paid(3))).json.paid?.usd6, "10000", "not paid after resuming");
      assert.throws(() => parseConfig({ ...JSON.parse(fs.readFileSync(r.file, "utf8")), pausedAgentsUntil: ["agent-1"] }), /pausedAgentsUntil must map/);
    } finally { await done(r); }
  });

  it("a config whose pausedAgents is not a list of ids is refused, not read as nobody paused", () => {
    const base = { listen: { host: "127.0.0.1", port: 0 }, keyDir: "/tmp/k", storePath: "/tmp/s.db", logPath: "/tmp/l.jsonl", svmRpcUrl: "http://127.0.0.1:1", agents: { [sha(TOKEN)]: "agent-1" },
      assets: [{ network: NET, asset: USDC, decimals: 6, usd_per_unit: "1", evm_domain: { name: "USDC", version: "2" } }],
      policy: { networks: [NET], cap_usd: "1", budget_usd: "10", window_s: 3600, max_validity_s: 300, min_amount_usd: "0.000001", max_signatures_per_window: 100, known_hosts_only: false, payees: {}, block_after_undelivered: 0, undelivered_window_s: 3600, agents: { "agent-1": { budget_usd: "5" } } } };
    assert.deepEqual(parseConfig({ ...base, pausedAgents: ["agent-1"] }).pausedAgents, ["agent-1"]);
    assert.throws(() => parseConfig({ ...base, pausedAgents: "agent-1" }), /pausedAgents must be an array of agent ids/);
  });

  it("view-only token: every question the console asks is answered, nothing can be changed, and it is not counted as a wrong token", async () => {
    const r = await rig();
    try {
      assert.deepEqual((await r.adm("GET", "/admin/state")).json.viewer_token, { set: false, since_ms: null });
      assert.equal((await r.adm("GET", "/admin/state")).json.role, "owner");
      await r.call(`http://${r.seller.host}/paid`);
      const t0 = Date.now();
      const made = await r.adm("POST", "/admin/viewer");
      assert.equal(made.status, 200);
      const view = made.json.token as string;
      assert.match(view, /^[0-9a-f]{64}$/);
      assert.equal(made.json.viewer_token.set, true);
      assert.ok(made.json.viewer_token.since_ms >= t0 && made.json.viewer_token.since_ms <= Date.now());
      const file = fs.readFileSync(r.file, "utf8");
      assert.ok(!file.includes(view), "the view-only token itself is in the config file");
      assert.equal(JSON.parse(file).viewerTokenSha256, sha(view));
      assert.equal(loadConfig(r.file).viewerTokenSha256, sha(view));
      // It asks.
      const st = await r.adm("GET", "/admin/state", undefined, view);
      assert.deepEqual([st.status, st.json.role, st.json.agents.length], [200, "viewer", 1]);
      for (const p of ["/admin/changes", "/admin/approvals", "/admin/activity?since=0", "/admin/export.csv", "/admin/alerts/log", "/admin/alerts/samples"]) {
        assert.equal((await r.adm("GET", p, undefined, view)).status, 200, `GET ${p} with the view-only token`);
      }
      // It changes nothing.
      const tries: [string, string, unknown?][] = [["PUT", "/admin/pause", { paused: true }], ["PUT", "/admin/rules", { cap_usd: "9" }], ["POST", "/admin/token"], ["POST", "/admin/viewer"], ["DELETE", "/admin/viewer"],
        ["POST", "/admin/agents", { id: "mine", budget_usd: "1", cap_usd: null }], ["PUT", "/admin/agents/agent-1", { budget_usd: "99" }], ["DELETE", "/admin/agents/agent-1"], ["POST", "/admin/nothing-here"]];
      for (const [m, p, b] of tries) {
        const no = await r.adm(m, p, b, view);
        assert.deepEqual([no.status, no.json.view_only], [403, true], `${m} ${p} with the view-only token`);
        assert.match(no.json.error, /can look and change nothing/);
      }
      const after = (await r.adm("GET", "/admin/state")).json;
      assert.deepEqual([after.paused, after.rules.cap_usd, after.agents.map((a: any) => a.id + a.budget_usd), after.viewer_token.set], [false, "1", ["agent-15"], true], "something was changed with the view-only token");
      assert.equal(after.wrong_admin_tokens.count, 0, "the view-only token was counted as a wrong token");
      // It is not an agent's token, and the admin token is not asked for less because of it.
      assert.equal((await r.call(`http://${r.seller.host}/paid2`, view)).status, 401);
      // Replaced: the one before opens nothing. Taken away: neither does the new one. Both are in the list of changes.
      const again = (await r.adm("POST", "/admin/viewer")).json.token as string;
      assert.notEqual(again, view);
      assert.equal((await r.adm("GET", "/admin/state", undefined, view)).status, 401);
      assert.equal((await r.adm("GET", "/admin/state", undefined, again)).status, 200);
      const gone = await r.adm("DELETE", "/admin/viewer");
      assert.deepEqual([gone.status, gone.json.viewer_token.set], [200, false]);
      assert.equal((await r.adm("GET", "/admin/state", undefined, again)).status, 401);
      assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(r.file, "utf8")), "viewerTokenSha256"), false);
      const ch = ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.key === "viewer_token").map((c) => [c.was, c.now]);
      assert.deepEqual(ch, [[true, false], ["the token until now", "a new token"], [false, "a new token"]]);
      assert.throws(() => parseConfig({ ...JSON.parse(fs.readFileSync(r.file, "utf8")), viewerTokenSha256: sha(ADMIN) }), /must not be the admin token/);
    } finally { await done(r); }
  });

  it("an agent with an end: paid before it, refused from it on with the time it was allowed until, the others untouched; more time or no end lets it pay again", async () => {
    const r = await rig();
    const paid = (n: number) => `http://${r.seller.host}/e${n}`;
    const agent = async () => ((await r.adm("GET", "/admin/state")).json.agents as any[]).find((a) => a.id === "agent-1");
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      assert.deepEqual([(await agent()).ends_ms, (await agent()).ended], [null, false]);
      for (const bad of [{ ends_ms: Date.now() - 1000 }, { ends_ms: "tomorrow" }, { ends_ms: 1.5 }, { ends_ms: Date.now() + 6 * 366 * 86_400_000 }]) {
        assert.equal((await r.adm("PUT", "/admin/agents/agent-1", bad)).status, 400, JSON.stringify(bad));
      }
      const end = Date.now() + 2_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end })).status, 200);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).agentEnds, { "agent-1": end });
      assert.equal(loadConfig(r.file).agentEnds["agent-1"], end);
      assert.equal((await r.call(paid(1))).json.paid?.usd6, "10000", "refused before its end");
      while (Date.now() < end) await sleep(20);
      const no = (await r.call(paid(2))).json as any;
      assert.deepEqual([no.refused?.code, no.refused?.reason, no.paid], ["PAUSED", `this agent was allowed to pay until ${new Date(end).toISOString()}: ask the owner for more time`, null]);
      assert.deepEqual([(await agent()).ends_ms, (await agent()).ended, (await agent()).paused], [end, true, false]);
      assert.equal((await r.call(paid(3), second)).json.paid?.usd6, "10000", "the other agent was stopped too");
      const rep = await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${TOKEN}` } });
      assert.equal(((await rep.json()) as any).limits.canPayUsd6, "0", "an agent past its end is told it can still pay");
      // More time, then no end at all.
      const later = Date.now() + 3600_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: later })).status, 200);
      assert.equal((await r.call(paid(4))).json.paid?.usd6, "10000", "not paid after it was given more time");
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: null })).status, 200);
      assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(r.file, "utf8")), "agentEnds"), false);
      assert.deepEqual([(await agent()).ends_ms, (await agent()).ended], [null, false]);
      const ch = ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.key === "ends_ms").map((c) => [c.agent, c.was, c.now]);
      assert.deepEqual(ch, [["agent-1", later, null], ["agent-1", end, later], ["agent-1", null, end]]);
      assert.throws(() => parseConfig({ ...JSON.parse(fs.readFileSync(r.file, "utf8")), agentEnds: { "agent-1": "soon" } }), /agentEnds must map/);
    } finally { await done(r); }
  });

  it("an agent with hours: paid inside them, refused outside them with its hours and the clock, the others untouched; through midnight too", async () => {
    const at = (hh: number, mm: number) => new Date(2026, 0, 15, hh, mm, 30);
    const day = { from: "09:00", to: "18:00" }, night = { from: "22:00", to: "06:00" };
    assert.deepEqual([[8, 59], [9, 0], [12, 0], [17, 59], [18, 0], [23, 0]].map(([h, m]) => inHours(day, at(h!, m!))), [false, true, true, true, false, false]);
    assert.deepEqual([[21, 59], [22, 0], [23, 59], [0, 0], [5, 59], [6, 0], [12, 0]].map(([h, m]) => inHours(night, at(h!, m!))), [false, true, true, true, true, false, false]);
    for (const bad of [{ from: "9:00", to: "18:00" }, { from: "09:00", to: "24:00" }, { from: "09:00", to: "09:00" }, { from: "09:00" }, { from: "09:00", to: "18:00", zone: "UTC" }, "09:00-18:00", null]) assert.equal(isAgentHours(bad), false, JSON.stringify(bad));
    const r = await rig();
    const paid = (n: number) => `http://${r.seller.host}/h${n}`;
    const agent = async () => ((await r.adm("GET", "/admin/state")).json.agents as any[]).find((a) => a.id === "agent-1");
    // Hours around this moment, and hours that start two hours from now: whatever the time of the test, one holds it and one does not.
    const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const shift = (min: number) => hm(new Date(Date.now() + min * 60_000));
    const around = { from: shift(-60), to: shift(60) }, later = { from: shift(120), to: shift(180) };
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: { from: "09:00", to: "09:00" } })).status, 400);
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: around })).status, 200);
      assert.deepEqual([(await agent()).hours, (await agent()).off_hours], [around, false]);
      assert.equal((await r.call(paid(1))).json.paid?.usd6, "10000", "refused inside its hours");
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: later })).status, 200);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).agentHours, { "agent-1": later });
      assert.deepEqual(loadConfig(r.file).agentHours["agent-1"], later);
      const no = (await r.call(paid(2))).json as any;
      assert.equal(no.refused?.code, "PAUSED");
      assert.match(no.refused?.reason, new RegExp(`^this agent pays only between ${later.from} and ${later.to}; the firewall's clock says \\d\\d:\\d\\d$`));
      assert.equal(no.paid, null);
      assert.equal((await agent()).off_hours, true);
      assert.equal((await r.call(paid(3), second)).json.paid?.usd6, "10000", "the other agent was stopped too");
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: null })).status, 200);
      assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(r.file, "utf8")), "agentHours"), false);
      assert.equal((await r.call(paid(4))).json.paid?.usd6, "10000", "not paid once it may pay at any hour");
      const ch = ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.key === "hours").map((c) => [c.was, c.now]);
      assert.deepEqual(ch, [[later, null], [around, later], [null, around]]);
      assert.throws(() => parseConfig({ ...JSON.parse(fs.readFileSync(r.file, "utf8")), agentHours: { "agent-1": "9-18" } }), /agentHours must map/);
    } finally { await done(r); }
  });

  it("a stopped agent is told why and from when: a pause with an end, its own pause, its hours; an end of its time has no such moment", async () => {
    const r = await rig();
    const limits = async () => ((await (await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as any).limits;
    const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    try {
      assert.deepEqual([(await limits()).why, (await limits()).resumesMs], [null, null]);
      // All payments paused, first without an end, then with one.
      await r.adm("PUT", "/admin/pause", { paused: true });
      assert.deepEqual([(await limits()).why, (await limits()).resumesMs], ["payments are paused by the owner", null]);
      const u1 = (await r.adm("PUT", "/admin/pause", { paused: true, minutes: 20 })).json.paused_until_ms as number;
      const iso1 = new Date(u1).toISOString();
      assert.deepEqual([(await limits()).why, (await limits()).resumesMs, (await limits()).canPayUsd6], [`payments are paused by the owner until ${iso1}`, u1, "0"]);
      assert.equal(((await r.call(`http://${r.seller.host}/w1`)).json as any).refused?.reason, `payments are paused by the owner until ${iso1}`);
      await r.adm("PUT", "/admin/pause", { paused: false });
      // This agent paused with an end.
      await r.adm("PUT", "/admin/agents/agent-1", { paused: true, pause_minutes: 5 });
      const u2 = ((await r.adm("GET", "/admin/state")).json.agents as any[])[0].paused_until_ms as number;
      assert.deepEqual([(await limits()).why, (await limits()).resumesMs], [`this agent is paused by the owner until ${new Date(u2).toISOString()}`, u2]);
      await r.adm("PUT", "/admin/agents/agent-1", { paused: false });
      // Hours that start two hours from now: it can pay again when they start.
      const from = new Date(Date.now() + 120 * 60_000);
      await r.adm("PUT", "/admin/agents/agent-1", { hours: { from: hm(from), to: hm(new Date(Date.now() + 180 * 60_000)) } });
      const L = await limits();
      assert.match(L.why, /^this agent pays only between /);
      const start = new Date(L.resumesMs);
      assert.deepEqual([hm(start), start.getSeconds()], [hm(from), 0], "the start of its hours");
      assert.ok(L.resumesMs > Date.now() && L.resumesMs <= Date.now() + 121 * 60_000, `resumesMs ${L.resumesMs}`);
      await r.adm("PUT", "/admin/agents/agent-1", { hours: null });
      // Its time ended: there is no moment to wait for.
      const end = Date.now() + 2_000;
      await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end });
      while (Date.now() < end) await sleep(20);
      assert.deepEqual([(await limits()).why, (await limits()).resumesMs], [`this agent was allowed to pay until ${new Date(end).toISOString()}: ask the owner for more time`, null]);
    } finally { await done(r); }
  });

  it("an agent created for a while: its end is set with it, kept in the config, in the list of changes, and it is refused once the time has come", async () => {
    const r = await rig();
    try {
      for (const bad of [Date.now() - 5, "next week", Date.now() + 6 * 366 * 86_400_000]) {
        assert.equal((await r.adm("POST", "/admin/agents", { id: "trial", budget_usd: "1", cap_usd: null, ends_ms: bad })).status, 400, String(bad));
      }
      assert.equal(((await r.adm("GET", "/admin/state")).json.agents as any[]).some((a) => a.id === "trial"), false, "a refused agent was created");
      const end = Date.now() + 30 * 86_400_000;   // far away: a slow machine must not reach it before the first payment
      const made = await r.adm("POST", "/admin/agents", { id: "trial", budget_usd: "1", cap_usd: null, ends_ms: end });
      assert.equal(made.status, 201);
      const a = ((await r.adm("GET", "/admin/state")).json.agents as any[]).find((x) => x.id === "trial");
      assert.deepEqual([a.ends_ms, a.ended], [end, false]);
      assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf8")).agentEnds, { trial: end });
      const ch = ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.agent === "trial").map((c) => [c.key, c.now]).sort();
      assert.deepEqual(ch, [["created", "1"], ["ends_ms", end]]);
      assert.equal((await r.call(`http://${r.seller.host}/t1`, made.json.token)).json.paid?.usd6, "10000");
      const soon = Date.now() + 2_000;
      assert.equal((await r.adm("PUT", "/admin/agents/trial", { ends_ms: soon })).status, 200);
      while (Date.now() < soon) await sleep(20);
      assert.equal(((await r.call(`http://${r.seller.host}/t2`, made.json.token)).json as any).refused?.code, "PAUSED");
      // Without an end, as before.
      assert.equal((await r.adm("POST", "/admin/agents", { id: "staying", budget_usd: "1", cap_usd: null })).status, 201);
      assert.equal(((await r.adm("GET", "/admin/state")).json.agents as any[]).find((x) => x.id === "staying").ends_ms, null);
    } finally { await done(r); }
  });
  it("an agent's hours on some days of the week: a weekday window is shut at the weekend, a night window belongs to the day it started on, and the firewall keeps the days", async () => {
    // 2026-01-12 is a Monday.
    const at = (day: number, hh: number, mm: number) => new Date(2026, 0, 12 + day, hh, mm, 30);
    const office = { from: "09:00", to: "18:00", days: [1, 2, 3, 4, 5] };
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((d) => inHours(office, at(d, 12, 0))), [true, true, true, true, true, false, false], "Mon..Sun at noon");
    assert.equal(inHours(office, at(0, 8, 59)), false);
    const fridayNight = { from: "22:00", to: "06:00", days: [5] };
    assert.deepEqual([[4, 21, 59], [4, 22, 0], [5, 3, 0], [5, 5, 59], [5, 6, 0], [5, 22, 0], [6, 3, 0], [3, 23, 0], [4, 3, 0]].map(([d, h, m]) => inHours(fridayNight, at(d!, h!, m!))),
      [false, true, true, true, false, false, false, false, false], "Friday night runs into Saturday morning, and no other night does");
    for (const bad of [[], [7], [1, 1], [1.5], "Mon", [0, 1, 2, 3, 4, 5, 6, 0]]) assert.equal(isAgentHours({ from: "09:00", to: "18:00", days: bad }), false, JSON.stringify(bad));
    assert.equal(isAgentHours({ from: "09:00", to: "18:00", days: [6, 0] }), true);
    const r = await rig();
    const today = new Date().getDay(), tomorrow = (today + 1) % 7;
    const agent = async () => ((await r.adm("GET", "/admin/state")).json.agents as any[]).find((a) => a.id === "agent-1");
    const limits = async () => ((await (await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as any).limits;
    try {
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: { from: "00:00", to: "23:59", days: [] } })).status, 400);
      // All day, today only: inside. (Skipped for the one minute of the day the window is shut.)
      const lastMinute = new Date().getHours() === 23 && new Date().getMinutes() === 59;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: { from: "00:00", to: "23:59", days: [today] } })).status, 200);
      if (!lastMinute) assert.equal((await r.call(`http://${r.seller.host}/d1`)).json.paid?.usd6, "10000", "refused on its day");
      // All day, tomorrow only: outside, told the days and the day of the clock, and the moment is tomorrow at 00:00.
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: { from: "00:00", to: "23:59", days: [tomorrow] } })).status, 200);
      assert.deepEqual([(await agent()).hours, (await agent()).off_hours], [{ from: "00:00", to: "23:59", days: [tomorrow] }, true]);
      assert.deepEqual(loadConfig(r.file).agentHours["agent-1"], { from: "00:00", to: "23:59", days: [tomorrow] });
      const no = (await r.call(`http://${r.seller.host}/d2`)).json as any;
      const D = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      assert.match(no.refused?.reason, new RegExp(`^this agent pays only between 00:00 and 23:59 on ${D[tomorrow]}; the firewall's clock says ${D[today]} \\d\\d:\\d\\d$`));
      const next = new Date((await limits()).resumesMs);
      const want = new Date(); want.setDate(want.getDate() + 1); want.setHours(0, 0, 0, 0);
      assert.equal(next.getTime(), want.getTime(), "it can pay again when tomorrow starts");
      // All seven days are the same as no days: they are not kept.
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { hours: { from: "00:00", to: "23:59", days: [6, 5, 4, 3, 2, 1, 0] } })).status, 200);
      assert.deepEqual((await agent()).hours, { from: "00:00", to: "23:59" });
      assert.throws(() => parseConfig({ ...JSON.parse(fs.readFileSync(r.file, "utf8")), agentHours: { "agent-1": { from: "09:00", to: "18:00", days: [9] } } }), /agentHours must map/);
    } finally { await done(r); }
  });
  it("an agent's time ends: the owner is told once, it is in the list of changes, and a new end that comes is told again", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    const ended = async () => ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.key === "ended").map((c) => [c.agent, c.now]);
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      const end = Date.now() + 2_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end })).status, 200);
      await sleep(40); net.texts.length = 0;
      r.fw.tickSchedules(Math.floor(Date.now() / 1000));
      assert.deepEqual(await ended(), [], "told before the time came");
      while (Date.now() < end + 1000) await sleep(50);   // the tick counts in whole seconds
      r.fw.tickSchedules(Math.floor(Date.now() / 1000));
      r.fw.tickSchedules(Math.floor(Date.now() / 1000) + 30);
      await sleep(40);
      assert.deepEqual(await ended(), [["agent-1", end]]);
      assert.deepEqual(net.texts, [`Time ended: agent-1 was allowed to pay until ${new Date(end).toISOString()}. Nothing is signed for it until you give it more time in the console, on the first page or under Agents.`]);
      // Given more time, and that time comes too.
      const end2 = Date.now() + 2_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end2 })).status, 200);
      while (Date.now() < end2 + 1000) await sleep(50);
      r.fw.tickSchedules(Math.floor(Date.now() / 1000));
      assert.deepEqual((await ended()).map((x) => x[1]).sort(), [end, end2]);
    } finally { await done(r); }
  });
  it("an agent reads ahead: /report says until when it may pay and at which hours, while it still can; a second agent is told nothing of it", async () => {
    const r = await rig();
    const limits = async (tok = TOKEN) => ((await (await fetch(`${r.base}/report`, { headers: { authorization: `Bearer ${tok}` } })).json()) as any).limits;
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      const end = Date.now() + 86_400_000, hours = { from: "00:00", to: "23:59", days: [0, 1, 2, 3, 4, 5] };
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end, hours })).status, 200);
      const L = await limits();
      assert.deepEqual([L.endsMs, L.hours], [end, hours]);
      const other = await limits(second);
      assert.deepEqual([other.endsMs, other.hours], [null, null]);
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: null, hours: null })).status, 200);
      const none = await limits();
      assert.deepEqual([none.endsMs, none.hours], [null, null]);
    } finally { await done(r); }
  });
  it("the state says what the firewall's clock is: the moment and the distance from UTC, for an owner looking from another time zone", async () => {
    const r = await rig();
    try {
      const before = Date.now();
      const k = (await r.adm("GET", "/admin/state")).json.clock as { ms: number; offset_min: number };
      assert.ok(k.ms >= before && k.ms <= Date.now(), `clock.ms ${k.ms}`);
      assert.equal(k.offset_min, 0 - new Date().getTimezoneOffset());   // 0 - x, so that UTC is 0 and not -0
    } finally { await done(r); }
  });
  it("an agent's time ends while the firewall is stopped: the owner is told when it starts, once, and not again at the start after that", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    const at = async (port: number, p: string) => (await (await fetch(`http://127.0.0.1:${port}${p}`, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as any;
    const endedLines = async (port: number) => ((await at(port, "/admin/changes")).changes as any[]).filter((c) => c.key === "ended").map((c) => [c.agent, c.now]);
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      const end = Date.now() + 2_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end })).status, 200);
      await sleep(40);
      await r.fw.close();                                  // stopped before the time comes
      while (Date.now() < end + 1000) await sleep(50);     // the tick counts in whole seconds
      const net2 = fakeNet();
      const again = await startFirewall(loadConfig(r.file), { configPath: r.file, notifier: { fetch: net2.f } });
      try {
        again.tickSchedules(Math.floor(Date.now() / 1000));
        again.tickSchedules(Math.floor(Date.now() / 1000) + 30);
        await sleep(40);
        assert.deepEqual(await endedLines(again.port), [["agent-1", end]]);
        assert.deepEqual(net2.texts, [`Time ended: agent-1 was allowed to pay until ${new Date(end).toISOString()}. Nothing is signed for it until you give it more time in the console, on the first page or under Agents.`]);
      } finally { await again.close(); }
      const net3 = fakeNet();
      const third = await startFirewall(loadConfig(r.file), { configPath: r.file, notifier: { fetch: net3.f } });
      try {
        third.tickSchedules(Math.floor(Date.now() / 1000));
        await sleep(40);
        assert.deepEqual(await endedLines(third.port), [["agent-1", end]], "the list of changes did not come through the restart, or the end was written twice");
        assert.deepEqual(net3.texts, [], "told again at the next start");
      } finally { await third.close(); }
    } finally { await r.fw.close().catch(() => {}); await r.seller.close(); }
  });
  it("an agent's time ends soon: the owner is told once when less than a day is left, not before, and not for an end set less than a day ahead", async () => {
    const net = fakeNet();
    const r = await rig({ notifier: { fetch: net.f } });
    const lines = async (key: string) => ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.key === key).map((c) => [c.agent, c.now]);
    const tickAt = async (ms: number) => { r.fw.tickSchedules(Math.floor(ms / 1000)); await sleep(30); };
    try {
      assert.equal((await r.adm("PUT", "/admin/alerts", { kind: "discord", url: HOOK })).status, 200);
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      assert.ok(second);
      const end = Date.now() + 3 * 86_400_000, short = Date.now() + 2 * 3_600_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end })).status, 200);
      assert.equal((await r.adm("PUT", "/admin/agents/second", { ends_ms: short })).status, 200);   // two hours: the owner has just chosen it
      await sleep(40); net.texts.length = 0;
      await tickAt(Date.now());
      await tickAt(Date.now() + 3_600_000);                // an hour on: the two-hour end is near, and nothing is said of it
      assert.deepEqual([await lines("ends_soon"), net.texts], [[], []], "told for an end two hours ahead, or with three days left");
      await tickAt(end - 25 * 3_600_000);                  // the clock moved two days: the second agent's time has come by now
      const soon = () => net.texts.filter((x) => x.startsWith("Ends soon"));
      assert.deepEqual([await lines("ends_soon"), soon()], [[], []], "told with more than a day left");
      await tickAt(end - 23 * 3_600_000);
      await tickAt(end - 22 * 3_600_000);
      await tickAt(end - 60_000);
      assert.deepEqual(await lines("ends_soon"), [["agent-1", end]]);
      assert.deepEqual(soon(), [`Ends soon: agent-1 may pay until ${new Date(end).toISOString()}, less than a day from now. After that nothing is signed for it. If it should go on, give it more time in the console, under Agents.`]);
      assert.deepEqual(await lines("ended"), [["second", short]], "only the second agent's time has come");
      // Given more time: the new end gets its own message when its day comes.
      const end2 = Date.now() + 5 * 86_400_000;
      assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { ends_ms: end2 })).status, 200);
      await sleep(40); net.texts.length = 0;
      await tickAt(end2 - 3_600_000);
      assert.deepEqual((await lines("ends_soon")).map((x) => x[1]).sort(), [end, end2]);
      assert.equal(net.texts.length, 1);
    } finally { await done(r); }
  });
  it("an agent's own limit for a single payment: set and taken away over the API, the refusal says whose it was, the other agent is not touched", async () => {
    const r = await rig();
    const u = (n: number) => `http://${r.seller.host}/one${n}`;
    const capOf = (j: any) => j.agents.find((a: any) => a.id === "agent-1").cap_usd;
    try {
      const second = (await r.adm("POST", "/admin/agents", { id: "second", budget_usd: "1", cap_usd: null })).json.token as string;
      for (const bad of ["0", "-1", "x", 1]) assert.equal((await r.adm("PUT", "/admin/agents/agent-1", { cap_usd: bad })).status, 400, String(bad));
      const set = await r.adm("PUT", "/admin/agents/agent-1", { cap_usd: "0.005" });   // the seller asks 0.01
      assert.deepEqual([set.status, capOf(set.json)], [200, "0.005"]);
      assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"].cap_usd, "0.005");
      const stop = await r.call(u(1));
      assert.deepEqual([stop.json.refused?.code, stop.json.refused?.reason], ["CAP", "payment exceeds this agent's own per-payment cap"]);
      assert.equal((await r.call(u(2), second)).json.paid?.usd6, "10000");
      const line = ((await r.adm("GET", "/admin/changes")).json.changes as any[]).find((c) => c.key === "cap_usd");
      assert.deepEqual([line.agent, line.was, line.now], ["agent-1", null, "0.005"]);
      const off = await r.adm("PUT", "/admin/agents/agent-1", { cap_usd: null });
      assert.equal(capOf(off.json), null);
      assert.equal("cap_usd" in JSON.parse(fs.readFileSync(r.file, "utf8")).policy.agents["agent-1"], false);
      assert.equal((await r.call(u(1))).json.paid?.usd6, "10000");
    } finally { await done(r); }
  });
  it("an agent is made with all of its limits at once, or not at all", async () => {
    const r = await rig();
    const cfgOf = () => JSON.parse(fs.readFileSync(r.file, "utf8"));
    try {
      const all = { id: "whole", budget_usd: "1", cap_usd: "0.04", daily_budget_usd: "2", weekly_budget_usd: "5", monthly_budget_usd: "9", seller_daily_budget_usd: "0.5", hosts: ["data.example"], hours: { from: "00:00", to: "23:59", days: [0, 1, 2, 3, 4, 5, 6] } };
      const before = JSON.stringify(cfgOf());
      for (const bad of [{ hosts: [] }, { hosts: ["Not A Host"] }, { hosts: "data.example" }, { hours: { from: "09:00", to: "09:00" } }, { hours: 5 }, { weekly_budget_usd: "0" }, { monthly_budget_usd: 9 }, { seller_daily_budget_usd: "x" }]) {
        assert.equal((await r.adm("POST", "/admin/agents", { ...all, ...bad })).status, 400, JSON.stringify(bad));
      }
      assert.equal(JSON.stringify(cfgOf()), before, "a refused agent left something in the config");
      const made = await r.adm("POST", "/admin/agents", all);
      assert.equal(made.status, 201);
      const a = (await r.adm("GET", "/admin/state")).json.agents.find((x: any) => x.id === "whole");
      const { id: _id, hours, ...plain } = all;
      for (const [k, v] of Object.entries(plain)) assert.deepEqual(a[k], v, k);
      assert.deepEqual([a.hours.from, a.hours.to], [hours.from, hours.to]);
      assert.deepEqual([cfgOf().policy.agents.whole.hosts, cfgOf().agentHours.whole.to], [["data.example"], "23:59"]);
      // From its first payment: the practice seller is not on its list.
      const stop = await r.call(`http://${r.seller.host}/one1`, made.json.token as string);
      assert.equal(stop.json.refused?.code, "HOST");
      const keys = ((await r.adm("GET", "/admin/changes")).json.changes as any[]).filter((c) => c.agent === "whole").map((c) => c.key).sort();
      assert.deepEqual(keys, ["cap_usd", "created", "daily_budget_usd", "hosts", "hours", "monthly_budget_usd", "seller_daily_budget_usd", "weekly_budget_usd"]);
    } finally { await done(r); }
  });
});
