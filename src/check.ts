// `npm start -- --check`: looks at the setup and says, line by line, what is right and what to fix. It creates nothing,
// changes nothing and prints no token and no key.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { daysWords, inHours, loadConfig, type FirewallConfig } from "./firewall.ts";

/** ok: true = as it should be; false = the owner should fix it (the text says how); null = a note. */
export interface CheckLine { ok: boolean | null; text: string }

const PRIVATE_FILE = 0o600, PRIVATE_DIR = 0o700;
const modeOf = (f: string): number | null => { try { return fs.statSync(f).mode & 0o777; } catch { return null; } };
const oct = (m: number) => m.toString(8).padStart(3, "0");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export function nodeIsNewEnough(v: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(v);
  return m !== null && (Number(m[1]) > 23 || (Number(m[1]) === 23 && Number(m[2]) >= 6));
}

/** "UTC+2", "UTC−3:30": a clock's distance from UTC, from minutes east of it. */
export function zoneWords(offsetMin: number): string {
  const ab = Math.abs(offsetMin);
  return `UTC${offsetMin < 0 ? "\u2212" : "+"}${Math.floor(ab / 60)}${ab % 60 ? `:${String(ab % 60).padStart(2, "0")}` : ""}`;
}

/** Who cannot pay by this config at this moment, and why; the ends and hours that are set; the clock the hours go by. Notes only: none of it is a fault. */
export function timeNotes(cfg: FirewallConfig, now: Date = new Date()): CheckLine[] {
  const out: CheckLine[] = [], ms = now.getTime(), iso = (t: number) => new Date(t).toISOString();
  const ids = Object.keys(cfg.policy.agents);
  if (cfg.paused) out.push({ ok: null, text: `All payments are paused${cfg.pausedUntil !== undefined ? ` until ${iso(cfg.pausedUntil)}` : " until the owner resumes them in the console"}: nothing is signed for any agent` });
  let hours = false;
  for (const id of ids) {
    if (cfg.pausedAgents.includes(id)) {
      const u = Object.hasOwn(cfg.pausedAgentsUntil, id) ? cfg.pausedAgentsUntil[id] : undefined;
      out.push({ ok: null, text: `Agent ${id} is paused${u !== undefined ? ` until ${iso(u)}` : " until the owner resumes it"}: nothing is signed for it` });
    }
    if (Object.hasOwn(cfg.agentEnds, id)) {
      const e = cfg.agentEnds[id]!;
      out.push({ ok: null, text: ms >= e ? `Agent ${id}'s time ended ${iso(e)}: nothing is signed for it until it is given more time in the console` : `Agent ${id} may pay until ${iso(e)}` });
    }
    if (Object.hasOwn(cfg.agentHours, id)) {
      const h = cfg.agentHours[id]!; hours = true;
      out.push({ ok: null, text: `Agent ${id} pays only between ${h.from} and ${h.to}${h.days === undefined ? "" : ` on ${daysWords(h.days)}`}: it is ${inHours(h, now) ? "inside" : "outside"} those hours now` });
    }
  }
  if (hours) out.push({ ok: null, text: `The hours go by this machine's clock: ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")} now, ${zoneWords(0 - now.getTimezoneOffset())}` });
  return out;
}

export async function checkSetup(dir: string, o: { nodeVersion?: string; port?: number; posix?: boolean; now?: Date } = {}): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  const posix = o.posix ?? process.platform !== "win32";
  const node = o.nodeVersion ?? process.versions.node;
  out.push(nodeIsNewEnough(node) ? { ok: true, text: `Node ${node}` } : { ok: false, text: `Node ${node} is too old: the firewall needs 23.6 or newer` });

  if (modeOf(dir) === null) {
    out.push({ ok: null, text: `No settings yet in ${dir}. \`npm start\` creates them on its first run.` });
    return out;
  }
  const priv = (f: string, want: number, what: string): boolean => {
    const m = modeOf(f);
    if (m === null) { out.push({ ok: false, text: `${what} is missing: ${f}` }); return false; }
    if (posix && m !== want) { out.push({ ok: false, text: `${what} can be read by others (mode ${oct(m)}). Fix: chmod ${oct(want)} '${f}'` }); return true; }
    out.push({ ok: true, text: `${what} is private: ${f}` });
    return true;
  };
  priv(dir, PRIVATE_DIR, "The settings folder");

  const configPath = path.join(dir, "config.json");
  let cfg: FirewallConfig | null = null;
  if (priv(configPath, PRIVATE_FILE, "The config file")) {
    try { cfg = loadConfig(configPath); out.push({ ok: true, text: `The config is one the firewall accepts: ${Object.keys(cfg.policy.agents).length} agent(s) in the rules` }); }
    catch (e) { out.push({ ok: false, text: `The config is refused: ${e instanceof Error ? e.message : "unknown error"}` }); }
  }

  const tokenOf = (f: string): string | null => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return null; } };
  const agentFile = path.join(dir, "agent.token"), adminFile = path.join(dir, "admin.token");
  if (priv(agentFile, PRIVATE_FILE, "The first agent's token file") && cfg !== null) {
    const t = tokenOf(agentFile);
    out.push(t !== null && Object.hasOwn(cfg.agents, sha(t)) ? { ok: true, text: "The agent token is one this config knows" }
      : { ok: false, text: "The agent token in agent.token belongs to no agent in this config: create an agent in the console and save its token there" });
  }
  if (cfg !== null && cfg.adminTokenSha256 === undefined) out.push({ ok: null, text: "The console is off: the config has no adminTokenSha256" });
  else if (priv(adminFile, PRIVATE_FILE, "The admin token file") && cfg !== null) {
    const t = tokenOf(adminFile);
    out.push(t !== null && sha(t) === cfg.adminTokenSha256 ? { ok: true, text: "The admin token opens the console" }
      : { ok: false, text: "The admin token in admin.token is not the one the config accepts. Fix: npm start -- --new-token" });
  }

  if (cfg !== null) {
    out.push(...timeNotes(cfg, o.now));
    let keys: string[] = [];
    try { keys = fs.readdirSync(cfg.keyDir).filter((f) => fs.statSync(path.join(cfg!.keyDir, f)).isFile()); } catch { /* no keys yet */ }
    if (keys.length === 0) out.push({ ok: null, text: `No wallet key yet in ${cfg.keyDir}. The firewall makes a testnet key when it first starts.` });
    else {
      const loose = keys.filter((f) => posix && modeOf(path.join(cfg!.keyDir, f)) !== PRIVATE_FILE);
      out.push(loose.length === 0 ? { ok: true, text: `The wallet key files are private: ${cfg.keyDir}` }
        : { ok: false, text: `A wallet key file can be read by others. Fix: chmod 600 ${loose.map((f) => `'${path.join(cfg!.keyDir, f)}'`).join(" ")}` });
    }
    const stateDir = path.dirname(cfg.storePath);
    try { fs.accessSync(stateDir, fs.constants.W_OK); out.push({ ok: true, text: `The firewall can write its state in ${stateDir}` }); }
    catch { out.push({ ok: false, text: `The firewall cannot write in ${stateDir}, where its state file belongs` }); }

    const port = o.port ?? cfg.listen.port, at = `${cfg.listen.host}:${port}`;
    try {
      const r = await fetch(`http://${at}/healthz`, { signal: AbortSignal.timeout(1500) });
      let j: Record<string, unknown> | null = null;
      try { j = (await r.json()) as Record<string, unknown>; } catch { /* not ours */ }
      if (r.status === 200 && j !== null && j["ok"] === true && typeof j["version"] === "string") {
        out.push({ ok: null, text: `A firewall is already running on ${at}: version ${j["version"]}${typeof j["started_ms"] === "number" ? `, started ${new Date(j["started_ms"]).toISOString()}` : ""}. Its console: http://${at}/app` });
      } else out.push({ ok: false, text: `Something that is not this firewall answers on ${at}. Start on another port: ASF_PORT=8500 npm start` });
    } catch (e) {
      const code = ((e as { cause?: { code?: string } }).cause?.code) ?? "";
      out.push(code === "ECONNREFUSED" ? { ok: true, text: `Nothing is listening on ${at}: free for \`npm start\`` }
        : { ok: false, text: `Something holds ${at} and does not answer. Start on another port: ASF_PORT=8500 npm start` });
    }
  }
  return out;
}

/** The lines as the terminal shows them, and the exit code: 1 when anything is to be fixed. */
export function checkReport(lines: readonly CheckLine[]): { text: string; code: number } {
  const bad = lines.filter((l) => l.ok === false).length;
  const body = lines.map((l) => `${l.ok === true ? "ok  " : l.ok === false ? "FIX " : "note"} ${l.text}`).join("\n");
  return { text: `${body}\n\n${bad === 0 ? "Nothing to fix." : `${bad} thing${bad === 1 ? "" : "s"} to fix.`}`, code: bad === 0 ? 0 : 1 };
}
