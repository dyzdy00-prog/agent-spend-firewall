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
    assert.ok(doc.includes("cannot be put in a frame") && src("firewall.ts").includes("frame-ancestors 'none'"), "no frames");
    assert.ok(doc.includes("loopback host names") && src("firewall.ts").includes("DNS-rebinding guard"), "the host-name guard");
    assert.ok(doc.includes('"What is enforced"') && fs.readFileSync(path.join(ROOT, "README.md"), "utf8").includes("## What is enforced"), "the README heading it points to");
    for (const m of doc.matchAll(/`((?:src|test|docs|bench)\/[^`]*)`/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1]!)), `SECURITY.md names ${m[1]}, which is not in the repository`);
  });
});

