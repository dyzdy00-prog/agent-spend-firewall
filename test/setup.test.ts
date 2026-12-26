// First-run setup (`npm start`): files, modes, hashes; an existing config is never touched.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseConfig } from "../src/firewall.ts";
import { ensureSetup, FIRST_AGENT, readAdminToken, replaceAdminToken } from "../src/setup.ts";
import { checkReport, checkSetup, nodeIsNewEnough, zoneWords } from "../src/check.ts";
import http from "node:http";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const template = JSON.parse(fs.readFileSync(path.join(ROOT, "bench", "config.example.json"), "utf8")) as Record<string, any>;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "asf-setup-"));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const mode = (f: string) => fs.statSync(f).mode & 0o777;

describe("ensureSetup", () => {
  it("creates a private directory, two token files and a config the firewall accepts", () => {
    const dir = path.join(tmpRoot, "a");
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    assert.equal(s.created, true);
    assert.equal(mode(dir), 0o700);
    for (const f of [s.configPath, s.agentTokenPath, s.adminTokenPath]) assert.equal(mode(f), 0o600, f);
    const raw = JSON.parse(fs.readFileSync(s.configPath, "utf8"));
    const cfg = parseConfig(raw);
    const agent = fs.readFileSync(s.agentTokenPath, "utf8").trim();
    const admin = fs.readFileSync(s.adminTokenPath, "utf8").trim();
    assert.match(agent, /^[0-9a-f]{64}$/);
    assert.notEqual(agent, admin);
    assert.deepEqual(cfg.agents, { [sha(agent)]: FIRST_AGENT });
    assert.equal(cfg.adminTokenSha256, sha(admin));
    assert.deepEqual(cfg.allowPrivateHosts, []);
    assert.equal(cfg.storePath, path.join(dir, "state.db"));
    assert.equal(cfg.logPath, path.join(dir, "decisions.jsonl"));
    assert.equal(readAdminToken(s.adminTokenPath), admin);
  });

  it("writes no token into the config", () => {
    const dir = path.join(tmpRoot, "b");
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    const text = fs.readFileSync(s.configPath, "utf8");
    assert.equal(text.includes(fs.readFileSync(s.agentTokenPath, "utf8").trim()), false);
    assert.equal(text.includes(fs.readFileSync(s.adminTokenPath, "utf8").trim()), false);
  });

  it("leaves an existing config and existing tokens exactly as they are", () => {
    const dir = path.join(tmpRoot, "c");
    const first = ensureSetup(dir, path.join(dir, "keys"), template);
    const before = [first.configPath, first.agentTokenPath, first.adminTokenPath].map((f) => fs.readFileSync(f, "utf8"));
    const again = ensureSetup(dir, path.join(dir, "other-keys"), template);
    assert.equal(again.created, false);
    assert.deepEqual([again.configPath, again.agentTokenPath, again.adminTokenPath].map((f) => fs.readFileSync(f, "utf8")), before);
  });

  it("reuses an agent token that is already there", () => {
    const dir = path.join(tmpRoot, "d");
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, "agent.token"), "an-older-agent-token-0123456789\n", { mode: 0o600 });
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    assert.deepEqual(parseConfig(JSON.parse(fs.readFileSync(s.configPath, "utf8"))).agents, { [sha("an-older-agent-token-0123456789")]: FIRST_AGENT });
  });

  it("refuses a token file that others can read, and writes no config", () => {
    const dir = path.join(tmpRoot, "e");
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, "agent.token"), "an-older-agent-token-0123456789\n", { mode: 0o644 });
    assert.throws(() => ensureSetup(dir, path.join(dir, "keys"), template), /must not be readable/);
    assert.equal(fs.existsSync(path.join(dir, "config.json")), false);
  });

  it("does not change the template it was given", () => {
    const copy = JSON.stringify(template);
    ensureSetup(path.join(tmpRoot, "f"), path.join(tmpRoot, "f", "keys"), template);
    assert.equal(JSON.stringify(template), copy);
  });
});

describe("readAdminToken", () => {
  it("returns null for a missing, loose or malformed file", () => {
    const dir = path.join(tmpRoot, "g");
    fs.mkdirSync(dir);
    assert.equal(readAdminToken(path.join(dir, "none")), null);
    fs.writeFileSync(path.join(dir, "loose"), "a".repeat(64), { mode: 0o644 });
    assert.equal(readAdminToken(path.join(dir, "loose")), null);
    fs.writeFileSync(path.join(dir, "odd"), "not hex at all, with spaces", { mode: 0o600 });
    assert.equal(readAdminToken(path.join(dir, "odd")), null);
  });
});

describe("replaceAdminToken", () => {
  it("writes a new token and its hash, keeps both files private, and changes nothing else in the config", () => {
    const dir = path.join(tmpRoot, "new-token");
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    const before = JSON.parse(fs.readFileSync(s.configPath, "utf8"));
    const old = fs.readFileSync(s.adminTokenPath, "utf8").trim();
    before.policy.budget_usd = "0.75"; // something the owner changed since setup
    fs.writeFileSync(s.configPath, JSON.stringify(before, null, 2) + "\n", { mode: 0o600 });
    replaceAdminToken(s);
    const now = readAdminToken(s.adminTokenPath);
    const after = JSON.parse(fs.readFileSync(s.configPath, "utf8"));
    assert.ok(now !== null && now !== old, "the token file still holds the old token");
    assert.match(now, /^[0-9a-f]{64}$/);
    assert.equal(after.adminTokenSha256, sha(now));
    assert.notEqual(after.adminTokenSha256, sha(old), "the old token would still be accepted");
    for (const f of [s.configPath, s.adminTokenPath]) assert.equal(mode(f), 0o600, f);
    assert.deepEqual({ ...after, adminTokenSha256: "", adminTokenSince: 0 }, { ...before, adminTokenSha256: "", adminTokenSince: 0 }, "another setting changed with the token");
    // when each token was made is written with it: by the first setup, and again by the replacement
    assert.ok(Number.isSafeInteger(before.adminTokenSince) && before.adminTokenSince <= Date.now() && before.adminTokenSince > Date.now() - 600_000, `setup wrote adminTokenSince ${before.adminTokenSince}`);
    assert.ok(after.adminTokenSince >= before.adminTokenSince && after.adminTokenSince <= Date.now(), `the replacement wrote adminTokenSince ${after.adminTokenSince}`);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "a temporary file was left behind");
    assert.equal(fs.readFileSync(s.agentTokenPath, "utf8").trim().length, 64, "the agent's token was touched");
    parseConfig(after);
  });
});

describe("SECURITY.md", () => {
  it("says only things the code still does: the option, the files, the words on the page and in the alert", () => {
    const doc = fs.readFileSync(path.join(ROOT, "SECURITY.md"), "utf8");
    const src = (f: string) => fs.readFileSync(path.join(ROOT, "src", f), "utf8");
    assert.ok(doc.includes("npm start -- --new-token") && src("start.ts").includes('"--new-token"'), "the option to replace the token");
    assert.ok(doc.includes("`admin.token`") && src("setup.ts").includes('"admin.token"'), "the token file");
    assert.ok(doc.includes('"Sign out"') && src("console.html").includes('>Sign out<'), "the Sign out button");
    assert.ok(doc.includes("under Connect") && src("console.html").includes('"Replace the admin token"'), "the button that replaces the token");
    assert.ok(doc.includes("wrong token") && src("notify.ts").includes("A wrong admin token was tried at the console"), "the alert for a wrong token");
    assert.ok(doc.includes("told that the token was replaced and when") && src("firewall.ts").includes("replaced_ms: replacedAt") && src("console.html").includes('"The admin token was replaced at "'), "a console told of the replacement");
    assert.ok(doc.includes("how long the token in use has been in use") && src("console.html").includes('"This token has been in use since "') && src("setup.ts").includes("adminTokenSince"), "the token's age");
    assert.ok(doc.includes("`admin-tries.json`") && src("firewall.ts").includes('"admin-tries.json"'), "the file that keeps the count of wrong tokens");
    assert.ok(doc.includes("view-only token") && src("firewall.ts").includes("viewerTokenSha256") && src("firewall.ts").includes('if (viewer && method !== "GET") return reply(res, 403'), "the view-only token is refused everything but a question");
    assert.ok(doc.includes('"You are looking only"') && src("console.html").includes('"You are looking only."'), "what a console opened with the view-only token says");
    assert.ok(doc.includes("A console left open can sign itself out") && src("console.html").includes('"asf-idle"') && src("console.html").includes('"This page signed itself out: nobody had touched it for "'), "the console that signs itself out");
    assert.ok(doc.includes("`GET /healthz`") && src("firewall.ts").includes('url.pathname === "/healthz"') && /healthz"\) return send\(res, 200, \{ ok: true, version: VERSION, started_ms: startedMs \}\)/.test(src("firewall.ts")), "what /healthz says, and no more");
    assert.ok(doc.includes("cannot be put in a frame") && src("firewall.ts").includes("frame-ancestors 'none'"), "no frames");
    assert.ok(doc.includes("loopback host names") && src("firewall.ts").includes("DNS-rebinding guard"), "the host-name guard");
    assert.ok(doc.includes('"What is enforced"') && fs.readFileSync(path.join(ROOT, "README.md"), "utf8").includes("## What is enforced"), "the README heading it points to");
    for (const m of doc.matchAll(/`((?:src|test|docs|bench)\/[^`]*)`/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1]!)), `SECURITY.md names ${m[1]}, which is not in the repository`);
  });
});


describe("npm start -- --check", () => {
  const serve = async (answer: (rs: http.ServerResponse) => void) => {
    const srv = http.createServer((_q, rs) => answer(rs));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    return { port: (srv.address() as { port: number }).port, close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
  };
  const freePort = async () => { const s = await serve(() => {}); await s.close(); return s.port; };
  const snapshot = (dir: string) => fs.readdirSync(dir, { recursive: true }).map((f) => { const p = path.join(dir, String(f)); const st = fs.statSync(p); return `${f} ${st.mode} ${st.isFile() ? sha(fs.readFileSync(p, "utf8")) : ""}`; }).sort().join("\n");

  it("a fresh setup has nothing to fix; the check changes no file and prints no token", async () => {
    const dir = path.join(tmpRoot, "chk-a");
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    const before = snapshot(dir);
    const lines = await checkSetup(dir, { port: await freePort() });
    const rep = checkReport(lines);
    assert.equal(rep.code, 0, rep.text);
    assert.match(rep.text, /Nothing to fix\./);
    assert.match(rep.text, /free for `npm start`/);
    assert.equal(snapshot(dir), before, "the check changed a file");
    for (const f of [s.agentTokenPath, s.adminTokenPath]) assert.ok(!rep.text.includes(fs.readFileSync(f, "utf8").trim()), "the check printed a token");
  });

  it("who cannot pay and why: a pause, an agent's pause, an end that came, an end ahead, hours and the clock they go by are notes, not faults", async () => {
    const dir = path.join(tmpRoot, "chk-time");
    ensureSetup(dir, path.join(dir, "keys"), template);
    const file = path.join(dir, "config.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const id = Object.keys(raw.policy.agents)[0]!;
    // 2026-01-14 is a Wednesday; 12:00 by this machine's clock.
    const now = new Date(2026, 0, 14, 12, 0, 0), plain = checkReport(await checkSetup(dir, { port: await freePort(), now }));
    assert.equal(/paused|time ended|may pay until|pays only|machine's clock/.test(plain.text), false, "a fresh setup has nothing to say about time");
    const write = (more: Record<string, unknown>) => fs.writeFileSync(file, JSON.stringify({ ...raw, ...more }, null, 2));
    const past = now.getTime() - 3_600_000, ahead = now.getTime() + 86_400_000;
    write({ paused: true, pausedUntil: ahead, pausedAgents: [id], agentEnds: { [id]: past }, agentHours: { [id]: { from: "09:00", to: "18:00", days: [1, 2, 3, 4, 5] } } });
    const a = checkReport(await checkSetup(dir, { port: await freePort(), now }));
    assert.equal(a.code, 0, a.text);
    for (const line of [
      `note All payments are paused until ${new Date(ahead).toISOString()}: nothing is signed for any agent`,
      `note Agent ${id} is paused until the owner resumes it: nothing is signed for it`,
      `note Agent ${id}'s time ended ${new Date(past).toISOString()}: nothing is signed for it until it is given more time in the console`,
      `note Agent ${id} pays only between 09:00 and 18:00 on Mon Tue Wed Thu Fri: it is inside those hours now`,
      `note The hours go by this machine's clock: 12:00 now, ${zoneWords(0 - now.getTimezoneOffset())}`,
    ]) assert.ok(a.text.split("\n").includes(line), `missing: ${line}\n${a.text}`);
    write({ agentEnds: { [id]: ahead }, agentHours: { [id]: { from: "22:00", to: "06:00" } } });
    const b = checkReport(await checkSetup(dir, { port: await freePort(), now }));
    assert.ok(b.text.includes(`note Agent ${id} may pay until ${new Date(ahead).toISOString()}\n`), b.text);
    assert.ok(b.text.includes(`note Agent ${id} pays only between 22:00 and 06:00: it is outside those hours now\n`), b.text);
    assert.equal(/All payments are paused|is paused/.test(b.text), false);
    assert.deepEqual([0, 120, -210, 345, -60].map(zoneWords), ["UTC+0", "UTC+2", "UTC\u22123:30", "UTC+5:45", "UTC\u22121"]);
  });

  it("no settings yet: one note, nothing created", async () => {
    const dir = path.join(tmpRoot, "chk-none");
    const rep = checkReport(await checkSetup(dir));
    assert.equal(rep.code, 0);
    assert.match(rep.text, /note No settings yet/);
    assert.equal(fs.existsSync(dir), false, "the check created the folder");
  });

  it("a file others can read, a token that does not fit and an old Node are each named with what to do", async () => {
    const dir = path.join(tmpRoot, "chk-b");
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    fs.chmodSync(s.configPath, 0o644);
    fs.writeFileSync(s.adminTokenPath, "not-the-token\n", { mode: 0o600 });
    const rep = checkReport(await checkSetup(dir, { port: await freePort(), nodeVersion: "22.11.0" }));
    assert.equal(rep.code, 1);
    assert.match(rep.text, /FIX  ?Node 22\.11\.0 is too old/);
    assert.ok(rep.text.includes(`mode 644). Fix: chmod 600 '${s.configPath}'`), rep.text);
    assert.match(rep.text, /FIX  ?The admin token in admin\.token is not the one the config accepts\. Fix: npm start -- --new-token/);
    assert.match(rep.text, /3 things to fix\./);
    assert.ok(!rep.text.includes("not-the-token"));
    assert.equal(nodeIsNewEnough("23.6.0"), true); assert.equal(nodeIsNewEnough("23.5.9"), false); assert.equal(nodeIsNewEnough("25.0.0"), true);
  });

  it("a config the firewall refuses is said in the firewall's words", async () => {
    const dir = path.join(tmpRoot, "chk-c");
    const s = ensureSetup(dir, path.join(dir, "keys"), template);
    const raw = JSON.parse(fs.readFileSync(s.configPath, "utf8"));
    raw.paused = "yes";
    fs.writeFileSync(s.configPath, JSON.stringify(raw), { mode: 0o600 });
    const rep = checkReport(await checkSetup(dir, { port: await freePort() }));
    assert.equal(rep.code, 1);
    assert.match(rep.text, /The config is refused: .*paused must be true or false/);
  });

  it("the port: a running firewall is a note with its version; anything else there is to be fixed", async () => {
    const dir = path.join(tmpRoot, "chk-d");
    ensureSetup(dir, path.join(dir, "keys"), template);
    const ours = await serve((rs) => { rs.writeHead(200, { "content-type": "application/json" }); rs.end(JSON.stringify({ ok: true, version: "9.9.9", started_ms: 1700000000000 })); });
    const other = await serve((rs) => { rs.writeHead(404); rs.end("nope"); });
    try {
      const a = checkReport(await checkSetup(dir, { port: ours.port }));
      assert.equal(a.code, 0, a.text);
      assert.match(a.text, /note A firewall is already running on 127\.0\.0\.1:\d+: version 9\.9\.9, started 2023-11-14T/);
      const b = checkReport(await checkSetup(dir, { port: other.port }));
      assert.equal(b.code, 1);
      assert.match(b.text, /Something that is not this firewall answers on 127\.0\.0\.1:\d+\. Start on another port: ASF_PORT=8500 npm start/);
    } finally { await ours.close(); await other.close(); }
  });
});

describe("the landing page's answers", () => {
  it("name only things that are there: the tools, the folder, the health address, the networks, the licence, the README heading", () => {
    const page = fs.readFileSync(path.join(ROOT, "docs", "index.html"), "utf8");
    const faq = page.slice(page.indexOf('<section id="faq">'), page.indexOf('<section id="start"'));
    assert.equal((faq.match(/<details>/g) ?? []).length, 8, "eight questions");
    const src = (f: string) => fs.readFileSync(path.join(ROOT, "src", f), "utf8");
    for (const tool of ["find_paid_resources", "fetch_paid_resource", "spend_report"]) assert.ok(faq.includes(`<code>${tool}</code>`) && src("mcp.ts").includes(`name: "${tool}"`), `the tool ${tool}`);
    assert.ok(faq.includes("<code>~/.agent-spend-firewall</code>") && src("setup.ts").includes(".agent-spend-firewall"), "the settings folder");
    assert.ok(faq.includes("<code>/healthz</code>") && src("firewall.ts").includes('url.pathname === "/healthz"'), "the health address");
    assert.ok(faq.includes("view-only token") && src("firewall.ts").includes("viewerTokenSha256"), "the view-only token");
    assert.ok(faq.includes("Base Sepolia and Solana devnet") && template.policy.networks.includes("eip155:84532") && template.policy.networks.some((n: string) => n.startsWith("solana:")), "the networks");
    assert.ok(faq.includes("Apache-2.0") && fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8").includes("Apache License"), "the licence");
    assert.ok(faq.includes("#limits-and-open-issues") && fs.readFileSync(path.join(ROOT, "README.md"), "utf8").includes("## Limits and open issues"), "the README heading it links to");
    assert.ok(faq.includes("<code>exact</code>") && fs.readFileSync(path.join(ROOT, "README.md"), "utf8").includes("`exact` scheme only"), "the scheme");
    const log = fs.readFileSync(path.join(ROOT, "client-test", "results", "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const signed = (name: string, client: string) => log.filter((x) => x.case === name && x.client === client && x.signed).map((x) => x.signed.authorization.value);
    for (const c of ["fetch", "axios", "python"]) assert.deepEqual([signed("hundred_calls", c), signed("over_cap", c)], [Array(100).fill("990000"), []], `what ${c} signed, in the published log`);
    assert.ok(faq.includes("they signed $0.99 a hundred times") && faq.includes("refuse more than $1 at a time"), "what the clients sign");
  });

  it("the public pages name their own address, are all in the site map, link only to files that are there, and show the budget code that was run", () => {
    const docs = path.join(ROOT, "docs"), base = "https://dyzdy00-prog.github.io/agent-spend-firewall/";
    const pages = ["", ...fs.readdirSync(docs, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "console" && fs.existsSync(path.join(docs, d.name, "index.html"))).map((d) => d.name + "/")];
    const map = [...fs.readFileSync(path.join(docs, "sitemap.xml"), "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort();
    assert.deepEqual(map, pages.map((p) => base + p).sort(), "the site map");
    for (const p of pages) {
      const html = fs.readFileSync(path.join(docs, p, "index.html"), "utf8");
      assert.ok(html.includes(`<link rel="canonical" href="${base + p}">`), `${p || "the landing page"} names its address`);
      assert.match(html, /<meta property="og:image" content="https:/, "a share picture with its full address");
      for (const [, href] of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
        if (/^(https:|#)/.test(href!)) continue;
        assert.ok(fs.existsSync(path.join(docs, p, href!.replace(/[?#].*$/, ""))), `${p}: ${href}`);
      }
    }
    for (const [page, file] of [["limit-agent-spending", "budget.mjs"], ["signature-validity", "validity.mjs"]] as const) {
      const shown = fs.readFileSync(path.join(docs, page, "index.html"), "utf8").match(/<pre tabindex="0"><code>([\s\S]*?)<\/code>/)![1]!;
      const plain = shown.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
      assert.equal(plain, fs.readFileSync(path.join(ROOT, "client-test", file), "utf8").trimEnd(), `the code on the page ${page}`);
    }
  });

  it("what the pages say about Coinbase's client and about how long a signature is valid is in the published logs", () => {
    const read = (f: string) => fs.readFileSync(path.join(ROOT, "client-test", "results", f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const signed = (log: any[], client: string, name: string) => log.filter((x) => x.client === client && x.case === name && x.signed).map((x) => ({ usd6: Number(x.signed.authorization.value), s: Number(x.signed.authorization.validBefore) - Date.parse(x.t) / 1000 }));
    const cdp = read("cdp-log.jsonl"), log = read("log.jsonl"), sums = (c: string, n: string) => signed(cdp, c, n).map((x) => x.usd6);
    assert.deepEqual(["over_cap", "million", "unknown_token"].map((n) => sums("cdp", n)), [[1_010_000], [1_000_000_000_000], [10_000]]);
    assert.deepEqual(["under_cap", "over_cap", "million", "ten_years"].map((n) => sums("cdp-limits", n)), [[], [], [], []]);
    assert.deepEqual([sums("cdp-limits", "hundred_calls_v1"), sums("cdp-limits", "unknown_token"), sums("cdp-limits", "other_payee").length], [Array(11).fill(90_000), [10_000], 2]);
    for (const [l, c] of [[log, "fetch"], [log, "axios"], [log, "python"], [log, "fetch-v1"], [cdp, "cdp"]] as const) {
      assert.ok(Math.abs(signed(l, c, "basic")[0]!.s - 300) < 5 && signed(l, c, "ten_years")[0]!.s > 315_000_000, c);
    }
    assert.ok(Math.abs(signed(cdp, "cdp", "ttl_text")[0]!.s / 31_557_600 - 57_000) < 500, "the number sent as text");
  });
});

describe("the landing page on one agent's limits", () => {
  it("names the limit for a single payment, the agent made whole and what the backup holds, as the code does them", () => {
    const page = fs.readFileSync(path.join(ROOT, "docs", "index.html"), "utf8");
    const src = (f: string) => fs.readFileSync(path.join(ROOT, "src", f), "utf8");
    const con = src("console.html"), fw = src("firewall.ts"), policy = src("policy.ts");
    assert.ok(page.includes("An agent's own limit for a single payment, below the rule for everyone") && policy.includes("if (ac < cap) cap = ac;") && con.includes('id: "lmCap"'), "the lower of the two holds");
    const post = /for \(const k of Object\.keys\(v\)\) if \(!(\["id"[^\]]*\])/.exec(fw), kept = /var AGENT_LIMITS = (\[[^\]]*\])/.exec(con);
    assert.ok(post && kept, "the two lists of fields");
    const takes = JSON.parse(post[1]!) as string[], saves = JSON.parse(kept[1]!) as string[];
    assert.ok(page.includes("made with all of its limits at once"));
    // What the backup saves of an agent is what an agent can be made with: a limit added to one and not the other is caught here.
    assert.deepEqual(takes.filter((k) => k !== "id" && k !== "ends_ms").sort(), [...saves].sort(), "an agent's limits: made with, and saved");
    assert.ok(page.includes("each agent's limits, sellers and hours as a file") && saves.includes("hosts") && saves.includes("hours"), "what the file holds");
  });
});

describe("the landing page's section on time", () => {
  it("says only what the code does: an end at creation, the message, days, reading ahead, the two buttons", () => {
    const page = fs.readFileSync(path.join(ROOT, "docs", "index.html"), "utf8");
    const part = page.slice(page.indexOf('<section id="when"'), page.indexOf('<section id="how"'));
    const src = (f: string) => fs.readFileSync(path.join(ROOT, "src", f), "utf8");
    const con = src("console.html"), fw = src("firewall.ts");
    assert.equal((part.match(/<dt>/g) ?? []).length, 4, "four facts");
    assert.ok(part.includes("For a day, a week, a month") && con.includes('"for one day"') && con.includes('"for one week"') && con.includes('"for 30 days"'), "the three lengths the form offers");
    assert.ok(part.includes("a message when its time ends") && src("notify.ts").includes("`Time ended: ${who} was allowed to pay until") && fw.includes("tellEndedAgents(nowS * 1000)"), "the message when the time ends");
    assert.ok(part.includes("on working days") && con.includes('id: "agHrD" + d') && fw.includes("return h.days.includes(day);"), "days of the week");
    assert.ok(part.includes("through midnight") && fw.includes("a > b && now < b ? (at.getDay() + 6) % 7"), "hours through midnight");
    assert.ok(part.includes("until when it may pay and at which hours") && src("mcp.ts").includes("`You may pay until ${") && src("mcp.ts").includes("`You pay only between ${"), "what the agent reads ahead");
    assert.ok(part.includes("why and from when it can pay again") && src("mcp.ts").includes("Paying is possible again from"), "what a stopped agent is told");
    // "A week or longer": the firewall stays silent for an end set a day ahead or less.
    assert.ok(part.includes("for a week or longer also a day before") && fw.includes("END_SOON_MS = 24 * 3600 * 1000") && fw.includes("ends - set.ts * 1000 <= END_SOON_MS) continue;") && src("notify.ts").includes("`Ends soon: ${who} may pay until"), "the message a day before");
    assert.ok(part.includes("one press each") && con.includes('hours: { from: "09:00", to: "18:00", days: [1, 2, 3, 4, 5] }') && con.includes('hours: { from: "22:00", to: "06:00" }'), "the two usual hours");
    assert.ok(part.includes("told when less than a day is left") && src("mcp.ts").includes("That is less than a day from now."), "the agent near its end");
    assert.ok(part.includes("those whose time ends within a day") && con.includes('"Time ends within a day"') && con.includes('id: "snDay-" + a.id, text: "One more day"'), "the card of agents about to end");
    assert.ok(part.includes("Another like it copies the limits, not the token") && con.includes('text: "Another like it"'), "another agent like this one");
    // The page counts the demo's trouble buttons; the count is held to the console.
    const n = (/press the (\w+) buttons under \u201cWhen the firewall has trouble\u201d/.exec(page) ?? [])[1];
    const made = con.slice(con.indexOf('text: "When the firewall has trouble"'), con.indexOf('return h("button", { class: "act", id: "tr-" + t[0]')).match(/^\s*\["[a-z]+", "/gm) ?? [];
    assert.equal(n, ["zero", "one", "two", "three", "four", "five", "six", "seven"][made.length], `the page says ${n} buttons, the demo has ${made.length}`);
    assert.ok(part.includes("Resume, or One more day") && con.includes('text: "Resume", onclick') && con.includes('text: "One more day", onclick') && con.includes('"Cannot pay right now"'), "the two buttons of the first page's card");
  });
});
