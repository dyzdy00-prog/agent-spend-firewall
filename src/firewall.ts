// M6: the firewall process. Contract: contracts/M6-firewall.md.
// The agent never holds a key and never talks to the seller: it asks this process to fetch a URL.
// Every signature goes through reader (M2/M3) -> policy + state (M1/M4) -> guarded signer (M5).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { readEvm } from "./evm.ts";
import { defaultKeyDir, loadOrCreateKeys } from "./keys.ts";
import { DAY_S, MONTH_S, WEEK_S, checkPolicy, evaluate, findAsset, hostOf, minPruneKeepS, toAtoms, usd6Of } from "./policy.ts";
import { guardedEvmSigner, guardedSvmSigner, RefusedError } from "./signers.ts";
import type { Gate } from "./signers.ts";
import { openStore } from "./store.ts";
import type { FirewallStore } from "./store.ts";
import { load as loadCatalog, lookup as catalogLookup, priceCheck, search as catalogSearch } from "./catalog.ts";
import type { CatalogEntry } from "./catalog.ts";
import { createReaderKey, type ReaderKey } from "./readerkey.ts";
import { readSvm } from "./svm.ts";
import { BlockedAddressError, guardedGet } from "./netguard.ts";
import { createNotifier, crossedWarn, dueDay, sampleTexts, changeWords } from "./notify.ts";
import type { Notifier, NotifierOptions, Summary } from "./notify.ts";
import type {
  AssetRule, Chain, Decision, EvmSignable, PaymentIntent, Policy, ReaderContext, ReadResult, RefusalCode, Store,
} from "./types.ts";

// ---------------------------------------------------------------- config

export interface FirewallConfig {
  listen: { host: string; port: number };
  keyDir: string;
  storePath: string;
  logPath: string;
  svmRpcUrl?: string;
  /** host[:port] values (as hostOf returns them) that may resolve to private or loopback addresses — the local bench only. */
  allowPrivateHosts: string[];
  /** sha256 hex of the bearer token -> agent id */
  agents: Record<string, string>;
  assets: AssetRule[];
  policy: Policy;
  /** Seconds a delivered paid response is served again from memory without paying (0 = off). */
  cache_ttl_s: number;
  /** When true, a purchase one agent paid for answers the same URL for the owner's other agents while it is cached. Default false. */
  share_cache: boolean;
  /** The owner's stop switch: while true nothing is signed, for any agent. Kept in the config file, so a restart stays paused. */
  paused: boolean;
  /** Directory holding `catalog.json` (written by `node src/catalog.ts refresh`). Default: the directory of `storePath`. */
  catalogDir: string;
  /** Refuse (OVERPRICED) when the live price exceeds the catalog price by more than this factor. Absent = no check. */
  max_price_vs_catalog?: number;
  /** Refuse (PRICE_JUMP) when an address asks more than this factor times what it cost the last time it delivered. Absent = no check. */
  max_price_jump?: number;
  /** Pause an agent by itself after this many refusals in a row (a payment in between starts the count again). Absent = never. */
  auto_pause_after?: number;
  /** M8: sha256 hex of the owner's admin token. Absent (or the example placeholder) = console disabled. */
  adminTokenSha256?: string;
  /** When the admin token now in force was made, in ms since 1970. Written by setup and by every replacement; absent in older configs. */
  adminTokenSince?: number;
  /** sha256 of a second token that may ask the admin API and change nothing. Absent = there is no such token. */
  viewerTokenSha256?: string;
  viewerTokenSince?: number;
  /** When a pause of all payments ends by itself, in milliseconds since 1970. Only read while `paused` is true. */
  pausedUntil?: number;
  /** M8: payments whose usd value is above this wait for the owner. Absent = no approvals. */
  approve_above_usd?: string;
  /** M8: seconds a payment waits for the owner (10..3600, default 120). */
  approval_timeout_s: number;
  /** M8: agent ids whose tokens were revoked through the admin API (kept so the console can list them). */
  revokedAgents: string[];
  /** Agents the owner has paused one by one: nothing is signed for them until resumed. Kept in the config file. */
  pausedAgents: string[];
  /** When the pause of one agent ends by itself: agent id to milliseconds since 1970. Only read for agents in pausedAgents. */
  pausedAgentsUntil: Record<string, number>;
  /** The end the owner gave an agent: from that time (milliseconds since 1970) nothing is signed for it. */
  agentEnds: Record<string, number>;
  /** The hours of the day an agent may pay in, by this machine's clock: "HH:MM" to "HH:MM"; from later than to means through midnight. */
  agentHours: Record<string, AgentHours>;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

import { VERSION } from "./version.ts";

/** How long before an agent's end the owner is told that it is near. */
export const END_SOON_MS = 24 * 3600 * 1000;
export interface AgentHours { from: string; to: string; days?: number[] }
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** The days as people say them, Monday first: "Mon Tue Wed Thu Fri". */
export function daysWords(days: number[]): string { return [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(" "); }
/** A copy with only what hours are made of; days sorted, and left out when they are all seven. */
export function cleanHours(h: AgentHours): AgentHours {
  const days = h.days === undefined ? undefined : [...h.days].sort((a, b) => a - b);
  return days === undefined || days.length === 7 ? { from: h.from, to: h.to } : { from: h.from, to: h.to, days };
}
const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export function isAgentHours(x: unknown): x is AgentHours {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  const d = o["days"];
  if (d !== undefined && !(Array.isArray(d) && d.length >= 1 && d.length <= 7 && d.every((x) => Number.isInteger(x) && x >= 0 && x <= 6) && new Set(d).size === d.length)) return false;
  return Object.keys(o).length === (d === undefined ? 2 : 3) && typeof o["from"] === "string" && typeof o["to"] === "string" && HHMM.test(o["from"]) && HHMM.test(o["to"]) && o["from"] !== o["to"];
}
/** True when the clock of `at` is inside the hours: from is in, to is out; from later than to runs through midnight. */
export function inHours(h: AgentHours, at: Date): boolean {
  const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const now = at.getHours() * 60 + at.getMinutes(), a = m(h.from), b = m(h.to);
  if (!(a < b ? now >= a && now < b : now >= a || now < b)) return false;
  if (h.days === undefined) return true;
  // Hours through midnight belong to the day they started on: Friday 22:00 to 06:00 still holds on Saturday at 03:00.
  const day = a > b && now < b ? (at.getDay() + 6) % 7 : at.getDay();
  return h.days.includes(day);
}

export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function isLoopbackHost(h: string): boolean {
  return h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Pure: validates a parsed config object and expands `~`. Throws on anything unusable (fail closed). */
/** Short machine reason from a base64-JSON `PAYMENT-RESPONSE` header, if it reports a failed settlement. */
export function settleReasonFromHeader(h: string | null): string | undefined {
  if (!h) return undefined;
  try {
    const j = JSON.parse(Buffer.from(h, "base64").toString("utf8")) as { success?: unknown; errorReason?: unknown };
    if (j.success === false && typeof j.errorReason === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(j.errorReason)) return j.errorReason;
  } catch { /* not base64 JSON */ }
  return undefined;
}

export function parseConfig(raw: unknown): FirewallConfig {
  const bad: string[] = [];
  if (!isObj(raw)) throw new Error("config: must be a JSON object");
  const str = (name: string, v: unknown): string => {
    if (typeof v !== "string" || v === "") { bad.push(`${name} must be a non-empty string`); return ""; }
    return v;
  };
  const dec = (name: string, v: unknown): string => {
    try { toAtoms(v as string, 6); } catch { bad.push(`${name} must be a decimal string with at most 6 fraction digits`); }
    return v as string;
  };
  const int = (name: string, v: unknown, min: number): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min) { bad.push(`${name} must be an integer >= ${min}`); return 0; }
    return v;
  };

  const l = raw.listen;
  let listen = { host: "", port: 0 };
  if (!isObj(l)) bad.push("listen must be an object");
  else listen = { host: str("listen.host", l.host), port: int("listen.port", l.port, 0) };
  if (listen.port > 65535) bad.push("listen.port out of range");

  const keyDir = expandHome(raw.keyDir === undefined ? defaultKeyDir() : str("keyDir", raw.keyDir));
  const storePath = expandHome(str("storePath", raw.storePath));
  const logPath = expandHome(str("logPath", raw.logPath));

  let svmRpcUrl: string | undefined;
  if (raw.svmRpcUrl !== undefined) {
    svmRpcUrl = str("svmRpcUrl", raw.svmRpcUrl);
    try {
      const u = new URL(svmRpcUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") bad.push("svmRpcUrl must be http(s)");
    } catch { bad.push("svmRpcUrl is not a URL"); }
  }

  const allowPrivateHosts: string[] = [];
  if (raw.allowPrivateHosts !== undefined) {
    if (!Array.isArray(raw.allowPrivateHosts) || !raw.allowPrivateHosts.every((h) => typeof h === "string" && h !== "")) {
      bad.push("allowPrivateHosts must be an array of host[:port] strings");
    } else allowPrivateHosts.push(...(raw.allowPrivateHosts as string[]).map((h) => h.toLowerCase()));
  }

  const agents: Record<string, string> = {};
  if (!isObj(raw.agents)) bad.push("agents must be an object");
  else {
    for (const [h, id] of Object.entries(raw.agents)) {
      if (!/^[0-9a-f]{64}$/.test(h)) bad.push("agents keys must be lowercase sha256 hex (64 chars)");
      else if (typeof id !== "string" || id === "") bad.push("agents values must be non-empty agent ids");
      else Object.defineProperty(agents, h, { value: id, enumerable: true, writable: true, configurable: true });
    }
  }

  const assets: AssetRule[] = [];
  if (!Array.isArray(raw.assets)) bad.push("assets must be an array");
  else {
    raw.assets.forEach((a, i) => {
      if (!isObj(a)) { bad.push(`assets[${i}] must be an object`); return; }
      const rule: AssetRule = {
        network: str(`assets[${i}].network`, a.network),
        asset: str(`assets[${i}].asset`, a.asset),
        decimals: int(`assets[${i}].decimals`, a.decimals, 0),
        usd_per_unit: dec(`assets[${i}].usd_per_unit`, a.usd_per_unit),
      };
      if (a.evm_domain !== undefined) {
        const d = a.evm_domain;
        if (!isObj(d) || typeof d.name !== "string" || typeof d.version !== "string") bad.push(`assets[${i}].evm_domain invalid`);
        else rule.evm_domain = { name: d.name, version: d.version };
      }
      if (a.svm_token_program !== undefined) rule.svm_token_program = str(`assets[${i}].svm_token_program`, a.svm_token_program);
      assets.push(rule);
    });
  }

  const p = raw.policy;
  let policy = {} as Policy;
  if (!isObj(p)) bad.push("policy must be an object");
  else {
    if (p.assets !== undefined) bad.push("policy.assets must not be set; define `assets` at the top level");
    const networks = Array.isArray(p.networks) && p.networks.every((n) => typeof n === "string" && n !== "")
      ? (p.networks as string[]) : (bad.push("policy.networks must be an array of strings"), []);
    const payees: Policy["payees"] = Object.create(null);
    if (!isObj(p.payees)) bad.push("policy.payees must be an object");
    else {
      for (const [host, byChain] of Object.entries(p.payees)) {
        if (!isObj(byChain)) { bad.push("policy.payees entries must be objects"); continue; }
        const entry: Partial<Record<Chain, string[]>> = {};
        for (const [chain, list] of Object.entries(byChain)) {
          if ((chain !== "evm" && chain !== "svm") || !Array.isArray(list) || !list.every((x) => typeof x === "string")) {
            bad.push(`policy.payees[${host}] must map evm/svm to string arrays`); continue;
          }
          entry[chain] = list as string[];
        }
        Object.defineProperty(payees, host, { value: entry, enumerable: true, writable: true, configurable: true });
      }
    }
    const pagents: Policy["agents"] = Object.create(null);
    if (!isObj(p.agents)) bad.push("policy.agents must be an object");
    else {
      for (const [id, r] of Object.entries(p.agents)) {
        if (!isObj(r)) { bad.push(`policy.agents[${id}] must be an object`); continue; }
        const rule: Policy["agents"][string] = { budget_usd: dec(`policy.agents[${id}].budget_usd`, r.budget_usd) };
        if (r.cap_usd !== undefined) rule.cap_usd = dec(`policy.agents[${id}].cap_usd`, r.cap_usd);
        if (r.daily_budget_usd !== undefined) rule.daily_budget_usd = dec(`policy.agents[${id}].daily_budget_usd`, r.daily_budget_usd);
        if (r.weekly_budget_usd !== undefined) rule.weekly_budget_usd = dec(`policy.agents[${id}].weekly_budget_usd`, r.weekly_budget_usd);
        if (r.monthly_budget_usd !== undefined) rule.monthly_budget_usd = dec(`policy.agents[${id}].monthly_budget_usd`, r.monthly_budget_usd);
        if (r.seller_daily_budget_usd !== undefined) rule.seller_daily_budget_usd = dec(`policy.agents[${id}].seller_daily_budget_usd`, r.seller_daily_budget_usd);
        if (r.hosts !== undefined) {
          if (!Array.isArray(r.hosts) || !r.hosts.every((h) => typeof h === "string")) bad.push(`policy.agents[${id}].hosts must be strings`);
          else rule.hosts = r.hosts as string[];
        }
        Object.defineProperty(pagents, id, { value: rule, enumerable: true, writable: true, configurable: true });
      }
    }
    if (typeof p.known_hosts_only !== "boolean") bad.push("policy.known_hosts_only must be a boolean");
    policy = {
      networks,
      assets,
      cap_usd: dec("policy.cap_usd", p.cap_usd),
      budget_usd: dec("policy.budget_usd", p.budget_usd),
      window_s: int("policy.window_s", p.window_s, 1),
      max_validity_s: int("policy.max_validity_s", p.max_validity_s, 1),
      min_amount_usd: dec("policy.min_amount_usd", p.min_amount_usd),
      max_signatures_per_window: int("policy.max_signatures_per_window", p.max_signatures_per_window, 0),
      known_hosts_only: p.known_hosts_only === true,
      payees,
      block_after_undelivered: int("policy.block_after_undelivered", p.block_after_undelivered, 0),
      undelivered_window_s: int("policy.undelivered_window_s", p.undelivered_window_s, 0),
      agents: pagents,
    };
    if (p.host_budget_usd !== undefined) policy.host_budget_usd = dec("policy.host_budget_usd", p.host_budget_usd);
    if (p.new_seller_cap_usd !== undefined) policy.new_seller_cap_usd = dec("policy.new_seller_cap_usd", p.new_seller_cap_usd);
    if (p.daily_budget_usd !== undefined) policy.daily_budget_usd = dec("policy.daily_budget_usd", p.daily_budget_usd);
    if (p.host_daily_budget_usd !== undefined) policy.host_daily_budget_usd = dec("policy.host_daily_budget_usd", p.host_daily_budget_usd);
    if (p.weekly_budget_usd !== undefined) policy.weekly_budget_usd = dec("policy.weekly_budget_usd", p.weekly_budget_usd);
    if (p.monthly_budget_usd !== undefined) policy.monthly_budget_usd = dec("policy.monthly_budget_usd", p.monthly_budget_usd);
    if (p.sellers !== undefined) {
      if (!isObj(p.sellers)) bad.push("policy.sellers must be an object");
      else {
        const out: NonNullable<Policy["sellers"]> = {};
        for (const [hn, r] of Object.entries(p.sellers)) {
          if (!isObj(r)) { bad.push(`policy.sellers[${hn}] must be an object`); continue; }
          const rule: { budget_usd?: string; daily_budget_usd?: string; blocked?: boolean } = {};
          if (r.budget_usd !== undefined) rule.budget_usd = dec(`policy.sellers[${hn}].budget_usd`, r.budget_usd);
          if (r.daily_budget_usd !== undefined) rule.daily_budget_usd = dec(`policy.sellers[${hn}].daily_budget_usd`, r.daily_budget_usd);
          if (r.blocked !== undefined) { if (typeof r.blocked !== "boolean") bad.push(`policy.sellers[${hn}].blocked must be a boolean`); else if (r.blocked) rule.blocked = true; }
          Object.defineProperty(out, hn, { value: rule, enumerable: true, writable: true, configurable: true });
        }
        policy.sellers = out;
      }
    }
  }

  if (bad.length === 0) {
    try { checkPolicy(policy); } catch (e) { bad.push(e instanceof Error ? e.message : String(e)); }
    if (policy.networks.some((n) => n.startsWith("solana:")) && svmRpcUrl === undefined) bad.push("svmRpcUrl is required when a Solana network is enabled");
  }
  let cache_ttl_s = 0;
  if (raw.cache_ttl_s !== undefined) cache_ttl_s = int("cache_ttl_s", raw.cache_ttl_s, 0);
  if (cache_ttl_s > 86_400 * 30) bad.push("cache_ttl_s must be at most 30 days");
  if (raw.share_cache !== undefined && typeof raw.share_cache !== "boolean") bad.push("share_cache must be true or false");
  const share_cache = raw.share_cache === true;
  if (raw.paused !== undefined && typeof raw.paused !== "boolean") bad.push("paused must be true or false");
  const paused = raw.paused === true;
  let pausedUntil: number | undefined;
  if (raw.pausedUntil !== undefined) {
    if (typeof raw.pausedUntil === "number" && Number.isSafeInteger(raw.pausedUntil) && raw.pausedUntil > 0) pausedUntil = raw.pausedUntil;
    else bad.push("pausedUntil must be a time in milliseconds since 1970");
  }
  let catalogDir = path.dirname(storePath);
  if (raw.catalogDir !== undefined) catalogDir = expandHome(str("catalogDir", raw.catalogDir));
  let maxRatio: number | undefined;
  if (raw.max_price_vs_catalog !== undefined) {
    const v = raw.max_price_vs_catalog;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 1_000_000) bad.push("max_price_vs_catalog must be a number >= 1");
    else maxRatio = v;
  }
  let maxJump: number | undefined;
  if (raw.max_price_jump !== undefined) {
    const v = raw.max_price_jump;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 1000) bad.push("max_price_jump must be a number from 1 to 1000");
    else maxJump = v;
  }
  let autoPause: number | undefined;
  if (raw.auto_pause_after !== undefined) {
    const v = raw.auto_pause_after;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 2 || v > 1000) bad.push("auto_pause_after must be a whole number from 2 to 1000");
    else autoPause = v;
  }
  let adminTokenSha256: string | undefined;
  if (raw.adminTokenSha256 !== undefined) {
    const v = raw.adminTokenSha256;
    if (typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) adminTokenSha256 = v;
    else if (typeof v === "string" && v.startsWith("REPLACE_WITH")) adminTokenSha256 = undefined; // example placeholder: console disabled
    else bad.push("adminTokenSha256 must be lowercase sha256 hex (64 chars)");
  }
  let adminTokenSince: number | undefined;
  if (raw.adminTokenSince !== undefined) {
    const v = raw.adminTokenSince;
    if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) adminTokenSince = v;
    else bad.push("adminTokenSince must be a time in milliseconds since 1970");
  }
  let approve_above_usd: string | undefined;
  if (raw.approve_above_usd !== undefined) approve_above_usd = dec("approve_above_usd", raw.approve_above_usd);
  let approval_timeout_s = 120;
  if (raw.approval_timeout_s !== undefined) {
    approval_timeout_s = int("approval_timeout_s", raw.approval_timeout_s, 10);
    if (approval_timeout_s > 3600) bad.push("approval_timeout_s must be at most 3600");
  }
  const revokedAgents: string[] = [];
  if (raw.revokedAgents !== undefined) {
    if (!Array.isArray(raw.revokedAgents) || !raw.revokedAgents.every((x) => typeof x === "string" && x !== "")) bad.push("revokedAgents must be an array of agent ids");
    else revokedAgents.push(...(raw.revokedAgents as string[]));
  }
  if (bad.length) throw new Error(`invalid config: ${bad.join("; ")}`);
  const pausedAgents: string[] = [];
  if (raw.pausedAgents !== undefined) {
    if (!Array.isArray(raw.pausedAgents) || !raw.pausedAgents.every((x) => typeof x === "string" && x !== "")) bad.push("pausedAgents must be an array of agent ids");
    else pausedAgents.push(...(raw.pausedAgents as string[]));
  }
  if (bad.length) throw new Error(`invalid config: ${bad.join("; ")}`);
  const agentHours: Record<string, AgentHours> = {};
  if (raw.agentHours !== undefined) {
    const u = raw.agentHours as unknown;
    if (typeof u !== "object" || u === null || Array.isArray(u) || !Object.values(u).every(isAgentHours)) throw new Error('invalid config: agentHours must map agent ids to { "from": "HH:MM", "to": "HH:MM" }');
    for (const [k, x] of Object.entries(u as Record<string, AgentHours>)) agentHours[k] = cleanHours(x);
  }
  const agentEnds: Record<string, number> = {};
  if (raw.agentEnds !== undefined) {
    const u = raw.agentEnds as unknown;
    if (typeof u !== "object" || u === null || Array.isArray(u) || !Object.values(u).every((x) => typeof x === "number" && Number.isSafeInteger(x) && x > 0)) throw new Error("invalid config: agentEnds must map agent ids to times in milliseconds since 1970");
    Object.assign(agentEnds, u);
  }
  const pausedAgentsUntil: Record<string, number> = {};
  if (raw.pausedAgentsUntil !== undefined) {
    const u = raw.pausedAgentsUntil as unknown;
    if (typeof u !== "object" || u === null || Array.isArray(u) || !Object.values(u).every((x) => typeof x === "number" && Number.isSafeInteger(x) && x > 0)) throw new Error("invalid config: pausedAgentsUntil must map agent ids to times in milliseconds since 1970");
    else for (const [k, x] of Object.entries(u as Record<string, number>)) if (pausedAgents.includes(k)) pausedAgentsUntil[k] = x;
  }
  const cfg: FirewallConfig = { listen, keyDir, storePath, logPath, allowPrivateHosts, agents, assets, policy, cache_ttl_s, share_cache, paused, catalogDir, approval_timeout_s, revokedAgents, pausedAgents, pausedAgentsUntil, agentEnds, agentHours };
  if (adminTokenSha256 !== undefined) cfg.adminTokenSha256 = adminTokenSha256;
  if (raw.viewerTokenSha256 !== undefined) {
    if (typeof raw.viewerTokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.viewerTokenSha256)) throw new Error("invalid config: viewerTokenSha256 must be lowercase sha256 hex (64 chars)");
    if (raw.viewerTokenSha256 === adminTokenSha256) throw new Error("invalid config: viewerTokenSha256 must not be the admin token's");
    cfg.viewerTokenSha256 = raw.viewerTokenSha256;
    if (typeof raw.viewerTokenSince === "number" && Number.isSafeInteger(raw.viewerTokenSince) && raw.viewerTokenSince > 0) cfg.viewerTokenSince = raw.viewerTokenSince;
  }
  if (adminTokenSince !== undefined) cfg.adminTokenSince = adminTokenSince;
  if (paused && pausedUntil !== undefined) cfg.pausedUntil = pausedUntil;
  if (approve_above_usd !== undefined) cfg.approve_above_usd = approve_above_usd;
  if (maxRatio !== undefined) cfg.max_price_vs_catalog = maxRatio;
  if (maxJump !== undefined) cfg.max_price_jump = maxJump;
  if (autoPause !== undefined) cfg.auto_pause_after = autoPause;
  if (svmRpcUrl !== undefined) cfg.svmRpcUrl = svmRpcUrl;
  return cfg;
}

export function loadConfig(file: string): FirewallConfig {
  let text: string;
  try { text = fs.readFileSync(expandHome(file), "utf8"); } catch { throw new Error("config: cannot read file"); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("config: not valid JSON"); }
  return parseConfig(raw);
}

// ---------------------------------------------------------------- helpers

const MAX_REQ_BODY = 8 * 1024;
const MAX_RESP_BODY = 256 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

export interface FetchResult {
  status: number;
  paid: { usd6: string; network: string; payee: string; tx?: string } | null;
  refused: { code: RefusalCode; reason: string } | null;
  body: string;
  /** Present when the body came from the paid-response cache: no seller contact, no signature, nothing spent. `from` names the agent that paid, when it was another one. */
  cached?: { usd6: string; ageS: number; from?: string };
}

interface LogEntry {
  ts: number; agent: string; host: string; network: string; asset: string; amountAtoms?: string;
  usd6?: string; payee: string; allow: boolean; code?: string; reason?: string; delivered?: boolean; tx?: string; sellerError?: string;
  cached?: boolean; catalogPayeeChanged?: boolean; approved?: boolean;
  /** With `cached`: the agent whose purchase answered this request, when it was another agent. */
  cachedFrom?: string;
}

export interface CatalogHit {
  url: string; description: string; source: string;
  offers: { network: string; asset: string; usd: string | null; payTo: string }[];
  payable: boolean;
}
export interface CatalogSearchResult { fetchedAt: number; total: number; results: CatalogHit[] }

export interface SpendReport {
  windowS: number;
  budgetUsd6: string;
  spentUsd6: string;
  remainingUsd6: string;
  paid: { count: number; usd6: string };
  delivered: { count: number; usd6: string };
  undelivered: { count: number; usd6: string };
  refused: { count: number; byCode: Record<string, number> };
  cached: { count: number; savedUsd6: string };
  bySeller: { host: string; paidUsd6: string; delivered: number; undelivered: number; refused: number; cachedSavedUsd6: string }[];
  /** What this agent can pay right now, from the same counters the rules use. Always for the current budget window, whatever `windowS` is. */
  limits: SpendLimits;
}

export interface SpendLimits {
  /** The owner's stop switch is on: nothing can be paid. */
  paused: boolean;
  /** Most for one payment: the lower of the owner's limit and this agent's own. */
  capUsd6: string;
  /** Payments above this wait for the owner's click; null when the owner is not asked. */
  askAboveUsd6: string | null;
  /** Left in the current budget window: the lower of this agent's budget and the budget all agents share. */
  windowLeftUsd6: string;
  /** Left in the last-24-hours limits (this agent's and the shared one); null when neither is set. */
  dayLeftUsd6: string | null;
  /** The largest single payment the limits above allow at this moment; "0" while paused. Seller-specific rules can still refuse less. */
  canPayUsd6: string;
  /** While nothing can be paid because of a pause, the agent's end or its hours: the reason, in the words of the refusal. Otherwise null. */
  why: string | null;
  /** When the firewall knows from when paying is possible again (a pause with an end, hours that start later): that time in milliseconds since 1970. Otherwise null. */
  resumesMs: number | null;
  /** The time until which this agent may pay, when the owner gave it an end: milliseconds since 1970. Otherwise null. */
  endsMs: number | null;
  /** The hours of the day (and days of the week) this agent pays in, by the firewall's clock, when the owner gave it hours. Otherwise null. */
  hours: AgentHours | null;
}

export const MAX_REPORT_WINDOW_S = 30 * 86_400;
const CACHE_MAX_ENTRIES = 500;

import type { Raw } from "./netguard.ts";

function getOnce(url: string, headers: Record<string, string>, allowPrivate: boolean): Promise<Raw> {
  return guardedGet(url, headers, { allowPrivate, timeoutMs: FETCH_TIMEOUT_MS, maxBody: MAX_RESP_BODY });
}

const isRedirect = (s: number): boolean => s >= 300 && s < 400;
const refusedResult = (status: number, code: RefusalCode, reason: string, body = ""): FetchResult => ({
  status, paid: null, refused: { code, reason }, body,
});

function chainOf(network: string): Chain | null {
  if (network.startsWith("eip155:")) return "evm";
  if (network.startsWith("solana:")) return "svm";
  return null;
}

// ---------------------------------------------------------------- core

export interface Firewall {
  /** `maxUsd6`: the most the agent agreed to pay for this request (a listed price); a seller asking more is refused with ABOVE_MAX before anything is signed. */
  fetchFor(agent: string, url: string, opts?: FetchOptions): Promise<FetchResult>;
  readLog(limit: number): LogEntry[];
  reportFor(agent: string, windowS?: number): SpendReport;
  /** null when no catalog is loaded. */
  searchCatalog(q: string, opts: { maxUsd?: string; network?: string; limit: number }): CatalogSearchResult | null;
  /** M8: payments waiting for the owner (host only, never the URL path). */
  pendingApprovals(): PendingApproval[];
  /** M8: false if the id is unknown or already decided. */
  decideApproval(id: string, decision: "approve" | "deny"): boolean;
  /** Owner alerts (src/notify.ts). The target file sits next to the state file. */
  alerts: Notifier;
  /** Optional model key for the Reader (agents/reader.ts). Write-only from the console. */
  readerKey: ReaderKey;
  /** Counts over the decision log for the last `hours`, for the daily message. */
  summaryOf(hours: number, agoHours?: number): Summary;
  /** The last 7 days with the 7 days before them, for the Monday message. */
  weekSummary(): Summary;
  /** The last 30 days with the 30 before them, for the message on the first of the month. */
  monthSummary(): Summary;
  /** The owner's stop switch. Turning it on also refuses every payment that is waiting for approval. Returns how many were refused. */
  setPaused(on: boolean): number;
  /** Pauses or resumes one agent. Pausing refuses its payments that wait for the owner; returns how many. */
  setAgentPaused(agent: string, on: boolean): number;
  /** How many refusals in a row made the firewall pause this agent by itself; null when the owner paused it or it is not paused. */
  autoPausedAfter(agent: string): number | null;
  /** Set by whoever keeps the config file: called when the firewall pauses an agent by itself. */
  hooks: { agentPaused?: (agent: string) => void };
  /** What was signed in the last 24 hours, as the daily limits count it ("0.40"): all agents, or one. */
  spentDay(agent?: string): string;
  /** The last delivered price of each address of one seller ("0.01"), the most recent first. */
  pricesOf(host: string): { path: string; usd: string; ts: number }[];
  /** Each new price an address of one seller delivered for, the most recent first. */
  priceChangesOf(host: string): { path: string; usd: string; ts: number }[];
  /** Every address, of any seller, that delivered for more than the time before, since `since` (unix seconds); the most recent first. */
  priceRises(since: number): { host: string; path: string; wasUsd: string; usd: string; ts: number }[];
  /** Sends the daily message if it is due: once a local day, after DAILY_HOUR, only when alerts are on and there was activity. */
  dailyTick(now?: Date): Promise<boolean>;
  close(): void;
  addresses: { evm: string; svm: string };
}

export interface PendingApproval {
  id: string; agent: string; host: string; network: string; usd: string; payee: string;
  /** unix seconds */
  ts: number;
  /** unix seconds */
  expiresAt: number;
}

export interface FirewallOptions {
  /** Minimum time between catalog file checks (default 60 s). Tests only. */
  catalogCheckMs?: number;
  /** Overrides `approval_timeout_s` (milliseconds, may be below the 10 s config minimum). Tests only. */
  approvalTimeoutMs?: number;
  /** Path of the config file the process was started with; the admin API persists changes there. Absent = memory only. */
  configPath?: string;
  /**
   * Practice mode (`npm start -- --practice`): named scenarios the owner can fire from the console as one of the agents.
   * `urls` returns the URLs to fetch in order; the caller never supplies a URL. Absent = `POST /admin/practice` is 404.
   */
  practice?: PracticeScenarios;
  /** Where the first agent's token file and the MCP server are on this machine, so the console's Connect page can show commands that work as they are. */
  connect?: { agentTokenFile: string; mcpPath: string; adminTokenFile?: string };
  /** Ready-made agents the console can run as one of the owner's agents. Absent = `POST /admin/runs` is 404. */
  templates?: AgentTemplates;
  /** Where the Reader's model key lives. Default: `anthropic.key` next to the state file, else ANTHROPIC_API_KEY. */
  readerKey?: ReaderKey;
  /** Replaces the HTTP client and the clock of owner alerts. Tests only. */
  notifier?: NotifierOptions;
}

export interface RunStep { kind: string; title: string; host: string; usd: string; detail: string }
export interface AgentTemplates {
  list: readonly { id: string; name: string; about: string }[];
  /** Runs the template as `agent`. Every purchase goes through `fetchFor` like any agent's; `onStep` reports each outcome. */
  run(template: string, agent: string, task: string, onStep: (s: RunStep) => void): Promise<unknown>;
  /** Drops whatever the template remembers between runs of this task (a Watcher's last look). Optional. */
  forget?(template: string, agent: string, task: string): void;
}
export interface Run {
  id: string; agent: string; template: string; task: string; started: number; ended: number | null;
  done: boolean; error: string | null; steps: RunStep[]; result: unknown;
  /** The schedule that started it; absent when the owner pressed Run. */
  schedule?: string;
}
/** A ready-made agent run on a timer. Kept in `schedules.json` next to the state file. */
export interface Schedule {
  id: string; agent: string; template: string; task: string;
  /** Seconds between runs. */
  every_s: number;
  enabled: boolean; created: number;
  /** Unix seconds of the next run. */
  next: number;
  /** What happened the last time it was due: "ran", or why it was skipped. null before the first time. */
  last: string | null;
  lastAt: number | null;
}
export const MAX_SCHEDULES = 20;
export const MIN_EVERY_S = 300;
export const MAX_EVERY_S = 7 * 86400;

/** Pure: the schedules in a schedules.json text. Anything malformed is dropped. */
export function parseSchedules(text: string): Schedule[] {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(j)) return [];
  const out: Schedule[] = [];
  const str = (v: unknown, n: number): v is string => typeof v === "string" && v !== "" && v.length <= n;
  const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  for (const v of j) {
    if (typeof v !== "object" || v === null) continue;
    const s = v as Partial<Schedule>;
    if (!str(s.id, 40) || !str(s.agent, 80) || !str(s.template, 40) || !str(s.task, MAX_TASK_LEN)) continue;
    if (!int(s.every_s) || s.every_s < MIN_EVERY_S || s.every_s > MAX_EVERY_S || !int(s.created) || !int(s.next)) continue;
    out.push({ id: s.id, agent: s.agent, template: s.template, task: s.task, every_s: s.every_s, enabled: s.enabled === true, created: s.created, next: s.next,
      last: typeof s.last === "string" ? s.last.slice(0, 80) : null, lastAt: int(s.lastAt) ? s.lastAt : null });
    if (out.length === MAX_SCHEDULES) break;
  }
  return out;
}

/** Finished runs kept in memory and, one JSON line each, in `runs.jsonl` next to the state file. */
const MAX_RUNS = 200;
const RUNS_DEFAULT = 20;
const RUN_NOTE_CHARS = 1000;
const RUN_LINE_BYTES = 64 * 1024;

/** Pure: a finished run as it is written to disk: long note texts cut, and no notes at all if the line is still too long. */
export function runLine(run: Run): string {
  const cut = (result: unknown, notes: boolean): unknown => {
    if (typeof result !== "object" || result === null || Array.isArray(result)) return result ?? null;
    const r = { ...(result as Record<string, unknown>) };
    if (Array.isArray(r["notes"])) {
      r["notes"] = notes ? r["notes"].map((n) => (typeof n === "object" && n !== null && typeof (n as { text?: unknown }).text === "string"
        ? { ...n, text: (n as { text: string }).text.slice(0, RUN_NOTE_CHARS) } : n)) : [];
    }
    return r;
  };
  let line = JSON.stringify({ ...run, result: cut(run.result, true) });
  if (Buffer.byteLength(line) > RUN_LINE_BYTES) line = JSON.stringify({ ...run, result: cut(run.result, false) });
  if (Buffer.byteLength(line) > RUN_LINE_BYTES) line = JSON.stringify({ ...run, result: null });
  return line;
}

/** Pure: the finished runs in a runs.jsonl text, newest first, at most `max`. Lines that are not a run are skipped. */
export function parseRuns(text: string, max: number = MAX_RUNS): Run[] {
  const out: Run[] = [];
  const str = (v: unknown, n: number): v is string => typeof v === "string" && v.length <= n;
  for (const l of text.split("\n")) {
    if (l.trim() === "") continue;
    let j: unknown;
    try { j = JSON.parse(l); } catch { continue; }
    if (typeof j !== "object" || j === null) continue;
    const r = j as Partial<Run>;
    if (!str(r.id, 40) || !str(r.agent, 80) || !str(r.template, 40) || !str(r.task, 400) || typeof r.started !== "number" || !Array.isArray(r.steps)) continue;
    const steps: RunStep[] = [];
    for (const s of r.steps.slice(0, MAX_RUN_STEPS)) {
      if (typeof s !== "object" || s === null) continue;
      const t = (k: keyof RunStep) => String((s as RunStep)[k] ?? "").slice(0, 160);
      steps.push({ kind: t("kind"), title: t("title"), host: t("host"), usd: t("usd"), detail: t("detail") });
    }
    out.push({ id: r.id, agent: r.agent, template: r.template, task: r.task, started: r.started, ended: typeof r.ended === "number" ? r.ended : null,
      done: true, error: typeof r.error === "string" ? r.error.slice(0, 160) : null, steps, result: r.result ?? null, ...(str(r.schedule, 40) ? { schedule: r.schedule } : {}) });
  }
  return out.slice(-max).reverse();
}
const MAX_RUN_STEPS = 50;
const MAX_TASK_LEN = 200;

/** Pure: one line on how a finished run went, for the owner's alert channel. null for a Watcher: it tells of changes itself. */
export function runDigest(run: Run): string | null {
  if (run.error !== null) return "the run failed";
  const q = run.result as { kind?: unknown; error?: unknown; receipt?: unknown } | null;
  if (typeof q !== "object" || q === null) return "it finished with nothing to show";
  if (q.kind === "watcher") return null;
  const rc = (typeof q.receipt === "object" && q.receipt !== null ? q.receipt : {}) as Record<string, unknown>;
  const n = (k: string) => (typeof rc[k] === "number" && rc[k] > 0 ? rc[k] : 0);
  const paid = typeof rc["paidUsd"] === "string" && /^[0-9]{1,9}(\.[0-9]{1,6})?$/.test(rc["paidUsd"]) ? rc["paidUsd"] : "0.00";
  const parts = [`$${paid} paid`];
  if (n("bought") > 0) parts.push(`${n("bought")} bought`);
  if (n("cached") > 0) parts.push(`${n("cached")} from cache`);
  if (n("stopped") > 0) parts.push(`${n("stopped")} stopped by the firewall`);
  if (n("undelivered") > 0) parts.push(`${n("undelivered")} paid and not delivered`);
  if (typeof q.error === "string" && q.error !== "") parts.push(`ended early: ${q.error.slice(0, 80)}`);
  return parts.join(", ");
}

/** One look of a watch: what the watched field held and what the run made of it. */
export interface WatchPoint {
  id: string; ts: number;
  /** The watched field as text; null when the whole answer was compared or nothing was checked. */
  value: string | null;
  /** With a line: whether the number was past it. */
  met: boolean | null;
  /** "none": the run checked nothing (stopped, not delivered, no such field). */
  state: "first" | "changed" | "same" | "none";
  /** What the look cost, in dollars ("0.01"). */
  paid: string;
}
/** One watch: the same agent running the same Watcher task, by hand or on a schedule. */
export interface Watch {
  agent: string; template: string; task: string;
  field: string | null;
  /** Finished runs of this watch among the runs kept. */
  looks: number;
  /** The latest looks, oldest first. */
  points: WatchPoint[];
  /** The newest finished run; null when it is scheduled and has not run yet. */
  last: Run | null;
  schedule: { id: string; every_s: number; enabled: boolean; next: number } | null;
}
const WATCH_POINTS = 30;
const MAX_WATCHES = 50;

/** Pure: the watches in `runs` (newest first) and `schedules`, the most recently checked first. */
export function watchesOf(runs: readonly Run[], schedules: readonly Schedule[]): Watch[] {
  const by = new Map<string, Watch>();
  const key = (agent: string, template: string, task: string) => JSON.stringify([agent, template, task]);
  for (const r of runs) {
    const q = r.result as { kind?: unknown; field?: unknown; value?: unknown; met?: unknown; receipt?: unknown } | null;
    if (!r.done || typeof q !== "object" || q === null || q.kind !== "watcher") continue;
    const k = key(r.agent, r.template, r.task);
    let w = by.get(k);
    if (w === undefined) { w = { agent: r.agent, template: r.template, task: r.task, field: null, looks: 0, points: [], last: r, schedule: null }; by.set(k, w); }
    w.looks++;
    if (w.field === null && typeof q.field === "string") w.field = q.field;
    if (w.points.length >= WATCH_POINTS) continue;
    const rc = (typeof q.receipt === "object" && q.receipt !== null ? q.receipt : {}) as { checked?: unknown; changed?: unknown; first?: unknown; paidUsd?: unknown };
    const n = (v: unknown) => typeof v === "number" && v > 0;
    w.points.push({ id: r.id, ts: r.started, value: typeof q.value === "string" ? q.value : null, met: typeof q.met === "boolean" ? q.met : null,
      state: !n(rc.checked) ? "none" : n(rc.changed) ? "changed" : n(rc.first) ? "first" : "same",
      paid: typeof rc.paidUsd === "string" && /^[0-9]{1,9}(\.[0-9]{1,6})?$/.test(rc.paidUsd) ? rc.paidUsd : "0" });
  }
  for (const w of by.values()) w.points.reverse();
  for (const s of schedules) {
    const k = key(s.agent, s.template, s.task);
    let w = by.get(k);
    if (w === undefined) {
      if (!/^watcher/.test(s.template)) continue;
      w = { agent: s.agent, template: s.template, task: s.task, field: null, looks: 0, points: [], last: null, schedule: null };
      by.set(k, w);
    }
    if (w.schedule === null || (s.enabled && !w.schedule.enabled)) w.schedule = { id: s.id, every_s: s.every_s, enabled: s.enabled, next: s.next };
  }
  return [...by.values()].sort((a, b) => (b.last?.started ?? 0) - (a.last?.started ?? 0)).slice(0, MAX_WATCHES);
}

export interface PracticeScenarios {
  /** "simulated": a local practice facilitator accepts the signed payment and nothing goes to a chain. "testnet": real testnet settlement. */
  settlement: "simulated" | "testnet";
  names: readonly string[];
  urls(name: string): string[];
}

export const MAX_PENDING_APPROVALS = 20;

/** Decimal USD string from micro-dollars, at least two fraction digits ("0.40"). */
export interface FetchOptions {
  maxUsd6?: bigint;
  /** Do not answer from the cache: the agent needs what the seller says now. What is bought is still stored. */
  fresh?: boolean;
}
/** Refusals further apart than this do not belong to one streak. */
export const STREAK_QUIET_S = 600;

/** Pure: micro-dollars from a `max_usd` given as a decimal string ("0.02") or a number; null when it is neither, negative or absurd. */
export function maxUsd6Of(v: unknown): bigint | null {
  if (typeof v === "string") {
    if (!/^[0-9]{1,9}(\.[0-9]{1,6})?$/.test(v)) return null;
    try { return toAtoms(v, 6); } catch { return null; }
  }
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1e9) return null;
  return BigInt(Math.round(v * 1e6));
}

export function fmtUsd6(v: bigint): string {
  const s = v.toString().padStart(7, "0");
  let f = s.slice(-6).replace(/0+$/, "");
  if (f.length < 2) f = f.padEnd(2, "0");
  return `${s.slice(0, -6)}.${f}`;
}

const DESC_MAX = 200;

export async function createFirewall(cfg: FirewallConfig, opts: FirewallOptions = {}): Promise<Firewall> {
  checkPolicy(cfg.policy);
  const keys = await loadOrCreateKeys(cfg.keyDir);
  const store: FirewallStore = openStore(cfg.storePath);
  fs.mkdirSync(path.dirname(cfg.logPath), { recursive: true, mode: 0o700 });
  const policy = cfg.policy;
  // Recomputed each time: the admin API can change the windows while the process runs.
  const doPrune = () => { try { store.prune(Math.floor(Date.now() / 1000), minPruneKeepS(policy)); } catch { /* next tick */ } };
  doPrune();
  const timer = setInterval(doPrune, 3_600_000);
  timer.unref();
  const evmPayer = keys.evmAddress.toLowerCase();

  const alerts = createNotifier(path.join(path.dirname(cfg.storePath), "notify.json"), opts.notifier);
  const readerKey = opts.readerKey ?? createReaderKey(path.join(path.dirname(cfg.storePath), "anthropic.key"));
  const usdOfLog = (e: LogEntry): string | undefined => {
    try { return typeof e.usd6 === "string" ? fmtUsd6(BigInt(e.usd6)) : undefined; } catch { return undefined; }
  };
  // Refusals in a row, per agent. A streak ends with a payment, or when the last refusal is older than STREAK_QUIET_S.
  const hooks: { agentPaused?: (agent: string) => void } = {};
  const streaks = new Map<string, { n: number; at: number }>();
  const autoPaused = new Map<string, number>();
  const countStreak = (e: LogEntry) => {
    if (e.allow) { if (e.cached !== true) streaks.delete(e.agent); return; }
    // The owner's own decisions are not the agent misbehaving.
    if (e.code === "PAUSED" || e.code === "APPROVAL") return;
    const ts = Math.floor(Date.now() / 1000);
    const s = streaks.get(e.agent);
    const n = s !== undefined && ts - s.at <= STREAK_QUIET_S ? s.n + 1 : 1;
    streaks.set(e.agent, { n, at: ts });
    const limit = cfg.auto_pause_after;
    if (limit === undefined || n < limit || cfg.pausedAgents.includes(e.agent)) return;
    streaks.delete(e.agent);
    setAgentPaused(e.agent, true);
    autoPaused.set(e.agent, n);
    try { hooks.agentPaused?.(e.agent); } catch { /* paused in memory; the file is the owner's to fix */ }
    alerts.event({ type: "autopause", agent: e.agent, count: n });
  };
  const writeLog = (e: LogEntry) => {
    fs.appendFileSync(cfg.logPath, JSON.stringify(e) + "\n", { mode: 0o600 });
    try { countStreak(e); } catch { /* counting must never break a payment */ }
    // Owner alerts: a refusal the owner did not make themselves, or a payment that bought nothing.
    if (!e.allow) {
      if (e.code === "APPROVAL" && e.reason !== "no answer in time") return;
      if (e.code === "PAUSED") return;
      const usd = usdOfLog(e);
      alerts.event({ type: "refused", agent: e.agent, host: e.host, code: e.code ?? "REFUSED", reason: e.reason ?? "", ...(usd !== undefined ? { usd } : {}) });
    } else if (e.cached !== true && e.delivered === false && e.code === undefined) {
      alerts.event({ type: "undelivered", agent: e.agent, host: e.host, usd: usdOfLog(e) ?? "0.00" });
    }
    // A payment that takes the agent past the warning share of its budget: the owner hears before the agent is stopped.
    if (e.allow && e.cached !== true && e.code === undefined && (alerts.status() !== null || alerts.forAgent(e.agent) !== null)) {
      try {
        const r = reportFor(e.agent), spent = BigInt(r.spentUsd6), budget = BigInt(r.budgetUsd6);
        if (crossedWarn(spent, BigInt(e.usd6 ?? "0"), budget)) {
          alerts.event({ type: "budget", agent: e.agent, spentUsd: fmtUsd6(spent), budgetUsd: fmtUsd6(budget), pct: Number(spent * 100n / budget) });
        }
        const rule = Object.hasOwn(policy.agents, e.agent) ? policy.agents[e.agent] : undefined;
        if (rule?.daily_budget_usd !== undefined) {
          const lim = toAtoms(rule.daily_budget_usd, 6), day = store.spentUsd6(Math.floor(Date.now() / 1000) - DAY_S, { agent: e.agent });
          if (crossedWarn(day, BigInt(e.usd6 ?? "0"), lim)) {
            alerts.event({ type: "budget", agent: e.agent, spentUsd: fmtUsd6(day), budgetUsd: fmtUsd6(lim), pct: Number(day * 100n / lim), daily: true });
          }
        }
      } catch { /* a warning must never break a payment */ }
    }
  };

  // Service catalog (read only; the owner refreshes it with `node src/catalog.ts refresh`). Reloaded when the file changes.
  const catalogFile = path.join(cfg.catalogDir, "catalog.json");
  const checkMs = opts.catalogCheckMs ?? 60_000;
  let catalog: { entries: CatalogEntry[]; fetchedAt: number } | null = null;
  let catalogMtime = -1;
  let catalogCheckedAt = 0;
  const reloadCatalog = () => {
    const nowMs = Date.now();
    if (catalogCheckedAt !== 0 && nowMs - catalogCheckedAt < checkMs) return;
    catalogCheckedAt = nowMs;
    let m: number;
    try { m = fs.statSync(catalogFile).mtimeMs; } catch { catalog = null; catalogMtime = -1; return; }
    if (m === catalogMtime) return;
    catalogMtime = m;
    catalog = loadCatalog(cfg.catalogDir);
  };
  reloadCatalog();

  function searchCatalog(q: string, o: { maxUsd?: string; network?: string; limit: number }): CatalogSearchResult | null {
    reloadCatalog();
    if (catalog === null) return null;
    const so: { maxUsd?: string; network?: string; limit: number } = { limit: Number.MAX_SAFE_INTEGER };
    if (o.maxUsd !== undefined) so.maxUsd = o.maxUsd;
    if (o.network !== undefined) so.network = o.network;
    const all = catalogSearch(catalog.entries, q, so);
    const results: CatalogHit[] = all.slice(0, o.limit).map((e) => ({
      url: e.url,
      description: e.description.slice(0, DESC_MAX),
      source: e.source,
      offers: e.offers.slice(0, 3).map((x) => ({ network: x.network, asset: x.asset, usd: x.usd ?? null, payTo: x.payTo })),
      payable: e.offers.some((x) => x.scheme === "exact" && policy.networks.includes(x.network) && findAsset(policy.assets, x.network, x.asset) !== null),
    }));
    return { fetchedAt: catalog.fetchedAt, total: all.length, results };
  }

  // Paid-response cache: per process, per (agent, full URL); lost on restart. Map keeps insertion order = oldest first.
  const cache = new Map<string, { status: number; body: string; usd6: string; at: number; network: string; asset: string; payee: string; agent: string; url: string }>();
  const cacheKey = (agent: string, url: string) => `${agent}\0${url}`;
  /** URL -> cache key of the newest delivered purchase of it, by any agent. Read only when share_cache is on. */
  const sharedIndex = new Map<string, string>();
  /** Purchases in progress, so the same paid URL asked for twice at once is paid once. */
  const inflight = new Map<string, Promise<void>>();
  /** A cached answer for this agent and URL, logged, or null. */
  const fromCache = (agent: string, url: string, host: string): FetchResult | null => {
    if (cfg.cache_ttl_s <= 0) return null;
    const fresh = (k: string) => {
      const hit = cache.get(k);
      if (hit === undefined) return null;
      if (Date.now() - hit.at >= cfg.cache_ttl_s * 1000) { cache.delete(k); return null; }
      return hit;
    };
    let hit = fresh(cacheKey(agent, url));
    if (hit === null && cfg.share_cache && Object.hasOwn(policy.agents, agent)) {
      // Another agent's purchase, unless this agent is not allowed to buy from that host at all.
      const hosts = policy.agents[agent]!.hosts;
      const k = sharedIndex.get(url);
      if (k !== undefined && (hosts === undefined || hosts.includes(host))) hit = fresh(k);
    }
    if (hit === null) return null;
    const from = hit.agent !== agent ? { cachedFrom: hit.agent } : {};
    writeLog({ ts: Math.floor(Date.now() / 1000), agent, host, network: hit.network, asset: hit.asset, payee: hit.payee, usd6: hit.usd6, allow: true, cached: true, ...from });
    return { status: hit.status, paid: null, refused: null, body: hit.body, cached: { usd6: hit.usd6, ageS: Math.floor((Date.now() - hit.at) / 1000), ...(hit.agent !== agent ? { from: hit.agent } : {}) } };
  };

  // M8: payments waiting for the owner. The spend is already reserved in the store while they wait.
  interface Waiting extends PendingApproval { settle(v: "approve" | "deny" | "timeout" | "closing" | "paused"): void }
  const waiting = new Map<string, Waiting>();
  const approvalWaitMs = () => opts.approvalTimeoutMs ?? cfg.approval_timeout_s * 1000;
  const waitForOwner = (intent: PaymentIntent, usd6: bigint): Promise<"approve" | "deny" | "timeout" | "closing" | "paused" | "full"> => {
    if (waiting.size >= MAX_PENDING_APPROVALS) return Promise.resolve("full");
    const id = randomBytes(8).toString("hex");
    const ms = approvalWaitMs();
    return new Promise((resolve) => {
      const nowMs = Date.now();
      const timer = setTimeout(() => entry.settle("timeout"), ms);
      const entry: Waiting = {
        id, agent: intent.agent, host: intent.host, network: intent.network, usd: fmtUsd6(usd6), payee: intent.payee,
        ts: Math.floor(nowMs / 1000), expiresAt: Math.floor((nowMs + ms) / 1000),
        settle: (v) => {
          if (!waiting.delete(id)) return;
          clearTimeout(timer);
          resolve(v);
        },
      };
      waiting.set(id, entry);
      alerts.event({ type: "approval", agent: intent.agent, host: intent.host, usd: entry.usd, waitS: Math.round(ms / 1000) });
    });
  };
  function pendingApprovals(): PendingApproval[] {
    return [...waiting.values()].map(({ id, agent, host, network, usd, payee, ts, expiresAt }) => ({ id, agent, host, network, usd, payee, ts, expiresAt }));
  }
  const PAUSED_REASON = "payments are paused by the owner";
  const AGENT_PAUSED_REASON = "this agent is paused by the owner";
  /** Why nothing may be signed for this agent right now, or null. */
  // An agent the owner gave an end to: from that time on it is refused like a paused one, and told until when it was allowed.
  const endedWhy = (agent: string): string | null => {
    const t = Object.hasOwn(cfg.agentEnds, agent) ? cfg.agentEnds[agent]! : undefined;
    return t !== undefined && Date.now() >= t ? `this agent was allowed to pay until ${new Date(t).toISOString()}: ask the owner for more time` : null;
  };
  // An agent with hours: outside them it is refused, and told its hours and what the firewall's clock says.
  const hoursWhy = (agent: string): string | null => {
    const h = Object.hasOwn(cfg.agentHours, agent) ? cfg.agentHours[agent]! : undefined;
    if (h === undefined) return null;
    const now = new Date();
    return inHours(h, now) ? null : `this agent pays only between ${h.from} and ${h.to}${h.days === undefined ? "" : ` on ${daysWords(h.days)}`}; the firewall's clock says ${h.days === undefined ? "" : `${DAY_NAMES[now.getDay()]} `}${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  };
  const until = (ms: number | undefined): string => (ms === undefined ? "" : ` until ${new Date(ms).toISOString()}`);
  const pausedWhy = (agent: string): string | null => (cfg.paused ? PAUSED_REASON + until(cfg.pausedUntil)
    : cfg.pausedAgents.includes(agent) ? AGENT_PAUSED_REASON + until(Object.hasOwn(cfg.pausedAgentsUntil, agent) ? cfg.pausedAgentsUntil[agent] : undefined)
    : endedWhy(agent) ?? hoursWhy(agent));
  /** From when the agent can pay again, when the firewall knows: the end of a pause, or the next start of its hours. */
  const resumesAt = (agent: string): number | null => {
    if (cfg.paused) return cfg.pausedUntil ?? null;
    if (cfg.pausedAgents.includes(agent)) return Object.hasOwn(cfg.pausedAgentsUntil, agent) ? cfg.pausedAgentsUntil[agent]! : null;
    if (endedWhy(agent) !== null) return null;
    const h = Object.hasOwn(cfg.agentHours, agent) ? cfg.agentHours[agent]! : undefined;
    if (h === undefined || inHours(h, new Date())) return null;
    const next = new Date(); next.setHours(Number(h.from.slice(0, 2)), Number(h.from.slice(3, 5)), 0, 0);
    // The next start of its hours that is still ahead and falls on one of its days; a week covers every case.
    for (let k = 0; k < 8; k++) {
      if (next.getTime() > Date.now() && (h.days === undefined || h.days.includes(next.getDay()))) return next.getTime();
      next.setDate(next.getDate() + 1);
    }
    return null;
  };
  function setAgentPaused(agent: string, on: boolean): number {
    const i = cfg.pausedAgents.indexOf(agent);
    if (!on) { if (i >= 0) cfg.pausedAgents.splice(i, 1); autoPaused.delete(agent); return 0; }
    if (i < 0) cfg.pausedAgents.push(agent);
    const mine = [...waiting.values()].filter((w) => w.agent === agent);
    for (const w of mine) w.settle("paused");
    return mine.length;
  }
  function setPaused(on: boolean): number {
    cfg.paused = on;
    if (!on) return 0;
    const all = [...waiting.values()];
    for (const w of all) w.settle("paused");
    return all.length;
  }
  function decideApproval(id: string, decision: "approve" | "deny"): boolean {
    const w = waiting.get(id);
    if (w === undefined) return false;
    w.settle(decision);
    return true;
  }

  async function fetchFor(agent: string, url: string, opts: FetchOptions = {}): Promise<FetchResult> {
    const host = hostOf(url);
    if (host === null) return refusedResult(400, "HOST", "url is not a valid http(s) URL");

    const hit = opts.fresh === true ? null : fromCache(agent, url, host);
    if (hit !== null) return hit;

    let first: Raw;
    const allowPrivate = cfg.allowPrivateHosts.includes(host);
    try { first = await getOnce(url, { accept: "*/*" }, allowPrivate); } catch (e) {
      if (e instanceof BlockedAddressError) return refusedResult(502, "HOST", "private or internal address");
      return { status: 502, paid: null, refused: null, body: "" };
    }
    if (isRedirect(first.status)) return refusedResult(502, "HOST", "redirect");
    if (first.status !== 402) return { status: first.status, paid: null, refused: null, body: first.body };

    // ---- the same paid address is being bought right now: wait for that purchase instead of paying twice.
    // Per agent, or across agents when purchases are shared. If the purchase is not delivered, the next in line buys.
    const flightKey = cfg.share_cache ? `*\0${url}` : cacheKey(agent, url);
    if (cfg.cache_ttl_s > 0 && opts.fresh !== true) {
      for (let i = 0; i < 3; i++) {
        const running = inflight.get(flightKey);
        if (running === undefined) break;
        await running;
        const waited = fromCache(agent, url, host);
        if (waited !== null) return waited;
      }
    }
    let release: () => void = () => {};
    const mine = new Promise<void>((r) => { release = r; });
    const owner = cfg.cache_ttl_s > 0 && !inflight.has(flightKey);
    if (owner) inflight.set(flightKey, mine);
    try { return await payFor(agent, url, host, first, allowPrivate, opts.maxUsd6); }
    finally { if (owner) inflight.delete(flightKey); release(); }
  }

  /** The paid path: `first` is the seller's 402. Everything that can sign lives here. */
  async function payFor(agent: string, url: string, host: string, first: Raw, allowPrivate: boolean, maxUsd6?: bigint): Promise<FetchResult> {
    // ---- 402: parse and choose a requirement (nothing is signed before the gate approves)
    const httpClient = new x402HTTPClient(new x402Client());
    let pr: PaymentRequired;
    try {
      let parsedBody: unknown;
      try { parsedBody = JSON.parse(first.body); } catch { parsedBody = undefined; }
      pr = httpClient.getPaymentRequiredResponse((n) => first.headers.get(n), parsedBody);
    } catch {
      return refusedResult(first.status, "FORMAT", "unparseable 402 response", first.body);
    }
    if (pr.x402Version !== 2 || !Array.isArray(pr.accepts)) {
      return refusedResult(first.status, "NETWORK", "only x402 v2 is supported", first.body);
    }
    const exact = pr.accepts.filter((r) => isObj(r) && r.scheme === "exact" && typeof r.network === "string");
    const inNet = exact.filter((r) => policy.networks.includes(r.network));
    const log0 = exact[0] ?? pr.accepts[0];
    let catalogPayeeChanged = false;
    const logBase = (r: PaymentRequirements | undefined) => ({
      ts: Math.floor(Date.now() / 1000), agent, host,
      network: String(r?.network ?? ""), asset: String(r?.asset ?? ""),
      amountAtoms: String(r?.amount ?? ""), payee: String(r?.payTo ?? ""),
      ...(catalogPayeeChanged ? { catalogPayeeChanged: true } : {}),
    });
    if (inNet.length === 0) {
      const reason = exact.length === 0 ? "no exact-scheme requirement" : "no requirement on an allowed network";
      writeLog({ ...logBase(log0), allow: false, code: "NETWORK", reason });
      return refusedResult(first.status, "NETWORK", reason, first.body);
    }
    const chosen = inNet.find((r) => typeof r.asset === "string" && chainOf(r.network) !== null && findAsset(policy.assets, r.network, r.asset) !== null);
    if (chosen === undefined) {
      writeLog({ ...logBase(inNet[0]), allow: false, code: "ASSET", reason: "no requirement with an accepted asset" });
      return refusedResult(first.status, "ASSET", "no requirement with an accepted asset", first.body);
    }
    const chain = chainOf(chosen.network)!;
    if (!/^[0-9]+$/.test(String(chosen.amount)) || !Number.isSafeInteger(chosen.maxTimeoutSeconds) ||
        typeof chosen.payTo !== "string" || chosen.payTo === "") {
      writeLog({ ...logBase(chosen), allow: false, code: "FORMAT", reason: "malformed requirement" });
      return refusedResult(first.status, "FORMAT", "malformed payment requirement", first.body);
    }

    // ---- the owner's stop switch: nothing is read, checked or signed while it is on
    const why0 = pausedWhy(agent);
    if (why0 !== null) {
      let usd: { usd6: string } | Record<string, never> = {};
      try {
        const a = findAsset(policy.assets, chosen.network, chosen.asset);
        if (a !== null) usd = { usd6: usd6Of({ amount: BigInt(chosen.amount) } as PaymentIntent, a).toString() };
      } catch { /* logged without an amount */ }
      writeLog({ ...logBase(chosen), ...usd, allow: false, code: "PAUSED", reason: why0 });
      return refusedResult(first.status, "PAUSED", why0, first.body);
    }

    // ---- the agent's own ceiling for this request: a seller that asks more than the agent agreed to is refused
    // before anything is signed. An amount that cannot be priced is refused too: the agent asked for a ceiling.
    if (maxUsd6 !== undefined) {
      let asked: bigint | null = null;
      try {
        const a = findAsset(policy.assets, chosen.network, chosen.asset);
        if (a !== null) asked = usd6Of({ amount: BigInt(chosen.amount) } as PaymentIntent, a);
      } catch { asked = null; }
      if (asked === null || asked > maxUsd6) {
        const reason = asked === null ? "the price could not be compared with what the agent agreed to"
          : `asks $${fmtUsd6(asked)}, the agent agreed to at most $${fmtUsd6(maxUsd6)}`;
        writeLog({ ...logBase(chosen), ...(asked === null ? {} : { usd6: asked.toString() }), allow: false, code: "ABOVE_MAX", reason });
        return refusedResult(first.status, "ABOVE_MAX", reason, first.body);
      }
    }

    // ---- catalog price check (optional): a quote far above the public listing is refused before anything is signed
    if (cfg.max_price_vs_catalog !== undefined) {
      reloadCatalog();
      const entry = catalog === null ? null : catalogLookup(catalog.entries, url);
      if (entry !== null) {
        const pc = priceCheck(entry, { network: chosen.network, asset: chosen.asset, amountAtoms: chosen.amount, payTo: chosen.payTo }, cfg.max_price_vs_catalog);
        if (pc.known) {
          catalogPayeeChanged = pc.payeeChanged === true;
          if (pc.overpriced) {
            const r = pc.ratio;
            const reason = r === undefined ? "asks more than the catalog price (listed as free)"
              : `asks ${r >= 10 ? Math.round(r) : Math.round(r * 10) / 10}x the catalog price`;
            writeLog({ ...logBase(chosen), allow: false, code: "OVERPRICED", reason });
            return refusedResult(first.status, "OVERPRICED", reason, first.body);
          }
        }
      }
    }

    // ---- price memory (optional): the same address asking far more than it cost last time is refused before anything is signed.
    // The key is host and path without the query, so "?city=..." does not make an address new.
    let pathKey = "/";
    try { pathKey = new URL(url).pathname.slice(0, 300); } catch { /* hostOf already accepted the URL */ }
    if (cfg.max_price_jump !== undefined) {
      const a = findAsset(policy.assets, chosen.network, chosen.asset);
      let asked: bigint | null = null;
      let last: bigint | null = null;
      try {
        if (a !== null) asked = usd6Of({ amount: BigInt(chosen.amount) } as PaymentIntent, a);
        last = store.lastPrice(host, pathKey);
      } catch { asked = null; }
      if (asked !== null && last !== null && last > 0n && asked * 1000n > last * BigInt(Math.round(cfg.max_price_jump * 1000))) {
        const reason = `asks $${fmtUsd6(asked)}, last time this address cost $${fmtUsd6(last)}`;
        writeLog({ ...logBase(chosen), usd6: asked.toString(), allow: false, code: "PRICE_JUMP", reason });
        return refusedResult(first.status, "PRICE_JUMP", reason, first.body);
      }
    }

    // ---- gate: reader -> policy/state; the signer signs only what comes out of here
    const now = Math.floor(Date.now() / 1000);
    const payer = chain === "evm" ? evmPayer : keys.svmAddress;
    const ctx: ReaderContext = {
      payer, host, agent, now, assets: policy.assets,
      expected: { network: chosen.network, asset: chosen.asset, amount: BigInt(chosen.amount), payTo: chosen.payTo, maxTimeoutSeconds: chosen.maxTimeoutSeconds },
    };
    let intent: PaymentIntent | undefined;
    let decision: Decision | undefined;
    let refusal: { code: RefusalCode; reason: string } | undefined;
    let gateUsed = false;
    let approved = false;

    const policyStep = async <S>(r: ReadResult<S>): Promise<{ ok: true; signable: S } | { ok: false; code: RefusalCode; reason: string }> => {
      if (!r.ok) { refusal = { code: r.code, reason: r.reason }; return { ok: false, code: r.code, reason: r.reason }; }
      intent = r.intent;
      let d: Decision;
      try { d = store.decideAndRecord(r.intent, now, (view) => evaluate(r.intent, policy, view, now)); }
      catch { refusal = { code: "FORMAT", reason: "policy evaluation failed" }; return { ok: false, ...refusal }; }
      if (!d.allow) { refusal = { code: d.code, reason: d.reason }; return { ok: false, code: d.code, reason: d.reason }; }
      // M8: the spend is now reserved. Above the owner's threshold the signature waits for an answer.
      if (cfg.approve_above_usd !== undefined && d.usd6 > toAtoms(cfg.approve_above_usd, 6)) {
        const verdict = await waitForOwner(r.intent, d.usd6);
        if (verdict !== "approve") {
          try { store.releaseSpend(r.intent, now, d.usd6); } catch { /* stays counted: fail closed */ }
          const reason = verdict === "deny" ? "owner denied" : verdict === "timeout" ? "no answer in time"
            : verdict === "full" ? "too many pending" : verdict === "paused" ? (pausedWhy(agent) ?? PAUSED_REASON) : "firewall closing";
          refusal = { code: verdict === "paused" ? "PAUSED" : "APPROVAL", reason };
          return { ok: false, ...refusal };
        }
        approved = true;
      }
      // Paused between the first check and here (the price checks and the wait above take time): release and refuse.
      const why1 = pausedWhy(agent);
      if (why1 !== null) {
        try { store.releaseSpend(r.intent, now, d.usd6); } catch { /* stays counted: fail closed */ }
        refusal = { code: "PAUSED", reason: why1 };
        return { ok: false, ...refusal };
      }
      decision = d;
      return { ok: true, signable: r.signable };
    };
    const once = async <S>(f: () => Promise<ReadResult<S>> | ReadResult<S>) => {
      if (gateUsed) {
        refusal = { code: "REPLAY", reason: "gate already used for this request" };
        return { ok: false as const, ...refusal };
      }
      gateUsed = true;
      return await policyStep(await f());
    };

    const scoped = new x402Client();
    // The x402 library's own spend controls (default $1 cap, default assets) are replaced by our policy.
    scoped.setSpendControls(false);
    if (chain === "evm") {
      const gate: Gate<EvmSignable> = (raw) => once(() => readEvm(raw, ctx));
      scoped.register(chosen.network, new ExactEvmScheme(guardedEvmSigner(cfg.keyDir, gate)));
    } else {
      const gate: Gate<Uint8Array> = (raw) => once(() => readSvm(raw as Uint8Array, ctx));
      const signer = await guardedSvmSigner(cfg.keyDir, gate);
      scoped.register(chosen.network, new ExactSvmScheme(signer as never, cfg.svmRpcUrl !== undefined ? { rpcUrl: cfg.svmRpcUrl } : undefined));
    }

    const single: PaymentRequired = { ...pr, accepts: [chosen] };
    let header: Record<string, string> | undefined;
    let createErr: unknown;
    try {
      const payload = await new x402HTTPClient(scoped).createPaymentPayload(single);
      header = new x402HTTPClient(scoped).encodePaymentSignatureHeader(payload);
    } catch (e) { createErr = e; }

    const known = intent as PaymentIntent | undefined;
    const ref = refusal as { code: RefusalCode; reason: string } | undefined;
    const dec = decision as Decision | undefined;
    const asset = findAsset(policy.assets, chosen.network, chosen.asset);
    const logFor = (): Omit<LogEntry, "allow"> => {
      const b = logBase(chosen);
      let usd6: string | undefined;
      if (known && asset) { try { usd6 = usd6Of(known, asset).toString(); } catch { /* policy asset malformed */ } }
      return usd6 === undefined ? b : { ...b, usd6 };
    };

    if (header === undefined) {
      if (ref) {
        writeLog({ ...logFor(), allow: false, code: ref.code, reason: ref.reason });
        return refusedResult(first.status, ref.code, ref.reason, first.body);
      }
      const msg = createErr instanceof RefusedError ? createErr.reason : "payment creation failed";
      writeLog({ ...logFor(), allow: dec?.allow === true, code: "FORMAT", reason: msg, delivered: false });
      return refusedResult(502, "FORMAT", msg, first.body);
    }

    // ---- paid retry
    let second: Raw | undefined;
    try { second = await getOnce(url, { accept: "*/*", ...header }, allowPrivate); } catch { second = undefined; }
    let tx: string | undefined;
    let settled = false;
    let settleError: string | undefined;
    if (second) {
      try {
        const s = httpClient.getPaymentSettleResponse((n) => second!.headers.get(n));
        settled = s.success !== false;
        const why = (s as { errorReason?: unknown }).errorReason;
        if (!settled && typeof why === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(why)) settleError = why;
        if (typeof s.transaction === "string" && s.transaction !== "") tx = s.transaction;
      } catch {
        settled = false;
        // The library rejects a failed settle response; read its reason directly (base64 JSON header).
        settleError = settleReasonFromHeader(second.headers.get("payment-response"));
      }
    }
    const status = second?.status ?? 502;
    // When the seller rejects the payment it answers 402 again; keep its short machine reason
    // (for example "invalid_exact_evm_insufficient_balance") so the owner can see why.
    let sellerError: string | undefined = settleError;
    if (second && status === 402) {
      try {
        const pr = httpClient.getPaymentRequiredResponse((n) => second!.headers.get(n), undefined) as { error?: unknown };
        if (typeof pr.error === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(pr.error)) sellerError = pr.error;
      } catch { sellerError = undefined; }
    }
    // A settled payment answered with nothing is not a delivery: the seller took the money and sent no data.
    const empty = second !== undefined && status < 400 && !isRedirect(status) && settled && second.body.trim() === "";
    if (empty && sellerError === undefined) sellerError = "empty_response";
    const delivered = second !== undefined && status < 400 && !isRedirect(status) && settled && !empty;
    if (!delivered) {
      // The money has left by now. If the state file cannot take this note, the agent and the decision log are still told what
      // happened; only the count toward blocking this seller misses one.
      try { store.markUndelivered(host, Math.floor(Date.now() / 1000)); } catch { /* told below, in the log and the answer */ }
    }
    else if (dec && dec.allow) {
      // What the seller has earned: the ordinary cap from now on, and a remembered price for this address.
      try {
        const t = Math.floor(Date.now() / 1000);
        store.markDelivered(host, t);
        const was = store.lastPrice(host, pathKey);
        store.recordPrice(host, pathKey, dec.usd6, t);
        // The same address charged more than the last time it delivered: the owner is told, whatever the rules allowed.
        if (was !== null && dec.usd6 > was) alerts.event({ type: "price", agent, host, path: pathKey, wasUsd: fmtUsd6(was), usd: fmtUsd6(dec.usd6) });
      } catch { /* the payment is done; the next one is judged without this memory */ }
    }
    const usd6 = (dec && dec.allow ? dec.usd6 : 0n).toString();
    const paid: NonNullable<FetchResult["paid"]> = { usd6, network: chosen.network, payee: known?.payee ?? chosen.payTo };
    if (tx !== undefined) paid.tx = tx;
    writeLog({ ...logFor(), usd6, allow: true, ...(approved ? { approved: true } : {}), delivered, ...(tx !== undefined ? { tx } : {}), ...(sellerError ? { sellerError } : {}) });
    if (delivered && cfg.cache_ttl_s > 0 && dec?.allow === true) {
      const k = cacheKey(agent, url);
      cache.delete(k);
      cache.set(k, { status, body: second?.body ?? "", usd6, at: Date.now(), network: chosen.network, asset: chosen.asset, payee: paid.payee, agent, url });
      sharedIndex.set(url, k);
      while (cache.size > CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value as string;
        const gone = cache.get(oldest);
        if (gone !== undefined && sharedIndex.get(gone.url) === oldest) sharedIndex.delete(gone.url);
        cache.delete(oldest);
      }
      if (sharedIndex.size > CACHE_MAX_ENTRIES * 2) for (const [u, key] of sharedIndex) if (!cache.has(key)) sharedIndex.delete(u);
    }
    return { status, paid, refused: null, body: second?.body ?? "" };
  }

  function readLog(limit: number): LogEntry[] {
    let text: string;
    try { text = fs.readFileSync(cfg.logPath, "utf8"); } catch { return []; }
    const out: LogEntry[] = [];
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      if (lines[i] === "") continue;
      try { out.push(JSON.parse(lines[i]!) as LogEntry); } catch { /* skip torn line */ }
    }
    return out;
  }

  function summaryOf(hours: number, agoHours: number = 0): Summary {
    const to = Math.floor(Date.now() / 1000) - agoHours * 3600, from = to - hours * 3600;
    let requests = 0, paid = 0, stopped = 0, cached = 0, undelivered = 0, paidV = 0n, savedV = 0n;
    for (const e of readLog(MAX_PERIOD_ENTRIES)) {
      if (typeof e.ts !== "number" || e.ts <= from || e.ts > to) continue;
      requests++;
      let v = 0n;
      try { if (typeof e.usd6 === "string") v = BigInt(e.usd6); } catch { /* counted without an amount */ }
      if (!e.allow) stopped++;
      else if (e.cached === true) { cached++; savedV += v; }
      else { paid++; paidV += v; if (e.delivered === false) undelivered++; }
    }
    return { hours, requests, paid, paidUsd: fmtUsd6(paidV), stopped, cached, savedUsd: fmtUsd6(savedV), undelivered };
  }

  function weekSummary(): Summary {
    const b = summaryOf(168, 168);
    return { ...summaryOf(168), before: { requests: b.requests, paidUsd: b.paidUsd } };
  }

  function monthSummary(): Summary {
    const b = summaryOf(720, 720);
    return { ...summaryOf(720), before: { requests: b.requests, paidUsd: b.paidUsd } };
  }

  // The daily message. A process started after the hour does not send for that day: the owner has just opened the console.
  let lastDay = dueDay(new Date(), "") ?? "";
  async function dailyTick(now: Date = new Date()): Promise<boolean> {
    void alerts.flush().catch(() => {});
    const day = dueDay(now, lastDay);
    if (day === null) return false;
    lastDay = day;
    const on = alerts.status()?.summaries;
    if (on === undefined) return false;
    let sent = false;
    const s = summaryOf(24);
    if (on.includes("daily") && s.requests > 0) sent = (await alerts.summary(s)).ok;
    // Monday: the week as well, next to the week before it. Two empty weeks send nothing.
    if (on.includes("weekly") && now.getDay() === 1) {
      const w = weekSummary();
      if (w.requests > 0 || (w.before?.requests ?? 0) > 0) sent = (await alerts.summary(w)).ok || sent;
    }
    // The first of the month: the last 30 days, next to the 30 before them.
    if (on.includes("monthly") && now.getDate() === 1) {
      const m = monthSummary();
      if (m.requests > 0 || (m.before?.requests ?? 0) > 0) sent = (await alerts.summary(m)).ok || sent;
    }
    return sent;
  }
  const dailyTimer = setInterval(() => { void dailyTick().catch(() => {}); }, 60_000);
  dailyTimer.unref();

  function reportFor(agent: string, windowS: number = policy.window_s): SpendReport {
    const nowS = Math.floor(Date.now() / 1000);
    const w = Math.max(1, Math.min(MAX_REPORT_WINDOW_S, Math.floor(windowS)));
    const big = (v: unknown): bigint => { try { return typeof v === "string" ? BigInt(v) : 0n; } catch { return 0n; } };
    let text = "";
    try { text = fs.readFileSync(cfg.logPath, "utf8"); } catch { /* no log yet */ }
    const sellers = new Map<string, { paid: bigint; del: number; und: number; ref: number; saved: bigint }>();
    const sel = (h: string) => { let x = sellers.get(h); if (!x) { x = { paid: 0n, del: 0, und: 0, ref: 0, saved: 0n }; sellers.set(h, x); } return x; };
    let paidN = 0, delN = 0, undN = 0, refN = 0, cachedN = 0;
    let paid = 0n, delV = 0n, undV = 0n, saved = 0n;
    const byCode: Record<string, number> = Object.create(null);
    for (const line of text.split("\n")) {
      if (line === "") continue;
      let e: LogEntry;
      try { e = JSON.parse(line) as LogEntry; } catch { continue; }
      if (e.agent !== agent || typeof e.ts !== "number" || e.ts <= nowS - w) continue;
      const s = sel(String(e.host));
      if (!e.allow) { refN++; byCode[String(e.code ?? "UNKNOWN")] = (byCode[String(e.code ?? "UNKNOWN")] ?? 0) + 1; s.ref++; continue; }
      const v = big(e.usd6);
      if (e.cached === true) { cachedN++; saved += v; s.saved += v; continue; }
      paidN++; paid += v; s.paid += v;
      if (e.delivered === true) { delN++; delV += v; s.del++; } else { undN++; undV += v; s.und++; }
    }
    let agentBudget = 0n;
    const rule = Object.hasOwn(policy.agents, agent) ? policy.agents[agent] : undefined;
    if (rule) agentBudget = toAtoms(rule.budget_usd, 6);
    const budget = rule ? (() => { const g = toAtoms(policy.budget_usd, 6); return g < agentBudget ? g : agentBudget; })() : 0n;
    const bySeller = [...sellers].map(([host, x]) => ({ host, paidUsd6: x.paid.toString(), delivered: x.del, undelivered: x.und, refused: x.ref, cachedSavedUsd6: x.saved.toString() }))
      .sort((a, b) => { const d = BigInt(b.paidUsd6) - BigInt(a.paidUsd6); return d > 0n ? 1 : d < 0n ? -1 : 0; })
      .slice(0, 20);
    return {
      windowS: w, budgetUsd6: budget.toString(), spentUsd6: paid.toString(), remainingUsd6: (budget > paid ? budget - paid : 0n).toString(),
      paid: { count: paidN, usd6: paid.toString() }, delivered: { count: delN, usd6: delV.toString() }, undelivered: { count: undN, usd6: undV.toString() },
      refused: { count: refN, byCode: { ...byCode } }, cached: { count: cachedN, savedUsd6: saved.toString() }, bySeller,
      limits: limitsFor(agent),
    };
  }

  function limitsFor(agent: string): SpendLimits {
    const rule = Object.hasOwn(policy.agents, agent) ? policy.agents[agent] : undefined;
    const nowS = Math.floor(Date.now() / 1000);
    const min = (a: bigint, b: bigint) => (a < b ? a : b);
    const left = (limit: string, spent: bigint) => { const l = toAtoms(limit, 6); return l > spent ? l - spent : 0n; };
    const ask = cfg.approve_above_usd === undefined ? null : toAtoms(cfg.approve_above_usd, 6).toString();
    const stopped = pausedWhy(agent) !== null;
    if (rule === undefined) return { paused: stopped, capUsd6: "0", askAboveUsd6: ask, windowLeftUsd6: "0", dayLeftUsd6: null, canPayUsd6: "0", why: pausedWhy(agent), resumesMs: resumesAt(agent), endsMs: Object.hasOwn(cfg.agentEnds, agent) ? cfg.agentEnds[agent]! : null, hours: Object.hasOwn(cfg.agentHours, agent) ? cleanHours(cfg.agentHours[agent]!) : null };
    let cap = toAtoms(policy.cap_usd, 6);
    if (rule.cap_usd !== undefined) cap = min(cap, toAtoms(rule.cap_usd, 6));
    const since = nowS - policy.window_s, day = nowS - DAY_S;
    const windowLeft = min(left(policy.budget_usd, store.spentUsd6(since)), left(rule.budget_usd, store.spentUsd6(since, { agent })));
    let dayLeft: bigint | null = null;
    if (policy.daily_budget_usd !== undefined) dayLeft = left(policy.daily_budget_usd, store.spentUsd6(day));
    if (rule.daily_budget_usd !== undefined) { const d = left(rule.daily_budget_usd, store.spentUsd6(day, { agent })); dayLeft = dayLeft === null ? d : min(dayLeft, d); }
    let can = min(cap, windowLeft);
    if (dayLeft !== null) can = min(can, dayLeft);
    if (policy.weekly_budget_usd !== undefined) can = min(can, left(policy.weekly_budget_usd, store.spentUsd6(nowS - WEEK_S)));
    if (policy.monthly_budget_usd !== undefined) can = min(can, left(policy.monthly_budget_usd, store.spentUsd6(nowS - MONTH_S)));
    if (rule.weekly_budget_usd !== undefined) can = min(can, left(rule.weekly_budget_usd, store.spentUsd6(nowS - WEEK_S, { agent })));
    if (rule.monthly_budget_usd !== undefined) can = min(can, left(rule.monthly_budget_usd, store.spentUsd6(nowS - MONTH_S, { agent })));
    if (stopped) can = 0n;
    return { paused: stopped, capUsd6: cap.toString(), askAboveUsd6: ask, windowLeftUsd6: windowLeft.toString(), dayLeftUsd6: dayLeft === null ? null : dayLeft.toString(), canPayUsd6: can.toString(), why: pausedWhy(agent), resumesMs: resumesAt(agent), endsMs: Object.hasOwn(cfg.agentEnds, agent) ? cfg.agentEnds[agent]! : null, hours: Object.hasOwn(cfg.agentHours, agent) ? cleanHours(cfg.agentHours[agent]!) : null };
  }

  const pricesOf = (host: string) => store.pricesOf(host, 50).map((r) => ({ path: r.path, usd: fmtUsd6(r.usd6), ts: r.ts }));
  const priceChangesOf = (host: string) => store.priceChanges(host, 200).map((r) => ({ path: r.path, usd: fmtUsd6(r.usd6), ts: r.ts }));
  const priceRises = (since: number) => {
    const out: { host: string; path: string; wasUsd: string; usd: string; ts: number }[] = [];
    let key = "", prev = 0n;
    for (const r of store.allPriceChanges(20_000)) {
      const k = `${r.host}\0${r.path}`;
      if (k === key && r.usd6 > prev && r.ts > since) out.push({ host: r.host, path: r.path, wasUsd: fmtUsd6(prev), usd: fmtUsd6(r.usd6), ts: r.ts });
      key = k; prev = r.usd6;
    }
    return out.sort((a, b) => b.ts - a.ts).slice(0, 200);
  };
  const spentDay = (agent?: string): string =>
    fmtUsd6(store.spentUsd6(Math.floor(Date.now() / 1000) - DAY_S, agent === undefined ? undefined : { agent }));

  return {
    fetchFor, readLog, reportFor, searchCatalog, pendingApprovals, decideApproval, alerts, readerKey, summaryOf, weekSummary, monthSummary, dailyTick, spentDay, pricesOf, priceChangesOf, priceRises, setPaused, setAgentPaused, hooks, autoPausedAfter: (agent: string) => autoPaused.get(agent) ?? null,
    close: () => { clearInterval(timer); clearInterval(dailyTimer); for (const w of [...waiting.values()]) w.settle("closing"); store.close(); },
    addresses: { evm: keys.evmAddress, svm: keys.svmAddress },
  };
}

// ---------------------------------------------------------------- HTTP server

export interface RunningFirewall {
  host: string;
  port: number;
  firewall: Firewall;
  /** Starts the schedules that are due at `nowS` (default: now). The server calls this every 30 s; tests call it directly. */
  tickSchedules(nowS?: number): number;
  close(): Promise<void>;
}

function authenticate(agents: Map<string, Buffer>, header: string | undefined): string | null {
  if (header === undefined) return null;
  const m = /^Bearer (.+)$/i.exec(header);
  if (!m) return null;
  const digest = createHash("sha256").update(m[1]!).digest();
  let found: string | null = null;
  // No early exit: every entry is compared in constant time.
  for (const [id, hash] of agents) if (timingSafeEqual(hash, digest)) found = id;
  return found;
}

async function readBody(req: http.IncomingMessage, max: number): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > max) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    const b = c as Buffer;
    total += b.length;
    if (total > max) return null;
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------- M8: admin API

const MAX_ADMIN_BODY = 16 * 1024;
/** Most log entries one `GET /admin/activity?since=` answer carries (newest first). */
export const MAX_PERIOD_ENTRIES = 20_000;
const DEC6 = /^[0-9]+(\.[0-9]{1,6})?$/;
const AGENT_ID = /^[a-z0-9-]{1,40}$/;
const AGENT_HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{1,5})?$/;
const MAX_AGENT_HOSTS = 50;
// The same two fields come when an agent is created and when it is changed: one reading, one wording.
const HOSTS_ERR = `hosts: null, or 1 to ${MAX_AGENT_HOSTS} names like data.example or 127.0.0.1:4021`;
const HOURS_ERR = 'hours: null, or { "from": "HH:MM", "to": "HH:MM" } with two different times of the day, and optionally "days": numbers 0 (Sunday) to 6 (Saturday), each once';
const isAgentHosts = (x: unknown): x is string[] | null => x === null || (Array.isArray(x) && x.length > 0 && x.length <= MAX_AGENT_HOSTS && x.every((h) => typeof h === "string" && AGENT_HOST.test(h)));
const MAX_SELLER_RULES = 200;
const CHANGES_KEEP = 500;
interface Change { ts: number; what: "agent" | "pause" | "alerts" | "seller" | "rule" | "token"; agent?: string; host?: string; key: string; was: unknown; now: unknown }
const OPTIONAL_LIMITS = ["daily_budget_usd", "weekly_budget_usd", "monthly_budget_usd", "host_budget_usd", "host_daily_budget_usd"] as const;
const RULE_KEYS = ["cap_usd", "budget_usd", "window_s", "approve_above_usd", "block_after_undelivered", "known_hosts_only", "max_price_vs_catalog", "cache_ttl_s", "new_seller_cap_usd", "max_price_jump", "auto_pause_after", "share_cache", "daily_budget_usd", "weekly_budget_usd", "monthly_budget_usd", "host_budget_usd", "host_daily_budget_usd", "approval_timeout_s"] as const;

/** Spreadsheet formula injection: a cell that starts with = + - @ (or a control char Excel also treats so) gets a leading quote. */
export function csvCell(v: unknown): string {
  let t = v === undefined || v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

function makeAdmin(cfg: FirewallConfig, firewall: Firewall, configPath: string | undefined, entries: Map<string, Buffer>, practice?: PracticeScenarios, templates?: AgentTemplates, connect?: FirewallOptions["connect"]) {
  // What the owner changed, and when: rules, pauses, agents' limits. The last CHANGES_KEEP lines, in a 0600 file next to the state.
  const changesFile = path.join(path.dirname(cfg.storePath), "changes.jsonl");
  let changeLog: Change[] = [];
  try {
    const lines = fs.readFileSync(changesFile, "utf8").split("\n").filter(Boolean);
    for (const l of lines.slice(-CHANGES_KEEP)) { try { const c = JSON.parse(l) as Change; if (typeof c.ts === "number" && typeof c.key === "string") changeLog.push(c); } catch { /* skip a broken line */ } }
    if (lines.length > CHANGES_KEEP) fs.writeFileSync(changesFile, changeLog.map((c) => JSON.stringify(c)).join("\n") + "\n", { mode: 0o600 });
  } catch { /* no file yet */ }
  // The alert settings as the list of changes tells them: where messages go (never the address itself), when, and which.
  const hh = (n: number) => `${String(n).padStart(2, "0")}:00`;
  const alertSnap = (): Record<string, unknown> => {
    const s = firewall.alerts.status();
    return { channel: s === null ? null : `${s.kind}, ${s.where}`, quiet: s === null || s.quiet === null ? null : `${hh(s.quiet.from)} to ${hh(s.quiet.to)}`, summaries: s === null ? null : s.summaries, muted: s === null ? null : s.muted };
  };
  const noteAlerts = (key: string, was: Record<string, unknown>, tell = true) => noteChanges([{ what: "alerts", key, was: was[key] ?? null, now: alertSnap()[key] ?? null }], tell);
  const noteChanges = (list: Omit<Change, "ts">[], tell = true) => {
    const ts = Math.floor(Date.now() / 1000);
    const told: string[] = [];
    for (const c of list) {
      if (JSON.stringify(c.was) === JSON.stringify(c.now)) continue;
      const line: Change = { ts, ...c };
      told.push(changeWords(c));
      changeLog.push(line);
      try { fs.appendFileSync(changesFile, JSON.stringify(line) + "\n", { mode: 0o600 }); } catch { /* the list is a convenience: the config file is the record */ }
    }
    if (changeLog.length > CHANGES_KEEP) changeLog = changeLog.slice(-CHANGES_KEEP);
    // One message for one save, on the main channel: a change the owner did not make means someone else holds the admin token.
    if (tell && told.length > 0) firewall.alerts.event({ type: "rules", agent: "", detail: told.join("; ") });
  };
  // Run history survives a restart. A run still working when the process stops is not kept.
  const runsFile = path.join(path.dirname(cfg.storePath), "runs.jsonl");
  let runs: Run[] = [];
  if (templates !== undefined) {
    try {
      const text = fs.readFileSync(runsFile, "utf8");
      runs = parseRuns(text);
      // Keep the file from growing without bound: once it holds twice what is shown, rewrite it with what is shown.
      if (text.split("\n").length > MAX_RUNS * 2) fs.writeFileSync(runsFile, [...runs].reverse().map(runLine).join("\n") + "\n", { mode: 0o600 });
    } catch { /* no history yet */ }
  }
  const schedulesFile = path.join(path.dirname(cfg.storePath), "schedules.json");
  let schedules: Schedule[] = [];
  if (templates !== undefined) { try { schedules = parseSchedules(fs.readFileSync(schedulesFile, "utf8")); } catch { /* none yet */ } }
  const saveSchedules = (): boolean => {
    const tmp = `${schedulesFile}.${process.pid}.tmp`;
    try {
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, JSON.stringify(schedules, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, schedulesFile);
      return true;
    } catch { fs.rmSync(tmp, { force: true }); return false; }
  };
  const cleanTask = (v: unknown): string | null => {
    const t = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim() : "";
    return t === "" || t.length > MAX_TASK_LEN ? null : t;
  };
  /** Why this agent cannot run this template now, or null. */
  const cannotRun = (agent: unknown, template: unknown): { status: number; error: string } | null => {
    if (templates === undefined) return { status: 404, error: "not found" };
    if (typeof agent !== "string" || !agentIds().includes(agent)) return { status: 400, error: "agent: unknown" };
    if (cfg.revokedAgents.includes(agent)) return { status: 400, error: "agent: revoked" };
    if (typeof template !== "string" || !templates.list.some((t) => t.id === template)) return { status: 400, error: "template: unknown" };
    if (runs.some((r) => !r.done && r.agent === agent)) return { status: 409, error: "this agent is already running a task" };
    return null;
  };
  const beginRun = (agent: string, template: string, task: string, schedule?: string): Run => {
    const run: Run = { id: randomBytes(6).toString("hex"), agent, template, task, started: Math.floor(Date.now() / 1000), ended: null, done: false, error: null, steps: [], result: null, ...(schedule === undefined ? {} : { schedule }) };
    runs.unshift(run);
    while (runs.length > MAX_RUNS) { const i = runs.findLastIndex((r) => r.done); if (i < 0) break; runs.splice(i, 1); }
    const text = (s: unknown, max: number) => String(s ?? "").slice(0, max);
    const onStep = (s: RunStep) => {
      if (run.steps.length < MAX_RUN_STEPS) run.steps.push({ kind: text(s.kind, 20), title: text(s.title, 80), host: text(s.host, 80), usd: text(s.usd, 20), detail: text(s.detail, 160) });
    };
    void templates!.run(template, agent, task, onStep).then(
      (result) => { run.result = result ?? null; keepRun(run); },
      () => { run.error = "the run failed"; keepRun(run); },
    );
    return run;
  };
  /** Starts every schedule that is due. A schedule that cannot run now is skipped until its next time, with the reason kept. Returns how many started. */
  // A pause the owner gave an end to: when the time has come the firewall resumes by itself, and says so where changes are kept.
  const resumeIfDue = (nowMs: number): void => {
    if (!cfg.paused || cfg.pausedUntil === undefined || nowMs < cfg.pausedUntil) return;
    try { persist((raw) => { delete raw.paused; delete raw.pausedUntil; }); } catch { return; /* still paused; the next tick tries again */ }
    delete cfg.pausedUntil;
    firewall.setPaused(false);
    noteChanges([{ what: "pause", key: "paused", was: true, now: false }]);
  };
  // The same for one agent. An end kept for an agent that is no longer paused is dropped without a word.
  const resumeAgentsIfDue = (nowMs: number): void => {
    for (const [id, until] of Object.entries(cfg.pausedAgentsUntil)) {
      const paused = cfg.pausedAgents.includes(id);
      if (paused && nowMs < until) continue;
      try {
        persist((raw) => {
          if (paused) { const list = (Array.isArray(raw.pausedAgents) ? raw.pausedAgents : []).filter((x: unknown) => x !== id); if (list.length > 0) raw.pausedAgents = list; else delete raw.pausedAgents; }
          if (typeof raw.pausedAgentsUntil === "object" && raw.pausedAgentsUntil !== null) { delete raw.pausedAgentsUntil[id]; if (Object.keys(raw.pausedAgentsUntil).length === 0) delete raw.pausedAgentsUntil; }
        });
      } catch { continue; /* still paused; the next tick tries again */ }
      delete cfg.pausedAgentsUntil[id];
      if (!paused) continue;
      firewall.setAgentPaused(id, false);
      noteChanges([{ what: "agent", agent: id, key: "paused", was: true, now: false }]);
    }
  };
  // An agent's end that has come is written into the list of changes and told to the owner, once.
  // The list is the memory: an end that passed while the firewall was not running is told when it starts.
  const tellEndedAgents = (nowMs: number): void => {
    for (const [id, ends] of Object.entries(cfg.agentEnds)) {
      if (!agentIds().includes(id)) continue;
      if (nowMs < ends) {
        // Less than a day left: told once, a day being when the owner can still do something about it.
        // Not for an end the owner set less than a day ahead: they have just been looking at it.
        if (ends - nowMs > END_SOON_MS || changeLog.some((c) => c.what === "agent" && c.agent === id && c.key === "ends_soon" && c.now === ends)) continue;
        const set = changeLog.findLast((c) => c.what === "agent" && c.agent === id && c.key === "ends_ms" && c.now === ends);
        if (set !== undefined && ends - set.ts * 1000 <= END_SOON_MS) continue;
        noteChanges([{ what: "agent", agent: id, key: "ends_soon", was: null, now: ends }], false);
        firewall.alerts.event({ type: "autopause", agent: id, count: 0, endsSoonMs: ends });
        continue;
      }
      if (changeLog.some((c) => c.what === "agent" && c.agent === id && c.key === "ended" && c.now === ends)) continue;
      noteChanges([{ what: "agent", agent: id, key: "ended", was: null, now: ends }], false);
      firewall.alerts.event({ type: "autopause", agent: id, count: 0, endedMs: ends });
    }
  };
  const tick = (nowS: number = Math.floor(Date.now() / 1000)): number => {
    resumeIfDue(nowS * 1000);
    resumeAgentsIfDue(nowS * 1000);
    tellEndedAgents(nowS * 1000);
    if (templates === undefined) return 0;
    let started = 0, changed = false;
    for (const s of schedules) {
      if (!s.enabled || s.next > nowS) continue;
      const no = cfg.paused ? { status: 409, error: "payments are paused" } : cfg.pausedAgents.includes(s.agent) ? { status: 409, error: "this agent is paused" } : cannotRun(s.agent, s.template);
      if (no === null) { beginRun(s.agent, s.template, s.task, s.id); s.last = "ran"; started++; }
      else s.last = `skipped: ${no.error}`;
      s.lastAt = nowS;
      s.next = nowS + s.every_s;
      changed = true;
    }
    if (changed) saveSchedules();
    return started;
  };
  const keepRun = (run: Run) => {
    run.ended = Math.floor(Date.now() / 1000);
    run.done = true;
    // A run nobody watched: the owner gets one line on how it went. A run started by hand is on the screen already.
    if (run.schedule !== undefined) {
      const detail = runDigest(run);
      if (detail !== null) firewall.alerts.event({ type: "run", agent: run.agent, task: run.task, detail });
    }
    try { fs.appendFileSync(runsFile, runLine(run) + "\n", { mode: 0o600 }); } catch { /* history is a convenience: the decision log is the record */ }
  };
  const policy = cfg.policy;
  let adminHash = cfg.adminTokenSha256 === undefined ? null : Buffer.from(cfg.adminTokenSha256, "hex");
  // The view-only token: whoever holds it may ask anything the console asks and change nothing.
  let viewerHash = cfg.viewerTokenSha256 === undefined ? null : Buffer.from(cfg.viewerTokenSha256, "hex");
  const isViewer = (header: string | undefined): boolean => {
    const m = header === undefined ? null : /^Bearer (.+)$/i.exec(header);
    return m !== null && viewerHash !== null && timingSafeEqual(viewerHash, createHash("sha256").update(m[1]!).digest());
  };
  const reply = (res: http.ServerResponse, status: number, obj: unknown) => {
    const b = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(b), "cache-control": "no-store" });
    res.end(b);
  };

  /** Rewrites the config file (read fresh, so other keys stay as they are); tmp + rename, mode 0600. Throws if it cannot. */
  // The firewall paused an agent by itself: keep it in the file, so a restart does not let it go on.
  firewall.hooks.agentPaused = (id) => persist((raw) => {
    const list: string[] = (Array.isArray(raw.pausedAgents) ? raw.pausedAgents : []).filter((x: unknown) => x !== id);
    list.push(id);
    raw.pausedAgents = list;
  });
  const persist = (mutate: (raw: Record<string, any>) => void): void => {
    if (configPath === undefined) return;
    const file = expandHome(configPath);
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, any>;
    mutate(raw);
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw e;
    }
  };

  const rulesJson = () => ({
    cap_usd: policy.cap_usd, budget_usd: policy.budget_usd, window_s: policy.window_s,
    approve_above_usd: cfg.approve_above_usd ?? null,
    block_after_undelivered: policy.block_after_undelivered, known_hosts_only: policy.known_hosts_only,
    max_price_vs_catalog: cfg.max_price_vs_catalog ?? null, cache_ttl_s: cfg.cache_ttl_s,
    new_seller_cap_usd: policy.new_seller_cap_usd ?? null, max_price_jump: cfg.max_price_jump ?? null, auto_pause_after: cfg.auto_pause_after ?? null,
    share_cache: cfg.share_cache,
    daily_budget_usd: policy.daily_budget_usd ?? null,
    weekly_budget_usd: policy.weekly_budget_usd ?? null,
    monthly_budget_usd: policy.monthly_budget_usd ?? null,
    host_budget_usd: policy.host_budget_usd ?? null,
    host_daily_budget_usd: policy.host_daily_budget_usd ?? null,
    approval_timeout_s: cfg.approval_timeout_s,
  });
  const agentIds = (): string[] => {
    const ids = new Set<string>([...Object.keys(policy.agents), ...cfg.revokedAgents, ...Object.values(cfg.agents)]);
    return [...ids].sort();
  };
  // Tries at the console's API with a token this firewall does not accept, since it started. Every such question is refused;
  // the count is for the owner, who is the only one who can tell a console left open from someone trying tokens. The same
  // wrong token again within five seconds is the same try (only its sha256 is kept, to tell).
  const WRONG_TOKEN_BURST_MS = 5000;
  const REPLACED_GRACE_MS = 10_000;
/** The longest a pause can be told to last before it ends by itself: a week. */
const MAX_PAUSE_MINUTES = 7 * 24 * 60;
/** The furthest end an agent can be given. */
const MAX_AGENT_END_MS = 5 * 366 * 86_400_000;
  let prevAdminHash: Buffer | null = null, replacedAt = 0;
  let wrongTokens = 0, wrongTokenLast: number | null = null, wrongTokenHash: Buffer | null = null, wrongSince: number | null = null;
  // The count of wrong tokens is kept next to the state file, so stopping the firewall does not wipe what the owner has not
  // seen yet. Three numbers, never a token. Written at most once in TRIES_SAVE_MS however many tries come, and when closing.
  const triesFile = path.join(path.dirname(cfg.storePath), "admin-tries.json");
  try {
    const j = JSON.parse(fs.readFileSync(triesFile, "utf8")) as Record<string, unknown>;
    if (Number.isSafeInteger(j["count"]) && (j["count"] as number) > 0 && Number.isFinite(j["last_ms"]) && Number.isFinite(j["since_ms"])) {
      wrongTokens = j["count"] as number; wrongTokenLast = j["last_ms"] as number; wrongSince = j["since_ms"] as number;
    }
  } catch { /* no file yet, or not one of ours: count from nothing */ }
  const TRIES_SAVE_MS = 5000;
  let triesSaved = 0, triesTimer: NodeJS.Timeout | null = null, triesDirty = false;
  const saveTries = () => {
    if (triesTimer !== null) { clearTimeout(triesTimer); triesTimer = null; }
    if (!triesDirty) return;
    triesDirty = false; triesSaved = Date.now();
    const tmp = `${triesFile}.${process.pid}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify({ count: wrongTokens, last_ms: wrongTokenLast, since_ms: wrongSince }) + "\n", { mode: 0o600 }); fs.renameSync(tmp, triesFile); }
    catch { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
  };
  const keepTries = () => {
    triesDirty = true;
    if (triesTimer !== null) return;
    const wait = triesSaved + TRIES_SAVE_MS - Date.now();
    if (wait <= 0) saveTries(); else { triesTimer = setTimeout(saveTries, wait); triesTimer.unref(); }
  };
  const stateJson = () => ({
    version: VERSION,
    // The clock an agent's hours are judged by: this machine's, with its distance from UTC in minutes (east is positive).
    clock: { ms: Date.now(), offset_min: -new Date().getTimezoneOffset() },
    role: "owner" as "owner" | "viewer",
    viewer_token: { set: viewerHash !== null, since_ms: viewerHash !== null ? cfg.viewerTokenSince ?? null : null },
    wrong_admin_tokens: { count: wrongTokens, last_ms: wrongTokenLast, since_ms: wrongSince },
    can_replace_token: configPath !== undefined,
    admin_token_since_ms: cfg.adminTokenSince ?? null,
    persisted: configPath !== undefined,
    connect: connect === undefined ? null : { agent_token_file: connect.agentTokenFile, mcp_path: connect.mcpPath },
    addresses: firewall.addresses,
    networks: [...policy.networks],
    rules: rulesJson(),
    approval_timeout_s: cfg.approval_timeout_s,
    agents: agentIds().map((id) => {
      const r = Object.hasOwn(policy.agents, id) ? policy.agents[id] : undefined;
      return { id, budget_usd: r?.budget_usd ?? null, cap_usd: r?.cap_usd ?? null, daily_budget_usd: r?.daily_budget_usd ?? null, weekly_budget_usd: r?.weekly_budget_usd ?? null, monthly_budget_usd: r?.monthly_budget_usd ?? null, seller_daily_budget_usd: r?.seller_daily_budget_usd ?? null, hosts: r?.hosts === undefined ? null : [...r.hosts], alerts: firewall.alerts.forAgent(id),
        spent_day_usd: firewall.spentDay(id), revoked: cfg.revokedAgents.includes(id), paused: cfg.pausedAgents.includes(id), paused_until_ms: cfg.pausedAgents.includes(id) ? cfg.pausedAgentsUntil[id] ?? null : null, ends_ms: Object.hasOwn(cfg.agentEnds, id) ? cfg.agentEnds[id]! : null, ended: Object.hasOwn(cfg.agentEnds, id) && Date.now() >= cfg.agentEnds[id]!, hours: Object.hasOwn(cfg.agentHours, id) ? cleanHours(cfg.agentHours[id]!) : null, off_hours: Object.hasOwn(cfg.agentHours, id) && !inHours(cfg.agentHours[id]!, new Date()), auto_paused_after: firewall.autoPausedAfter(id) };
    }),
    spent_day_usd: firewall.spentDay(),
    seller_rules: Object.fromEntries(Object.entries(policy.sellers ?? {}).map(([hn, r]) => [hn, { budget_usd: r.budget_usd ?? null, daily_budget_usd: r.daily_budget_usd ?? null, blocked: r.blocked === true }])),
    paused: cfg.paused,
    paused_until_ms: cfg.paused ? cfg.pausedUntil ?? null : null,
    pending: firewall.pendingApprovals().length,
    practice: practice === undefined ? [] : [...practice.names],
    practice_settlement: practice === undefined ? null : practice.settlement,
    alerts: firewall.alerts.status(),
    templates: templates === undefined ? [] : templates.list.map((t) => ({ id: t.id, name: t.name, about: t.about })),
    reader: firewall.readerKey.status(),
  });

  /** Validates a PUT /admin/rules body against the running config. Returns the error text or the parsed changes. */
  const checkRules = (body: unknown): { error: string } | { changes: Record<string, unknown> } => {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "body must be a JSON object" };
    const b = body as Record<string, unknown>;
    for (const k of Object.keys(b)) if (!(RULE_KEYS as readonly string[]).includes(k)) return { error: `${k}: unknown field` };
    const has = (k: string) => Object.hasOwn(b, k);
    const dec = (k: string): string | { error: string } => {
      const v = b[k];
      return typeof v === "string" && DEC6.test(v) ? v : { error: `${k}: must be a decimal string with at most 6 fraction digits` };
    };
    const int = (k: string, lo: number, hi: number): number | { error: string } => {
      const v = b[k];
      return typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi ? v : { error: `${k}: must be an integer from ${lo} to ${hi}` };
    };
    const ch: Record<string, unknown> = {};
    for (const k of ["cap_usd", "budget_usd"]) {
      if (!has(k)) continue;
      const v = dec(k); if (typeof v !== "string") return v;
      ch[k] = v;
    }
    if (has("approve_above_usd") && b["approve_above_usd"] !== null) {
      const v = dec("approve_above_usd"); if (typeof v !== "string") return v;
      ch["approve_above_usd"] = v;
    } else if (has("approve_above_usd")) ch["approve_above_usd"] = null;
    if (has("window_s")) { const v = int("window_s", 60, 2_592_000); if (typeof v !== "number") return v; ch["window_s"] = v; }
    if (has("block_after_undelivered")) { const v = int("block_after_undelivered", 0, 100); if (typeof v !== "number") return v; ch["block_after_undelivered"] = v; }
    if (has("cache_ttl_s")) { const v = int("cache_ttl_s", 0, 2_592_000); if (typeof v !== "number") return v; ch["cache_ttl_s"] = v; }
    if (has("approval_timeout_s")) { const v = int("approval_timeout_s", 10, 3600); if (typeof v !== "number") return v; ch["approval_timeout_s"] = v; }
    if (has("known_hosts_only")) {
      if (typeof b["known_hosts_only"] !== "boolean") return { error: "known_hosts_only: must be true or false" };
      ch["known_hosts_only"] = b["known_hosts_only"];
    }
    if (has("share_cache")) {
      if (typeof b["share_cache"] !== "boolean") return { error: "share_cache: must be true or false" };
      ch["share_cache"] = b["share_cache"];
    }
    if (has("max_price_vs_catalog")) {
      const v = b["max_price_vs_catalog"];
      if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 1_000_000)) return { error: "max_price_vs_catalog: must be null or a number of at least 1" };
      ch["max_price_vs_catalog"] = v;
    }
    if (has("new_seller_cap_usd") && b["new_seller_cap_usd"] !== null) {
      const v = dec("new_seller_cap_usd"); if (typeof v !== "string") return v;
      ch["new_seller_cap_usd"] = v;
    } else if (has("new_seller_cap_usd")) ch["new_seller_cap_usd"] = null;
    // Optional ceilings stored under `policy`: null clears, otherwise a decimal above 0.
    for (const k of OPTIONAL_LIMITS) {
      if (!has(k)) continue;
      if (b[k] === null) { ch[k] = null; continue; }
      const v = dec(k); if (typeof v !== "string") return v;
      if (toAtoms(v, 6) <= 0n) return { error: `${k}: must be above 0 (or null)` };
      ch[k] = v;
    }
    if (has("auto_pause_after")) {
      const v = b["auto_pause_after"];
      if (v !== null && !(typeof v === "number" && Number.isInteger(v) && v >= 2 && v <= 1000)) return { error: "auto_pause_after: must be null or a whole number from 2 to 1000" };
      ch["auto_pause_after"] = v;
    }
    if (has("max_price_jump")) {
      const v = b["max_price_jump"];
      if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 1000)) return { error: "max_price_jump: must be null or a number from 1 to 1000" };
      ch["max_price_jump"] = v;
    }
    const cap = (ch["cap_usd"] as string | undefined) ?? policy.cap_usd;
    const budget = (ch["budget_usd"] as string | undefined) ?? policy.budget_usd;
    const approve = has("approve_above_usd") ? (ch["approve_above_usd"] as string | null) : (cfg.approve_above_usd ?? null);
    if (toAtoms(cap, 6) <= 0n) return { error: "cap_usd: must be greater than 0" };
    if ((has("cap_usd") || has("budget_usd")) && toAtoms(budget, 6) < toAtoms(cap, 6)) return { error: "budget_usd: must be at least cap_usd" };
    if ((has("cap_usd") || has("approve_above_usd")) && approve !== null && toAtoms(approve, 6) >= toAtoms(cap, 6)) {
      return { error: "approve_above_usd: must be below cap_usd (or null)" };
    }
    const newSeller = has("new_seller_cap_usd") ? (ch["new_seller_cap_usd"] as string | null) : (policy.new_seller_cap_usd ?? null);
    if ((has("cap_usd") || has("new_seller_cap_usd")) && newSeller !== null && (toAtoms(newSeller, 6) <= 0n || toAtoms(newSeller, 6) >= toAtoms(cap, 6))) {
      return { error: "new_seller_cap_usd: must be above 0 and below cap_usd (or null)" };
    }
    try {
      const { new_seller_cap_usd: _old, ...rest } = policy;
      checkPolicy({
        ...rest,
        cap_usd: cap,
        ...(newSeller === null ? {} : { new_seller_cap_usd: newSeller }),
        window_s: (ch["window_s"] as number | undefined) ?? policy.window_s,
        block_after_undelivered: (ch["block_after_undelivered"] as number | undefined) ?? policy.block_after_undelivered,
      });
    } catch (e) { return { error: e instanceof Error ? e.message : "invalid policy" }; }
    return { changes: ch };
  };

  const applyRules = (ch: Record<string, unknown>) => {
    persist((raw) => {
      raw.policy = raw.policy ?? {};
      for (const k of ["cap_usd", "budget_usd", "window_s", "block_after_undelivered", "known_hosts_only"]) if (Object.hasOwn(ch, k)) raw.policy[k] = ch[k];
      for (const k of ["approve_above_usd", "max_price_vs_catalog", "max_price_jump", "auto_pause_after"]) {
        if (!Object.hasOwn(ch, k)) continue;
        if (ch[k] === null) delete raw[k]; else raw[k] = ch[k];
      }
      if (Object.hasOwn(ch, "new_seller_cap_usd")) {
        if (ch["new_seller_cap_usd"] === null) delete raw.policy.new_seller_cap_usd; else raw.policy.new_seller_cap_usd = ch["new_seller_cap_usd"];
      }
      for (const k of OPTIONAL_LIMITS) {
        if (!Object.hasOwn(ch, k)) continue;
        if (ch[k] === null) delete raw.policy[k]; else raw.policy[k] = ch[k];
      }
      if (Object.hasOwn(ch, "cache_ttl_s")) raw.cache_ttl_s = ch["cache_ttl_s"];
      if (Object.hasOwn(ch, "share_cache")) raw.share_cache = ch["share_cache"];
      if (Object.hasOwn(ch, "approval_timeout_s")) raw.approval_timeout_s = ch["approval_timeout_s"];
    });
    for (const k of OPTIONAL_LIMITS) {
      if (!Object.hasOwn(ch, k)) continue;
      if (ch[k] === null) delete policy[k]; else policy[k] = ch[k] as string;
    }
    // Everything below is synchronous: no request ever sees a half-applied rule set.
    if (Object.hasOwn(ch, "cap_usd")) policy.cap_usd = ch["cap_usd"] as string;
    if (Object.hasOwn(ch, "budget_usd")) policy.budget_usd = ch["budget_usd"] as string;
    if (Object.hasOwn(ch, "window_s")) policy.window_s = ch["window_s"] as number;
    if (Object.hasOwn(ch, "block_after_undelivered")) policy.block_after_undelivered = ch["block_after_undelivered"] as number;
    if (Object.hasOwn(ch, "known_hosts_only")) policy.known_hosts_only = ch["known_hosts_only"] as boolean;
    if (Object.hasOwn(ch, "cache_ttl_s")) cfg.cache_ttl_s = ch["cache_ttl_s"] as number;
    if (Object.hasOwn(ch, "share_cache")) cfg.share_cache = ch["share_cache"] as boolean;
    // Payments already waiting keep the wait they started with; the next one uses the new value.
    if (Object.hasOwn(ch, "approval_timeout_s")) cfg.approval_timeout_s = ch["approval_timeout_s"] as number;
    if (Object.hasOwn(ch, "approve_above_usd")) {
      if (ch["approve_above_usd"] === null) delete cfg.approve_above_usd; else cfg.approve_above_usd = ch["approve_above_usd"] as string;
    }
    if (Object.hasOwn(ch, "max_price_vs_catalog")) {
      if (ch["max_price_vs_catalog"] === null) delete cfg.max_price_vs_catalog; else cfg.max_price_vs_catalog = ch["max_price_vs_catalog"] as number;
    }
    if (Object.hasOwn(ch, "auto_pause_after")) {
      if (ch["auto_pause_after"] === null) delete cfg.auto_pause_after; else cfg.auto_pause_after = ch["auto_pause_after"] as number;
    }
    if (Object.hasOwn(ch, "max_price_jump")) {
      if (ch["max_price_jump"] === null) delete cfg.max_price_jump; else cfg.max_price_jump = ch["max_price_jump"] as number;
    }
    if (Object.hasOwn(ch, "new_seller_cap_usd")) {
      if (ch["new_seller_cap_usd"] === null) delete policy.new_seller_cap_usd; else policy.new_seller_cap_usd = ch["new_seller_cap_usd"] as string;
    }
  };

  const csv = (): string => {
    const head = "ts,agent,host,network,usd,payee,decision,code,reason,delivered,tx";
    const rows = firewall.readLog(Number.MAX_SAFE_INTEGER).reverse().map((e) => {
      let usd = "";
      try { if (typeof e.usd6 === "string") usd = fmtUsd6(BigInt(e.usd6)); } catch { /* leave empty */ }
      const decision = !e.allow ? "refuse" : e.cached === true ? "cached" : "allow";
      return [e.ts, e.agent, e.host, e.network, usd, e.payee, decision, e.code, e.reason, e.delivered, e.tx].map(csvCell).join(",");
    });
    return [head, ...rows].join("\n") + "\n";
  };

  // True when the token asked with is the one this firewall accepted until it was replaced: its holder is told that it was
  // replaced, and when, instead of a bare refusal. It tells nothing else, and the token opens nothing.
  const replacedToken = (header: string | undefined): boolean => {
    const m = header === undefined ? null : /^Bearer (.+)$/i.exec(header);
    return m !== null && prevAdminHash !== null && timingSafeEqual(prevAdminHash, createHash("sha256").update(m[1]!).digest());
  };
  const authorized = (header: string | undefined): boolean => {
    if (adminHash === null || header === undefined) return false;
    const m = /^Bearer (.+)$/i.exec(header);
    if (!m) return false;
    const digest = createHash("sha256").update(m[1]!).digest();
    const ok = timingSafeEqual(adminHash, digest);
    // The token that was replaced a moment ago, from this owner's own page or another console of theirs still asking:
    // refused like any other, and not counted as someone trying tokens.
    if (!ok && prevAdminHash !== null && Date.now() - replacedAt < REPLACED_GRACE_MS && timingSafeEqual(prevAdminHash, digest)) return false;
    if (!ok) {
      // One try, not one question: a console asks several things at once, all with the same token.
      const now = Date.now();
      if (wrongTokenHash === null || !wrongTokenHash.equals(digest) || wrongTokenLast === null || now - wrongTokenLast > WRONG_TOKEN_BURST_MS) {
        wrongTokens++;
        // The owner is told where alerts go; the notifier itself keeps repeats of one kind ten minutes apart.
        firewall.alerts.event({ type: "token", agent: "", count: wrongTokens });
      }
      wrongTokenHash = digest; wrongTokenLast = now; wrongSince ??= now;
      keepTries();
    }
    return ok;
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (adminHash === null) return reply(res, 404, { error: "not found" });
    const viewer = isViewer(req.headers.authorization);
    if (!viewer && !authorized(req.headers.authorization)) return reply(res, 401, replacedToken(req.headers.authorization) ? { error: "unauthorized", replaced_ms: replacedAt } : { error: "unauthorized" });
    const method = req.method ?? "";
    const p = url.pathname;
    // Asked before anything is read or done: with the view-only token nothing but a question goes through.
    if (viewer && method !== "GET") return reply(res, 403, { error: "this token can look and change nothing: sign in with the admin token to change this", view_only: true });
    if (viewer && p === "/admin/state") return reply(res, 200, { ...stateJson(), role: "viewer" });
    const jsonBody = async (): Promise<{ ok: true; value: unknown } | { ok: false }> => {
      const body = await readBody(req, MAX_ADMIN_BODY);
      if (body === null) { res.setHeader("connection", "close"); reply(res, 413, { error: "body too large" }); return { ok: false }; }
      try { return { ok: true, value: JSON.parse(body.toString("utf8")) }; } catch { reply(res, 400, { error: "bad json" }); return { ok: false }; }
    };

    if (p === "/admin/state" && method === "GET") return reply(res, 200, stateJson());
    if (p === "/admin/changes" && method === "GET") return reply(res, 200, { changes: [...changeLog].reverse() });

    // A new admin token while the firewall runs. The config gets the new hash first; then the token file, when the firewall was
    // told where it is. From this answer on the old token opens nothing: every other open console is turned away at its next
    // question. The token itself is in this one answer and nowhere else the firewall keeps.
    if (p === "/admin/token" && method === "POST") {
      if (configPath === undefined) return reply(res, 409, { error: "this firewall was not started from a config file, so it has nowhere to keep a new token" });
      const token = randomBytes(32).toString("hex");
      const digest = createHash("sha256").update(token).digest();
      const made = Date.now();
      try { persist((raw) => { raw.adminTokenSha256 = digest.toString("hex"); raw.adminTokenSince = made; }); }
      catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      let file: string | null = null;
      if (connect?.adminTokenFile !== undefined) {
        try {
          const tmp = `${connect.adminTokenFile}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, token + "\n", { mode: 0o600 });
          fs.chmodSync(tmp, 0o600);
          fs.renameSync(tmp, connect.adminTokenFile);
          file = connect.adminTokenFile;
        } catch { file = null; /* the answer carries the token; the page shows it to be kept by hand */ }
      }
      prevAdminHash = adminHash; replacedAt = Date.now();
      adminHash = digest;
      cfg.adminTokenSha256 = digest.toString("hex"); cfg.adminTokenSince = made;
      noteChanges([{ what: "token", key: "admin_token", was: "the token until now", now: "a new token" }]);
      return reply(res, 200, { token, file });
    }

    // A view-only token is made, replaced (the one before it opens nothing from this answer on) or taken away. Like the admin
    // token, it is in this one answer and nowhere the firewall keeps: the config has its fingerprint.
    if (p === "/admin/viewer" && (method === "POST" || method === "DELETE")) {
      if (configPath === undefined) return reply(res, 409, { error: "this firewall was not started from a config file, so it has nowhere to keep a view-only token" });
      const had = viewerHash !== null;
      if (method === "DELETE") {
        if (!had) return reply(res, 200, stateJson());
        try { persist((raw) => { delete raw.viewerTokenSha256; delete raw.viewerTokenSince; }); }
        catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
        viewerHash = null; delete cfg.viewerTokenSha256; delete cfg.viewerTokenSince;
        noteChanges([{ what: "token", key: "viewer_token", was: true, now: false }]);
        return reply(res, 200, stateJson());
      }
      const token = randomBytes(32).toString("hex");
      const digest = createHash("sha256").update(token).digest();
      const made = Date.now();
      try { persist((raw) => { raw.viewerTokenSha256 = digest.toString("hex"); raw.viewerTokenSince = made; }); }
      catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      viewerHash = digest; cfg.viewerTokenSha256 = digest.toString("hex"); cfg.viewerTokenSince = made;
      noteChanges([{ what: "token", key: "viewer_token", was: had ? "the token until now" : false, now: "a new token" }]);
      return reply(res, 200, { ...stateJson(), token });
    }

    if (p === "/admin/pause" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as Record<string, unknown> | null;
      const keys = v === null || typeof v !== "object" || Array.isArray(v) ? [] : Object.keys(v);
      if (v === null || keys.length === 0 || typeof v["paused"] !== "boolean" || keys.some((k) => k !== "paused" && k !== "minutes")) {
        return reply(res, 400, { error: "body must be { \"paused\": true }, { \"paused\": true, \"minutes\": N } or { \"paused\": false }" });
      }
      const on = v["paused"];
      // minutes: the pause ends by itself that long from now. Without it a pause lasts until the owner resumes, and an end set earlier is dropped.
      const mins = v["minutes"];
      if (mins !== undefined && (!on || typeof mins !== "number" || !Number.isSafeInteger(mins) || mins < 1 || mins > MAX_PAUSE_MINUTES)) {
        return reply(res, 400, { error: `minutes: a whole number from 1 to ${MAX_PAUSE_MINUTES}, and only with "paused": true` });
      }
      const until = on && typeof mins === "number" ? Date.now() + mins * 60_000 : undefined;
      const wasPaused = cfg.paused === true;
      try { persist((raw) => { if (on) raw.paused = true; else delete raw.paused; if (until !== undefined) raw.pausedUntil = until; else delete raw.pausedUntil; }); }
      catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      if (until !== undefined) cfg.pausedUntil = until; else delete cfg.pausedUntil;
      if (wasPaused !== on) noteChanges([{ what: "pause", key: "paused", was: wasPaused, now: on }]);
      const refused = firewall.setPaused(on);
      return reply(res, 200, { ...stateJson(), refused_waiting: refused });
    }

    if (p === "/admin/rules" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const r = checkRules(b.value);
      if ("error" in r) return reply(res, 400, r);
      const before = rulesJson() as Record<string, unknown>;
      try { applyRules(r.changes); } catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      const after = rulesJson() as Record<string, unknown>;
      noteChanges(Object.keys(r.changes).map((k) => ({ what: "rule" as const, key: k, was: before[k] ?? null, now: after[k] ?? null })));
      return reply(res, 200, stateJson());
    }

    if (p === "/admin/agents" && method === "POST") {
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as Record<string, unknown> | null;
      if (typeof v !== "object" || v === null || Array.isArray(v)) return reply(res, 400, { error: "body must be a JSON object" });
      for (const k of Object.keys(v)) if (!["id", "budget_usd", "cap_usd", "daily_budget_usd", "ends_ms", "weekly_budget_usd", "monthly_budget_usd", "seller_daily_budget_usd", "hosts", "hours"].includes(k)) return reply(res, 400, { error: `${k}: unknown field` });
      // An agent made for a while: the same end that can be set on its page later.
      const made = v["ends_ms"] ?? null;
      if (made !== null && (typeof made !== "number" || !Number.isSafeInteger(made) || made <= Date.now() || made > Date.now() + MAX_AGENT_END_MS)) {
        return reply(res, 400, { error: "ends_ms: null, or a time in the future (milliseconds since 1970), at most five years from now" });
      }
      const id = v["id"];
      if (typeof id !== "string" || !AGENT_ID.test(id)) return reply(res, 400, { error: "id: 1-40 characters from a-z, 0-9 and -" });
      const budget = v["budget_usd"];
      if (typeof budget !== "string" || !DEC6.test(budget) || toAtoms(budget, 6) <= 0n) return reply(res, 400, { error: "budget_usd: must be a decimal string greater than 0" });
      const cap = v["cap_usd"] ?? null;
      if (cap !== null && (typeof cap !== "string" || !DEC6.test(cap) || toAtoms(cap, 6) <= 0n)) return reply(res, 400, { error: "cap_usd: must be null or a decimal string greater than 0" });
      const daily = v["daily_budget_usd"] ?? null;
      if (daily !== null && (typeof daily !== "string" || !DEC6.test(daily) || toAtoms(daily, 6) <= 0n)) return reply(res, 400, { error: "daily_budget_usd: must be null or a decimal string greater than 0" });
      const LONGER = ["weekly_budget_usd", "monthly_budget_usd", "seller_daily_budget_usd"] as const;
      for (const k of LONGER) {
        const x = v[k] ?? null;
        if (x !== null && (typeof x !== "string" || !DEC6.test(x) || toAtoms(x, 6) <= 0n)) return reply(res, 400, { error: `${k}: must be null or a decimal string greater than 0` });
      }
      if (!isAgentHosts(v["hosts"] ?? null)) return reply(res, 400, { error: HOSTS_ERR });
      const madeHours = v["hours"] ?? null;
      if (madeHours !== null && !isAgentHours(madeHours)) return reply(res, 400, { error: HOURS_ERR });
      if (agentIds().includes(id)) return reply(res, 409, { error: "agent id already exists" });
      const token = randomBytes(32).toString("hex");
      const hash = createHash("sha256").update(token).digest("hex");
      const rule: Policy["agents"][string] = { budget_usd: budget };
      if (cap !== null) rule.cap_usd = cap as string;
      if (daily !== null) rule.daily_budget_usd = daily as string;
      for (const k of LONGER) if (typeof v[k] === "string") rule[k] = v[k];
      if (Array.isArray(v["hosts"])) rule.hosts = [...new Set(v["hosts"] as string[])];
      const hoursOf = madeHours === null ? null : cleanHours(madeHours as AgentHours);
      try {
        persist((raw) => {
          raw.agents = raw.agents ?? {};
          raw.agents[hash] = id;
          raw.policy = raw.policy ?? {};
          raw.policy.agents = raw.policy.agents ?? {};
          raw.policy.agents[id] = rule;
          if (made !== null) { raw.agentEnds = typeof raw.agentEnds === "object" && raw.agentEnds !== null ? raw.agentEnds : {}; raw.agentEnds[id] = made; }
          if (hoursOf !== null) { raw.agentHours = typeof raw.agentHours === "object" && raw.agentHours !== null ? raw.agentHours : {}; raw.agentHours[id] = hoursOf; }
        });
      } catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      if (made !== null) cfg.agentEnds[id] = made as number;
      if (hoursOf !== null) cfg.agentHours[id] = hoursOf;
      Object.defineProperty(policy.agents, id, { value: rule, enumerable: true, writable: true, configurable: true });
      Object.defineProperty(cfg.agents, hash, { value: id, enumerable: true, writable: true, configurable: true });
      entries.set(`${id}\0${hash}`, Buffer.from(hash, "hex"));
      noteChanges([{ what: "agent", agent: id, key: "created", was: null, now: budget }, ...(made !== null ? [{ what: "agent" as const, agent: id, key: "ends_ms", was: null, now: made }] : []),
        ...["cap_usd", "daily_budget_usd", ...LONGER, "hosts", "hours"].filter((k) => (v[k] ?? null) !== null).map((k) => ({ what: "agent" as const, agent: id, key: k, was: null, now: k === "hours" ? hoursOf : k === "hosts" ? rule.hosts : v[k] }))]);
      return reply(res, 201, { id, token });
    }

    // One agent's own alert channel. Its events go there instead of the main one; tests and summaries stay on the main one.
    const ach = /^\/admin\/agents\/([^/]+)\/alerts$/.exec(p);
    if (ach && method === "PUT") {
      let id: string;
      try { id = decodeURIComponent(ach[1]!); } catch { return reply(res, 404, { error: "unknown agent" }); }
      if (!Object.hasOwn(policy.agents, id)) return reply(res, 404, { error: "unknown agent" });
      const b = await jsonBody(); if (!b.ok) return;
      const chan = () => { const t = firewall.alerts.forAgent(id); return t === null ? null : `${t.kind}, ${t.where}`; };
      const wasChan = chan();
      const err = firewall.alerts.setFor(id, b.value);
      if (err !== null) return reply(res, err.startsWith("cannot write") ? 500 : 400, { error: err });
      noteChanges([{ what: "agent", agent: id, key: "alerts", was: wasChan, now: chan() }]);
      return reply(res, 200, stateJson());
    }
    const del = /^\/admin\/agents\/([^/]+)$/.exec(p);
    // Change an agent's limits. Its token, its spend so far and its other settings stay as they are.
    if (del && method === "PUT") {
      let id: string;
      try { id = decodeURIComponent(del[1]!); } catch { return reply(res, 404, { error: "unknown agent" }); }
      if (!Object.hasOwn(policy.agents, id)) return reply(res, 404, { error: "unknown agent" });
      if (cfg.revokedAgents.includes(id)) return reply(res, 409, { error: "agent is revoked" });
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as Record<string, unknown> | null;
      if (typeof v !== "object" || v === null || Array.isArray(v)) return reply(res, 400, { error: "body must be a JSON object" });
      const keys = Object.keys(v);
      for (const k of keys) if (!["budget_usd", "cap_usd", "daily_budget_usd", "weekly_budget_usd", "monthly_budget_usd", "seller_daily_budget_usd", "paused", "pause_minutes", "ends_ms", "hours", "hosts"].includes(k)) return reply(res, 400, { error: `${k}: unknown field` });
      // The sellers this agent may pay: host[:port] as the firewall sees it, or null for any seller the other rules allow.
      if (!isAgentHosts(v["hosts"] ?? null)) return reply(res, 400, { error: HOSTS_ERR });
      const hosts = Array.isArray(v["hosts"]) ? [...new Set(v["hosts"] as string[])] : null;
      if (Object.hasOwn(v, "paused") && typeof v["paused"] !== "boolean") return reply(res, 400, { error: "paused: must be true or false" });
      // pause_minutes: with "paused": true, the pause of this agent ends by itself that long from now.
      const pm = v["pause_minutes"];
      if (Object.hasOwn(v, "pause_minutes") && (v["paused"] !== true || typeof pm !== "number" || !Number.isSafeInteger(pm) || pm < 1 || pm > MAX_PAUSE_MINUTES)) {
        return reply(res, 400, { error: `pause_minutes: a whole number from 1 to ${MAX_PAUSE_MINUTES}, and only with "paused": true` });
      }
      const agentUntil = typeof pm === "number" ? Date.now() + pm * 60_000 : undefined;
      if (Object.hasOwn(v, "hours") && v["hours"] !== null && !isAgentHours(v["hours"])) return reply(res, 400, { error: HOURS_ERR });
      const hours = Object.hasOwn(v, "hours") && v["hours"] !== null ? cleanHours(v["hours"] as AgentHours) : null;
      // ends_ms: the time from which nothing is signed for this agent; null takes the end away. A new end is in the future.
      const ends = v["ends_ms"];
      if (Object.hasOwn(v, "ends_ms") && ends !== null && (typeof ends !== "number" || !Number.isSafeInteger(ends) || ends <= Date.now() || ends > Date.now() + MAX_AGENT_END_MS)) {
        return reply(res, 400, { error: "ends_ms: null, or a time in the future (milliseconds since 1970), at most five years from now" });
      }
      if (keys.length === 0) return reply(res, 400, { error: "nothing to change" });
      const amount = (x: unknown): x is string => typeof x === "string" && DEC6.test(x) && toAtoms(x, 6) > 0n;
      if (Object.hasOwn(v, "budget_usd") && !amount(v["budget_usd"])) return reply(res, 400, { error: "budget_usd: must be a decimal string greater than 0" });
      if (Object.hasOwn(v, "daily_budget_usd") && v["daily_budget_usd"] !== null && !amount(v["daily_budget_usd"])) return reply(res, 400, { error: "daily_budget_usd: must be null or a decimal string greater than 0" });
      for (const k of ["cap_usd", "weekly_budget_usd", "monthly_budget_usd", "seller_daily_budget_usd"]) {
        if (Object.hasOwn(v, k) && v[k] !== null && !amount(v[k])) return reply(res, 400, { error: `${k}: must be null or a decimal string greater than 0` });
      }
      const snap = (): Record<string, unknown> => ({ ...(stateJson().agents.find((a) => a.id === id) as Record<string, unknown> | undefined) });
      const wasAgent = snap();
      const set = (r: Record<string, unknown>) => {
        for (const k of ["cap_usd", "weekly_budget_usd", "monthly_budget_usd", "seller_daily_budget_usd"]) if (Object.hasOwn(v, k)) { if (v[k] === null) delete r[k]; else r[k] = v[k]; }
        if (Object.hasOwn(v, "budget_usd")) r["budget_usd"] = v["budget_usd"];
        if (Object.hasOwn(v, "daily_budget_usd")) { if (v["daily_budget_usd"] === null) delete r["daily_budget_usd"]; else r["daily_budget_usd"] = v["daily_budget_usd"]; }
        if (Object.hasOwn(v, "hosts")) { if (hosts === null) delete r["hosts"]; else r["hosts"] = hosts; }
      };
      try {
        persist((raw) => {
          raw.policy = raw.policy ?? {};
          raw.policy.agents = raw.policy.agents ?? {};
          const r = typeof raw.policy.agents[id] === "object" && raw.policy.agents[id] !== null ? raw.policy.agents[id] : (raw.policy.agents[id] = {});
          set(r);
          if (Object.hasOwn(v, "hours")) {
            const e: Record<string, AgentHours> = typeof raw.agentHours === "object" && raw.agentHours !== null ? raw.agentHours : {};
            if (hours !== null) e[id] = hours; else delete e[id];
            if (Object.keys(e).length > 0) raw.agentHours = e; else delete raw.agentHours;
          }
          if (Object.hasOwn(v, "ends_ms")) {
            const e: Record<string, number> = typeof raw.agentEnds === "object" && raw.agentEnds !== null ? raw.agentEnds : {};
            if (typeof ends === "number") e[id] = ends; else delete e[id];
            if (Object.keys(e).length > 0) raw.agentEnds = e; else delete raw.agentEnds;
          }
          if (Object.hasOwn(v, "paused")) {
            const list: string[] = (Array.isArray(raw.pausedAgents) ? raw.pausedAgents : []).filter((x: unknown) => x !== id);
            if (v["paused"] === true) list.push(id);
            if (list.length > 0) raw.pausedAgents = list; else delete raw.pausedAgents;
            const u: Record<string, number> = typeof raw.pausedAgentsUntil === "object" && raw.pausedAgentsUntil !== null ? raw.pausedAgentsUntil : {};
            if (agentUntil !== undefined) u[id] = agentUntil; else delete u[id];
            if (Object.keys(u).length > 0) raw.pausedAgentsUntil = u; else delete raw.pausedAgentsUntil;
          }
        });
      } catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      if (Object.hasOwn(v, "paused")) { if (agentUntil !== undefined) cfg.pausedAgentsUntil[id] = agentUntil; else delete cfg.pausedAgentsUntil[id]; }
      if (Object.hasOwn(v, "ends_ms")) { if (typeof ends === "number") cfg.agentEnds[id] = ends; else delete cfg.agentEnds[id]; }
      if (Object.hasOwn(v, "hours")) { if (hours !== null) cfg.agentHours[id] = hours; else delete cfg.agentHours[id]; }
      set(policy.agents[id] as unknown as Record<string, unknown>);
      const refusedWaiting = Object.hasOwn(v, "paused") ? firewall.setAgentPaused(id, v["paused"] === true) : 0;
      { const nowAgent = snap(); noteChanges(keys.filter((k) => k !== "pause_minutes" && !(k === "paused" && wasAgent[k] === nowAgent[k])).map((k) => ({ what: "agent" as const, agent: id, key: k, was: wasAgent[k] ?? null, now: nowAgent[k] ?? null }))); }
      return reply(res, 200, { ...stateJson(), refused_waiting: refusedWaiting });
    }
    if (del && method === "DELETE") {
      let id: string;
      try { id = decodeURIComponent(del[1]!); } catch { return reply(res, 404, { error: "unknown agent" }); }
      if (!agentIds().includes(id)) return reply(res, 404, { error: "unknown agent" });
      try {
        persist((raw) => {
          if (raw.agents && typeof raw.agents === "object") for (const [h, v] of Object.entries(raw.agents)) if (v === id) delete raw.agents[h];
          const list: string[] = Array.isArray(raw.revokedAgents) ? raw.revokedAgents : [];
          if (!list.includes(id)) list.push(id);
          raw.revokedAgents = list;
        });
      } catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      for (const [h, v] of Object.entries(cfg.agents)) if (v === id) delete cfg.agents[h];
      for (const k of [...entries.keys()]) if (k.startsWith(`${id}\0`)) entries.delete(k);
      if (!cfg.revokedAgents.includes(id)) { cfg.revokedAgents.push(id); noteChanges([{ what: "agent", agent: id, key: "revoked", was: false, now: true }]); }
      return reply(res, 200, { id, revoked: true });
    }

    // The owner's rules for one seller: a daily limit of its own, or no payments at all.
    const sel = /^\/admin\/sellers\/([^/]+)$/.exec(p);
    if (sel && method === "PUT") {
      let hn = "";
      try { hn = decodeURIComponent(sel[1]!); } catch { /* checked below */ }
      if (!AGENT_HOST.test(hn)) return reply(res, 400, { error: "seller: a name like data.example or 127.0.0.1:4021" });
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value;
      if (!isObj(v)) return reply(res, 400, { error: "body must be a JSON object" });
      const keys = Object.keys(v);
      for (const k of keys) if (!["budget_usd", "daily_budget_usd", "blocked"].includes(k)) return reply(res, 400, { error: `${k}: unknown field` });
      if (keys.length === 0) return reply(res, 400, { error: "nothing to change" });
      const d = v["daily_budget_usd"], w = v["budget_usd"];
      for (const k of ["budget_usd", "daily_budget_usd"]) {
        const x = v[k];
        if (Object.hasOwn(v, k) && x !== null && !(typeof x === "string" && DEC6.test(x) && toAtoms(x, 6) > 0n)) return reply(res, 400, { error: `${k}: must be null or a decimal string greater than 0` });
      }
      if (Object.hasOwn(v, "blocked") && typeof v["blocked"] !== "boolean") return reply(res, 400, { error: "blocked: must be true or false" });
      const all = policy.sellers ?? {};
      const has = Object.hasOwn(all, hn);
      const was = { budget_usd: (has ? all[hn]!.budget_usd : undefined) ?? null, daily_budget_usd: (has ? all[hn]!.daily_budget_usd : undefined) ?? null, blocked: has && all[hn]!.blocked === true };
      const next = { budget_usd: Object.hasOwn(v, "budget_usd") ? (w as string | null) : was.budget_usd, daily_budget_usd: Object.hasOwn(v, "daily_budget_usd") ? (d as string | null) : was.daily_budget_usd, blocked: Object.hasOwn(v, "blocked") ? v["blocked"] === true : was.blocked };
      const rule: { budget_usd?: string; daily_budget_usd?: string; blocked?: boolean } = {};
      if (next.budget_usd !== null) rule.budget_usd = next.budget_usd;
      if (next.daily_budget_usd !== null) rule.daily_budget_usd = next.daily_budget_usd;
      if (next.blocked) rule.blocked = true;
      const empty = Object.keys(rule).length === 0;
      if (!has && !empty && Object.keys(all).length >= MAX_SELLER_RULES) return reply(res, 400, { error: `at most ${MAX_SELLER_RULES} sellers can have rules of their own` });
      try {
        persist((raw) => {
          raw.policy = raw.policy ?? {};
          const list: Record<string, unknown> = isObj(raw.policy.sellers) ? raw.policy.sellers : {};
          delete list[hn];
          if (!empty) Object.defineProperty(list, hn, { value: rule, enumerable: true, writable: true, configurable: true });
          if (Object.keys(list).length > 0) raw.policy.sellers = list; else delete raw.policy.sellers;
        });
      } catch { return reply(res, 500, { error: "cannot write the config file; nothing changed" }); }
      delete all[hn];
      if (!empty) Object.defineProperty(all, hn, { value: rule, enumerable: true, writable: true, configurable: true });
      if (Object.keys(all).length > 0) policy.sellers = all; else delete policy.sellers;
      noteChanges(keys.map((k) => ({ what: "seller" as const, host: hn, key: k, was: was[k as "blocked"], now: next[k as "blocked"] })));
      return reply(res, 200, stateJson());
    }

    if (p === "/admin/practice" && method === "POST") {
      if (practice === undefined) return reply(res, 404, { error: "not found" });
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as { agent?: unknown; scenario?: unknown } | null;
      const agent = v?.agent, scenario = v?.scenario;
      if (typeof agent !== "string" || !agentIds().includes(agent)) return reply(res, 400, { error: "agent: unknown" });
      if (cfg.revokedAgents.includes(agent)) return reply(res, 400, { error: "agent: revoked" });
      if (typeof scenario !== "string" || !practice.names.includes(scenario)) return reply(res, 400, { error: "scenario: unknown" });
      // Same path as an agent's own request: policy, approval, signing, log. The body is not returned.
      let last: FetchResult | null = null;
      for (const u of practice.urls(scenario)) last = await firewall.fetchFor(agent, u);
      if (last === null) return reply(res, 400, { error: "scenario: empty" });
      return reply(res, 200, { status: last.status, paid: last.paid, refused: last.refused, cached: last.cached ?? null });
    }

    // Ready-made agents. A run is one of the owner's agents doing a task; it spends from that agent's budget.
    if (p === "/admin/runs" && method === "GET") {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      const who = url.searchParams.get("agent");
      const lq = url.searchParams.get("limit");
      const limit = lq === null ? RUNS_DEFAULT : Number(lq);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RUNS) return reply(res, 400, { error: `limit: 1 to ${MAX_RUNS}` });
      return reply(res, 200, { runs: (who === null ? runs : runs.filter((r) => r.agent === who)).slice(0, limit) });
    }
    // Everything a Watcher looks at for the owner, one entry per watch.
    if (p === "/admin/watches" && method === "GET") {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      return reply(res, 200, { watches: watchesOf(runs, schedules) });
    }
    // Forget a watch: its finished runs, its schedules and what it remembered of the last look. The decision log keeps the payments.
    if (p === "/admin/watches/forget" && method === "POST") {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as { agent?: unknown; template?: unknown; task?: unknown } | null;
      const agent = v?.agent, template = v?.template, task = v?.task;
      if (typeof agent !== "string" || typeof template !== "string" || typeof task !== "string") return reply(res, 400, { error: "agent, template and task are needed" });
      const same = (x: { agent: string; template: string; task: string }) => x.agent === agent && x.template === template && x.task === task;
      if (runs.some((r) => !r.done && same(r))) return reply(res, 409, { error: "this watch is running: try again when the run is done" });
      const isLook = (r: Run) => r.done && same(r) && typeof r.result === "object" && r.result !== null && (r.result as { kind?: unknown }).kind === "watcher";
      const gone = runs.filter(isLook).length, timers = schedules.filter(same).length;
      if (gone === 0 && timers === 0) return reply(res, 404, { error: "no such watch" });
      if (timers > 0) { schedules = schedules.filter((s) => !same(s)); if (!saveSchedules()) return reply(res, 500, { error: "cannot write the schedules file" }); }
      if (gone > 0) {
        runs = runs.filter((r) => !isLook(r));
        try { fs.writeFileSync(runsFile, [...runs].filter((r) => r.done).reverse().map(runLine).join("\n") + (runs.some((r) => r.done) ? "\n" : ""), { mode: 0o600 }); } catch { /* the list in memory is already shorter */ }
      }
      try { templates.forget?.(template, agent, task); } catch { /* the next run is a first look either way */ }
      return reply(res, 200, { runs: gone, schedules: timers });
    }
    if (p === "/admin/runs" && method === "POST") {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as { agent?: unknown; template?: unknown; task?: unknown } | null;
      const task = cleanTask(v?.task);
      const no = cannotRun(v?.agent, v?.template);
      // The order of the checks is part of the contract: agent, template, task, then "already running".
      if (no !== null && no.status !== 409) return reply(res, no.status, { error: no.error });
      if (task === null) return reply(res, 400, { error: `task: 1 to ${MAX_TASK_LEN} characters` });
      if (no !== null) return reply(res, no.status, { error: no.error });
      if (cfg.paused) return reply(res, 409, { error: "payments are paused: resume them before running an agent" });
      if (cfg.pausedAgents.includes(v!.agent as string)) return reply(res, 409, { error: "this agent is paused: resume it before running it" });
      return reply(res, 200, beginRun(v!.agent as string, v!.template as string, task));
    }

    // Schedules: a ready-made agent run on a timer, as one of the owner's agents. It spends from that agent's budget like any run.
    if (p === "/admin/schedules" && method === "GET") {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      return reply(res, 200, { schedules });
    }
    if (p === "/admin/schedules" && method === "POST") {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      const b = await jsonBody(); if (!b.ok) return;
      const v = b.value as { agent?: unknown; template?: unknown; task?: unknown; every_s?: unknown } | null;
      const no = cannotRun(v?.agent, v?.template);
      if (no !== null && no.status !== 409) return reply(res, no.status, { error: no.error });
      const task = cleanTask(v?.task);
      if (task === null) return reply(res, 400, { error: `task: 1 to ${MAX_TASK_LEN} characters` });
      const every = v?.every_s;
      if (typeof every !== "number" || !Number.isInteger(every) || every < MIN_EVERY_S || every > MAX_EVERY_S) return reply(res, 400, { error: `every_s: ${MIN_EVERY_S} to ${MAX_EVERY_S} seconds` });
      if (schedules.length >= MAX_SCHEDULES) return reply(res, 400, { error: `at most ${MAX_SCHEDULES} schedules` });
      const nowS = Math.floor(Date.now() / 1000);
      // The first run is one interval away: creating a schedule spends nothing by itself.
      const s: Schedule = { id: randomBytes(6).toString("hex"), agent: v!.agent as string, template: v!.template as string, task, every_s: every, enabled: true, created: nowS, next: nowS + every, last: null, lastAt: null };
      schedules.push(s);
      if (!saveSchedules()) { schedules.pop(); return reply(res, 500, { error: "cannot write the schedules file" }); }
      return reply(res, 200, s);
    }
    const sch = /^\/admin\/schedules\/([0-9a-f]{1,40})$/.exec(p);
    if (sch !== null && (method === "PUT" || method === "DELETE")) {
      if (templates === undefined) return reply(res, 404, { error: "not found" });
      const i = schedules.findIndex((s) => s.id === sch[1]);
      if (i < 0) return reply(res, 404, { error: "no such schedule" });
      if (method === "DELETE") {
        schedules.splice(i, 1);
        saveSchedules();
        return reply(res, 200, { schedules });
      }
      const b = await jsonBody(); if (!b.ok) return;
      const en = (b.value as { enabled?: unknown } | null)?.enabled;
      if (typeof en !== "boolean") return reply(res, 400, { error: "enabled: true or false" });
      const s = schedules[i]!;
      // Resuming counts the interval from now, so a long pause does not end in an immediate run.
      if (en && !s.enabled) s.next = Math.floor(Date.now() / 1000) + s.every_s;
      s.enabled = en;
      saveSchedules();
      return reply(res, 200, s);
    }

    // The Reader's model key. Write-only: state says whether one is set, never the key.
    if (p === "/admin/reader" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const err = firewall.readerKey.set((b.value as { key?: unknown } | null)?.key);
      if (err !== null) return reply(res, err.startsWith("cannot write") ? 500 : 400, { error: err });
      return reply(res, 200, stateJson());
    }
    if (p === "/admin/reader" && method === "DELETE") { firewall.readerKey.clear(); return reply(res, 200, stateJson()); }

    // Owner alerts. The target itself is write-only: state shows the kind and where it points, never the address or token.
    if (p === "/admin/alerts" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const wasA = alertSnap();
      const err = firewall.alerts.set(b.value);
      if (err !== null) return reply(res, err.startsWith("cannot write") ? 500 : 400, { error: err });
      noteAlerts("channel", wasA, wasA["channel"] !== null); // a first channel is not news to itself; a replaced one is
      return reply(res, 200, stateJson());
    }
    if (p === "/admin/alerts/muted" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const wasA = alertSnap();
      const err = firewall.alerts.setMuted(b.value);
      if (err !== null) return reply(res, err.startsWith("cannot write") ? 500 : 400, { error: err });
      noteAlerts("muted", wasA);
      return reply(res, 200, stateJson());
    }
    if (p === "/admin/alerts/summaries" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const wasA = alertSnap();
      const err = firewall.alerts.setSummaries(b.value);
      if (err !== null) return reply(res, err.startsWith("cannot write") ? 500 : 400, { error: err });
      noteAlerts("summaries", wasA);
      return reply(res, 200, stateJson());
    }
    if (p === "/admin/alerts/quiet" && method === "PUT") {
      const b = await jsonBody(); if (!b.ok) return;
      const wasA = alertSnap();
      const err = firewall.alerts.setQuiet(b.value);
      if (err !== null) return reply(res, err.startsWith("cannot write") ? 500 : 400, { error: err });
      noteAlerts("quiet", wasA);
      return reply(res, 200, stateJson());
    }
    if (p === "/admin/alerts/samples" && method === "GET") return reply(res, 200, { samples: sampleTexts() });
    if (p === "/admin/alerts/log" && method === "GET") return reply(res, 200, { log: firewall.alerts.log() });
    if (p === "/admin/alerts" && method === "DELETE") {
      const wasA = alertSnap();
      // The last message on the channel says that it is being turned off: after clear() there is nowhere to say it.
      if (wasA["channel"] !== null) firewall.alerts.event({ type: "rules", agent: "", detail: `Alert channel: ${String(wasA["channel"])} to off` });
      firewall.alerts.clear();
      noteChanges([{ what: "alerts", key: "channel", was: wasA["channel"] ?? null, now: null }], false);
      return reply(res, 200, stateJson());
    }
    if (p === "/admin/alerts/test" && method === "POST") {
      if (firewall.alerts.status() === null) return reply(res, 400, { error: "alerts are off" });
      return reply(res, 200, await firewall.alerts.test());
    }
    if (p === "/admin/alerts/summary" && method === "POST") {
      if (firewall.alerts.status() === null) return reply(res, 400, { error: "alerts are off" });
      const period = url.searchParams.get("period");
      if (period !== null && period !== "week" && period !== "month") return reply(res, 400, { error: "period: \"week\" or \"month\"" });
      return reply(res, 200, await firewall.alerts.summary(period === "week" ? firewall.weekSummary() : period === "month" ? firewall.monthSummary() : firewall.summaryOf(24)));
    }

    if (p === "/admin/approvals" && method === "GET") return reply(res, 200, { pending: firewall.pendingApprovals() });

    const dec = /^\/admin\/approvals\/([0-9a-f]{1,64})$/.exec(p);
    if (dec && method === "POST") {
      const b = await jsonBody(); if (!b.ok) return;
      const d = (b.value as { decision?: unknown } | null)?.decision;
      if (d !== "approve" && d !== "deny") return reply(res, 400, { error: "decision: must be approve or deny" });
      if (!firewall.decideApproval(dec[1]!, d)) return reply(res, 404, { error: "unknown or already decided" });
      return reply(res, 200, { id: dec[1], decision: d });
    }

    // What one seller charged the last time each of its addresses delivered. The same memory the price-jump rule reads.
    if (p === "/admin/prices" && method === "GET") {
      const host = url.searchParams.get("host");
      const since = url.searchParams.get("since");
      // Without a seller and with `since`: the price rises of every seller in that time, for the report.
      if (host === null && since !== null) {
        if (!/^[0-9]{1,12}$/.test(since)) return reply(res, 400, { error: "since: unix seconds" });
        return reply(res, 200, { rises: firewall.priceRises(Number(since)) });
      }
      if (host === null || host === "" || host.length > 260) return reply(res, 400, { error: "host: the seller's name" });
      return reply(res, 200, { prices: firewall.pricesOf(host), changes: firewall.priceChangesOf(host) });
    }
    if (p === "/admin/activity" && method === "GET") {
      const q = url.searchParams.get("limit");
      let limit = 100;
      if (q !== null) {
        if (!/^[0-9]{1,6}$/.test(q) || Number(q) < 1) return reply(res, 400, { error: "limit: must be a positive integer" });
        limit = Math.min(500, Number(q));
      }
      // With `since` (unix seconds) the console reads a whole period for the owner report; the cap is higher then.
      const sq = url.searchParams.get("since");
      if (sq === null) return reply(res, 200, { entries: firewall.readLog(limit) });
      if (!/^[0-9]{1,12}$/.test(sq)) return reply(res, 400, { error: "since: must be unix seconds" });
      const since = Number(sq);
      const all = firewall.readLog(MAX_PERIOD_ENTRIES + 1).filter((e) => typeof e.ts === "number" && e.ts > since);
      return reply(res, 200, { entries: all.slice(0, MAX_PERIOD_ENTRIES), truncated: all.length > MAX_PERIOD_ENTRIES });
    }

    if (p === "/admin/export.csv" && method === "GET") {
      const text = csv();
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store",
        "content-disposition": 'attachment; filename="decisions.csv"',
      });
      return void res.end(text);
    }
    return reply(res, 404, { error: "not found" });
  }
  return { handle, tick, flush: saveTries };
}

const HOST_HEADER_OK = /^(127(\.\d{1,3}){3}|localhost|\[::1\])(:\d+)?$/i;

export async function startFirewall(cfg: FirewallConfig, opts: FirewallOptions = {}): Promise<RunningFirewall> {
  if (!isLoopbackHost(cfg.listen.host)) throw new Error("listen.host must be a loopback address");
  const firewall = await createFirewall(cfg, opts);
  // Several tokens may map to one agent id; one entry per hash.
  const entries = new Map<string, Buffer>();
  for (const [hex, id] of Object.entries(cfg.agents)) entries.set(`${id}\0${hex}`, Buffer.from(hex, "hex"));
  const idOfKey = (k: string) => k.slice(0, k.indexOf("\0"));
  const authenticateAgent = (header: string | undefined): string | null => {
    const r = authenticate(entries, header);
    return r === null ? null : idOfKey(r);
  };
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dashboard = path.join(here, "dashboard.html");
  const consoleFile = path.join(here, "console.html");
  const admin = makeAdmin(cfg, firewall, opts.configPath, entries, opts.practice, opts.templates, opts.connect);
  const startedMs = Date.now();

  const send = (res: http.ServerResponse, status: number, obj: unknown) => {
    const b = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(b), "cache-control": "no-store" });
    res.end(b);
  };

  // What the two pages this server gives a browser may do: talk to this server and to nobody else, sit in no frame.
  const PAGE_RULES = "default-src 'none'; connect-src 'self'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const server = http.createServer(async (req, res) => {
    try {
      // Said with every answer, whatever it is. A browser is not to guess at what an answer is, not to tell another site where
      // it came from, not to show it in a frame, and not to hand it to a page of another site that asks for it.
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("referrer-policy", "no-referrer");
      res.setHeader("x-frame-options", "DENY");
      res.setHeader("cross-origin-resource-policy", "same-origin");
      // DNS-rebinding guard: only loopback host names are served.
      if (!HOST_HEADER_OK.test(req.headers.host ?? "")) return send(res, 403, { error: "bad host" });
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      // For a monitor or a supervisor: is the firewall up, which version, since when. No token is asked, and nothing an
      // owner would keep to themselves is said: no agents, no sellers, no amounts, not even whether payments are paused.
      if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, { ok: true, version: VERSION, started_ms: startedMs });
      if (req.method === "POST" && url.pathname === "/fetch") {
        const agent = authenticateAgent(req.headers.authorization);
        if (agent === null) return send(res, 401, { error: "unauthorized" });
        const body = await readBody(req, MAX_REQ_BODY);
        if (body === null) { res.setHeader("connection", "close"); return send(res, 413, { error: "body too large" }); }
        let target: unknown, max: unknown, fresh: unknown;
        try { ({ url: target, max_usd: max, fresh } = JSON.parse(body.toString("utf8")) as { url?: unknown; max_usd?: unknown; fresh?: unknown }); } catch { return send(res, 400, { error: "bad json" }); }
        if (typeof target !== "string" || hostOf(target) === null) return send(res, 400, { error: "bad url" });
        if (fresh !== undefined && typeof fresh !== "boolean") return send(res, 400, { error: "bad fresh" });
        const fo: FetchOptions = {};
        if (fresh === true) fo.fresh = true;
        if (max !== undefined && max !== null) {
          const m = maxUsd6Of(max);
          if (m === null) return send(res, 400, { error: "bad max_usd" });
          fo.maxUsd6 = m;
        }
        return send(res, 200, await firewall.fetchFor(agent, target, fo));
      }
      if (req.method === "GET" && url.pathname === "/report") {
        const agent = authenticateAgent(req.headers.authorization);
        if (agent === null) return send(res, 401, { error: "unauthorized" });
        const q = url.searchParams.get("window_s");
        let w: number | undefined;
        if (q !== null) {
          if (!/^[0-9]{1,10}$/.test(q) || Number(q) < 1) return send(res, 400, { error: "bad window_s" });
          w = Math.min(Number(q), MAX_REPORT_WINDOW_S);
        }
        return send(res, 200, firewall.reportFor(agent, w));
      }
      if (req.method === "GET" && url.pathname === "/search") {
        const agent = authenticateAgent(req.headers.authorization);
        if (agent === null) return send(res, 401, { error: "unauthorized" });
        const q = url.searchParams.get("q");
        if (q === null || q.trim() === "" || q.length > 200) return send(res, 400, { error: "bad q" });
        const so: { maxUsd?: string; network?: string; limit: number } = { limit: 10 };
        const mu = url.searchParams.get("max_usd");
        if (mu !== null) {
          try { toAtoms(mu, 6); } catch { return send(res, 400, { error: "bad max_usd" }); }
          so.maxUsd = mu;
        }
        const nw = url.searchParams.get("network");
        if (nw !== null && nw !== "") {
          if (nw.length > 80) return send(res, 400, { error: "bad network" });
          so.network = nw;
        }
        const lim = url.searchParams.get("limit");
        if (lim !== null) {
          if (!/^[0-9]{1,4}$/.test(lim) || Number(lim) < 1) return send(res, 400, { error: "bad limit" });
          so.limit = Math.min(25, Number(lim));
        }
        const r = firewall.searchCatalog(q, so);
        if (r === null) return send(res, 503, { error: "no catalog" });
        return send(res, 200, r);
      }
      if (req.method === "GET" && url.pathname === "/api/log") {
        const n = Number(url.searchParams.get("limit") ?? 100);
        const limit = Number.isFinite(n) ? Math.max(1, Math.min(500, Math.floor(n))) : 100;
        return send(res, 200, firewall.readLog(limit));
      }
      if (url.pathname === "/app" || url.pathname.startsWith("/admin/")) {
        if (url.pathname === "/app") {
          if (req.method !== "GET") return send(res, 404, { error: "not found" });
          let html: Buffer;
          try { html = fs.readFileSync(consoleFile); } catch { return send(res, 404, { error: "console not found" }); }
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8", "content-length": html.length, "cache-control": "no-store",
            "content-security-policy": PAGE_RULES,
          });
          return void res.end(html);
        }
        return await admin.handle(req, res, url);
      }
      if (req.method === "GET" && url.pathname === "/") {
        let html: Buffer;
        try { html = fs.readFileSync(dashboard); } catch { return send(res, 404, { error: "dashboard not found" }); }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": html.length, "cache-control": "no-store", "content-security-policy": PAGE_RULES });
        return void res.end(html);
      }
      return send(res, 404, { error: "not found" });
    } catch {
      if (!res.headersSent) send(res, 500, { error: "internal error" });
      else res.end();
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(cfg.listen.port, cfg.listen.host, () => { server.off("error", reject); resolve(); });
    });
  } catch (e) { firewall.close(); throw e; }
  const addr = server.address() as { port: number };
  const scheduleTimer = setInterval(() => { try { admin.tick(); } catch { /* the next tick tries again */ } }, 30_000);
  scheduleTimer.unref();
  return {
    host: cfg.listen.host, port: addr.port, firewall,
    tickSchedules: (nowS?: number) => admin.tick(nowS),
    close: () => new Promise<void>((resolve) => {
      clearInterval(scheduleTimer);
      server.closeAllConnections();
      server.close(() => { admin.flush(); firewall.close(); resolve(); });
    }),
  };
}
