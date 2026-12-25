// Walks the whole console in a headless browser (test/fixtures/walk.js) and fails on any programming slip
// shown to the owner: "undefined", "NaN", "null", "[object Object]", a script error.
// Why: a count read "2 undefined" for a day because no check looked at the page with two items in it.
// Twice: the demo console built into docs/, and the real console of a practice firewall started for the test.
// Needs Chrome or Chromium. On a developer's machine without one the tests are skipped; in CI they must run.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function findBrowser(): string | null {
  const named = process.env["CHROME_BIN"];
  if (named && fs.existsSync(named)) return named;
  for (const p of ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]) if (fs.existsSync(p)) return p;
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try { const p = execFileSync("which", [name], { encoding: "utf8" }).trim(); if (p) return p; } catch { /* not installed */ }
  }
  return null;
}

/** The browser to use, or null after skipping (a developer's machine) or failing (CI) the test. */
function browserOr(t: TestContext): string | null {
  const browser = findBrowser();
  if (browser !== null) return browser;
  if (process.env["CI"]) assert.fail("no Chrome or Chromium on this CI machine: the console walk cannot run");
  t.skip("no Chrome or Chromium found (set CHROME_BIN to run the console walk)");
  return null;
}

interface Period { name: string; sellerRows: number; bySellerRequests: number; paid: number; stopped: number; byAgent: number; bySeller: number; why: number; requests: number }
interface Walk { agCap?: string[]; likeAll?: boolean[]; likeHalf?: unknown[]; agByEnd?: unknown; soon?: unknown[]; agStop?: unknown[]; whyPaused?: unknown[]; presets?: string[]; like?: unknown[]; demoEndTold?: number; fwClock?: unknown[]; demoNight?: { card: boolean; refused: boolean; back: boolean }; pauseTold?: [string, boolean]; backup?: { diff: string; hours: unknown }; forAWeek?: string; stopped?: { card: string; row: boolean; gone: boolean; ended: boolean; day: boolean }; agentHours?: string[]; agentEnd?: string[]; demoLooking?: { bar: string; stop: boolean; refused: boolean; back: boolean }; looking?: { bar: string; stop: boolean; card: boolean; pages: number; refused: string; changed: boolean }; viewer?: { shown: string; heading: string; says: string; buttons: string[] }; idle?: { says: string; early: boolean; said: string; token: string; back: boolean }; pauseEnd?: string[]; demoLost?: string; demoSlow?: string; demoWrong?: string; demoWrongSeen?: boolean; slow?: { said: string; alarm: boolean; nav: boolean; role: string }; slowGone?: boolean; signedOut?: { said: string; nav: boolean; token: string; button: boolean; stayed?: boolean }; signedIn?: boolean; hung?: string; hungGone?: boolean; shutOut?: string; shutOutLeft?: { nav: boolean; token: string; pause: boolean }; lostAlone?: boolean; lost?: string; lostGone?: boolean; rules?: string; asked?: number; calm?: boolean; motionsSeen?: number; oops?: string; oopsGone?: boolean; tabStops?: number; skip?: string; skipped?: boolean; targets?: number; smallestTarget?: number; textsFitted?: number; focused?: number; faintestRing?: number; rowByKey?: boolean; busier?: { text: string; to: string } | null; agSearch?: { said: string; rows: number; expected: number; total: number }; agNone?: string; agByName?: string[]; lanes?: string[]; csv?: string; sumReadings?: number; theme?: string; textsMeasured?: number; leastContrast?: number; periods?: Period[]; limitsThen?: string; sellerLimitsThen?: string; sums?: Record<string, number>; width?: number; demo: boolean; screens: string[]; findings: string[]; errors: string[]; threw?: string; agents?: number; sellers?: number; changes?: number; refusedValue?: string }

/** The same money must read the same on every page that shows it. Compared in cents; counts as they are. */
/** The report at 24 hours, 7 days and 30 days: each adds up by itself, and a longer one never holds less than a shorter one. */
function periodsAgree(out: Walk): void {
  const p = out.periods ?? [];
  assert.deepEqual(p.map((x) => x.name), ["Last 24 hours", "Last 7 days", "Last 30 days"], "the three periods were not all read");
  const cents = (n: number) => Math.round(n * 100);
  for (const x of p) {
    assert.equal(cents(x.byAgent), cents(x.paid), `${x.name}: By agent adds up to ${x.byAgent}, the report says ${x.paid} was paid`);
    assert.equal(cents(x.bySeller), cents(x.paid), `${x.name}: By seller adds up to ${x.bySeller}, the report says ${x.paid} was paid`);
    assert.equal(x.bySellerRequests, x.requests, `${x.name}: By seller adds up to ${x.bySellerRequests} requests, By agent to ${x.requests}`);
    assert.equal(x.why, x.stopped, `${x.name}: the reasons add up to ${x.why}, the report says ${x.stopped} were stopped`);
  }
  for (let i = 1; i < p.length; i++) {
    for (const k of ["paid", "stopped", "requests"] as const) {
      assert.ok(cents(p[i]![k]) >= cents(p[i - 1]![k]), `${p[i]!.name} shows less ${k} (${p[i]![k]}) than ${p[i - 1]!.name} (${p[i - 1]![k]})`);
    }
  }
  assert.ok(p[2]!.paid > 0 && p[2]!.requests > 0, `nothing was paid, so nothing was compared: ${JSON.stringify(p)}`);
}

/** A limit raised after the payments were made is shown as today's, next to the limit the payments were measured against. */
function limitsOfThen(out: Walk): void {
  assert.match(out.limitsThen ?? "", /of \$[0-9.]+ \u00b7 [0-9]+% \u00b7 \$0\.90 now/i, `the report measured an agent against today's limit: ${out.limitsThen}`);
  assert.match(out.limitsThen ?? "", /All agents together\s+\$[0-9.]+ of \$[0-9.]+ \u00b7 [0-9]+%/i, `the report has no row for all agents together: ${out.limitsThen}`);
  // The sellers had no daily limit when they were paid; the walk set $5.00 for every seller afterwards.
  assert.match(out.sellerLimitsThen ?? "", /no daily limit then \u00b7 \$5\.00 now/i, `the report measured a seller against today's limit: ${out.sellerLimitsThen}`);
  assert.doesNotMatch(out.sellerLimitsThen ?? "", /of \$5\.00/i, `the report measured a seller against a limit set after it was paid: ${out.sellerLimitsThen}`);
}

/** The report saved as a file says what the report on the screen says. */
function csvAgrees(out: Walk): void {
  const csv = out.csv ?? "";
  assert.ok(csv.length > 200, "the report's CSV was not made");
  assert.doesNotMatch(csv, /\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b/i, "a programming slip in the CSV");
  const rows = csv.trim().split("\n").map((l) => l.split(","));
  const cents = (v: string | undefined) => Math.round(Number(v) * 100);
  const period = rows.find((r) => r[0] === "period");
  assert.ok(period, "the CSV has no line for the period");
  const sum = (section: string) => rows.filter((r) => r[0] === section).reduce((t, r) => t + Number(r[3]), 0);
  assert.equal(Math.round(sum("seller") * 100), cents(period[3]), `CSV: sellers add up to ${sum("seller")}, the period says ${period[3]}`);
  assert.equal(Math.round(sum("agent") * 100), cents(period[3]), `CSV: agents add up to ${sum("agent")}, the period says ${period[3]}`);
  // The limits of the time, as on the screen: the agent's limit was raised to $0.90 and the sellers' daily limit set to $5.00 afterwards.
  assert.match(csv, /^busiest hour of all agents,together,,[0-9.]+,,[0-9]*,,,of [0-9.]+$/m, "the CSV has no line for all agents together");
  assert.match(csv, /^busiest hour of an agent,[^,]+,,[0-9.]+,,[0-9]*,,,of [0-9.]+; 0\.900000 now$/m, "the CSV measures an agent against today's limit");
  assert.match(csv, /^busiest 24 hours of a seller,[^,]+,,[0-9.]+,,[0-9]*,,,no limit then; 5\.000000 now$/m, "the CSV measures a seller against today's limit");
  // And the same amount as the screen for the agent whose limit was raised.
  const shown = /\n([^\t\n]+)\t\n\$([0-9.]+) of \$[0-9.]+ · [0-9]+% · \$0\.90 now/.exec(out.limitsThen ?? "");
  assert.ok(shown, `the screen's line for the agent was not read: ${out.limitsThen}`);
  const line = rows.find((r) => r[0] === "busiest hour of an agent" && r[1] === shown[1]);
  assert.ok(line, `the CSV has no busiest hour for ${shown[1]}`);
  assert.equal(cents(line[3]), cents(shown[2]), `${shown[1]}'s busiest hour: the CSV says ${line[3]}, the screen $${shown[2]}`);
}

/** The Agents page finds an agent by name, says how many it found, and puts them in order. */
function agentsFound(out: Walk): void {
  const s = out.agSearch;
  assert.ok(s && s.total >= 1, "the walk did not search the agents");
  assert.equal(s.rows, s.expected, `searching the agents left ${s.rows} rows, ${s.expected} have the word in their name`);
  assert.equal(s.said, `${s.expected} of ${s.total} ${s.total === 1 ? "agent" : "agents"}`, "what the page says it found");
  assert.match(out.agNone ?? "", /^No agent has .no-such-agent. in its name\.$/, "what the page says when no agent is found");
  assert.deepEqual(out.agByName, [...(out.agByName ?? [])].sort(), "the agents by name are not in order");
  assert.equal(out.agByName?.length, s.total, "putting the agents in order lost some");
}

/** Every kind of control was given the keyboard's focus and showed a ring that can be seen. (The findings say which did not.) */
function ringsSeen(out: { focused?: number; faintestRing?: number; textsFitted?: number; tabStops?: number; skip?: string; skipped?: boolean }, least: number, t: { diagnostic(m: string): void }): void {
  // The order the Tab key goes in was looked at on every screen, and it starts with a way past the menu.
  assert.ok((out.tabStops ?? 0) >= least, `only ${out.tabStops} stops of the Tab key were looked at`);
  assert.match(out.skip ?? "", /^Skip /, "the first stop of the Tab key");
  if ("skipped" in out) assert.equal(out.skipped, true, "the way past the menu did not put the keyboard in the page");
  // The same pass looked at every text for one its own box cuts short.
  assert.ok((out.textsFitted ?? 0) >= least * 10, `only ${out.textsFitted} texts were looked at for being cut short`);
  t.diagnostic(`the keyboard's focus: put on ${out.focused} controls, the faintest ring ${out.faintestRing} to 1`);
  assert.ok((out.focused ?? 0) >= least, `the focus was put on only ${out.focused} controls`);
  assert.ok((out.faintestRing ?? 0) >= 3, `the faintest ring is ${out.faintestRing} to 1`);
}

/** On a phone-sized screen everything a finger presses was measured, and the smallest is large enough. (The findings say which was not.) */
function fingerSized(out: { targets?: number; smallestTarget?: number }, least: number, t: { diagnostic(m: string): void }): void {
  t.diagnostic(`for a finger: ${out.targets} targets measured, the smallest ${out.smallestTarget} across`);
  assert.ok((out.targets ?? 0) >= least, `only ${out.targets} targets were measured`);
  assert.ok((out.smallestTarget ?? 0) >= 24, `the smallest target is ${out.smallestTarget} across`);
}

function sameSums(out: Walk): void {
  // The console keeps to itself: its own rules name nobody but the firewall that served it (what they stopped, and anything
  // fetched from elsewhere, is among the findings).
  assert.match(out.rules ?? "", /default-src 'none'; connect-src 'self';/, "the console does not say whom it may talk to");
  const s = out.sums;
  assert.ok(s, "the walk did not read the sums");
  const cents = (k: string) => Math.round((s[k] ?? NaN) * 100);
  assert.ok(cents("hourOverview") > 0 && cents("weekReport") > 0, `nothing was paid, so nothing was compared: ${JSON.stringify(s)}`);
  for (const k of ["hourAgents", "hourSellers"]) assert.equal(cents(k), cents("hourOverview"), `paid this hour: ${k} says ${s[k]}, the Overview says ${s["hourOverview"]}`);
  for (const k of ["hourStoppedAgents", "hourStoppedSellers"]) assert.equal(s[k], s["hourStoppedOverview"], `stopped this hour: ${k} says ${s[k]}, the Overview says ${s["hourStoppedOverview"]}`);
  for (const k of ["weekReportAgents", "weekReportSellers", "weekAgents", "weekSellers"]) assert.equal(cents(k), cents("weekReport"), `paid in 7 days: ${k} says ${s[k]}, the Report says ${s["weekReport"]}`);
  for (const k of ["weekStoppedWhy", "weekStoppedAgents"]) assert.equal(s[k], s["weekStoppedReport"], `stopped in 7 days: ${k} says ${s[k]}, the Report says ${s["weekStoppedReport"]}`);
}

/** Opens `url` in a fresh headless browser, runs the walk in the page and returns what it saw. */
/** How many sheets a PDF made by the browser has. */
const sheetsOf = (bytes: Buffer): number => (bytes.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;

// What is left of an A4 sheet at the browser's 96 to the inch once the page's own margins (14 mm a side) are taken off.
const SHEET = { width: 688, height: 1017 };

// How long one question to the browser may go unanswered. A guard against hanging, not a statement about speed;
// ASF_WALK_GUARD_MS shortens it for whoever wants to see what a walk that stood still says.
const GUARD_MS = Number(process.env.ASF_WALK_GUARD_MS) || 600_000;

async function walk(browser: string, url: string, phone: boolean | number = false, fixture = "walk.js", sheet = false, calm = false, noScript = false, node: Record<string, () => Promise<string>> = {}, outside: ((asked: any) => unknown) | null = null): Promise<Walk> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "asf-walk-"));
  // The three --disable-…background… switches: a headless page counts as a window nobody is looking at, and the browser
  // may slow or stop the timers of such a page. A walk waits on timers; one in sixty or so stood still for good.
  const chrome = spawn(browser, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1400,1500", "about:blank"], { stdio: "ignore" });
  try {
    // Chrome writes the port it chose into its profile. The loops are guards against hanging, not statements about speed.
    let debugPort = 0;
    for (let i = 0; i < 1200 && debugPort === 0; i++) {
      await sleep(50);
      try { debugPort = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch { /* not written yet */ }
    }
    assert.ok(debugPort > 0, "the browser did not start");
    let wsUrl = "";
    for (let i = 0; i < 400 && wsUrl === ""; i++) {
      try {
        const tabs = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
        wsUrl = tabs.find((x) => x.type === "page")?.webSocketDebuggerUrl ?? "";
      } catch { /* not listening yet */ }
      if (wsUrl === "") await sleep(50);
    }
    assert.ok(wsUrl !== "", "the browser has no page");
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((r, j) => { ws.onopen = () => r(); ws.onerror = () => j(new Error("cannot reach the browser")); });
    let n = 0;
    const dialogs: string[] = [];
    const waiting = new Map<number, (v: any) => void>();
    let loaded: (() => void) | null = null;
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data));
      if (msg.method === "Page.loadEventFired" && loaded) { loaded(); loaded = null; }
      // A box of the browser's own (alert, confirm, print) stops the page until someone answers it: it is closed and told.
      if (msg.method === "Page.javascriptDialogOpening") { dialogs.push(`${msg.params.type}: ${String(msg.params.message).slice(0, 160)}`); ws.send(JSON.stringify({ id: ++n, method: "Page.handleJavaScriptDialog", params: { accept: true } })); }
      // The page asked the test to do something outside the browser (stop the firewall, start it again): done, and the page is told.
      if (msg.method === "Runtime.bindingCalled" && msg.params.name === "__node") {
        const job = node[String(msg.params.payload)];
        void (job ? job() : Promise.reject(new Error("the test has no such job"))).then((v) => v, (e: Error) => `failed: ${e.message}`)
          .then((v) => ws.send(JSON.stringify({ id: ++n, method: "Runtime.evaluate", params: { expression: `window.__nodeDone(${JSON.stringify(v)})` } })));
      }
      // A question the page sent to the one outside address it names, which got past the page's own rules: it never leaves this
      // machine. The test answers in the node's place (null: the node does not answer at all).
      if (msg.method === "Fetch.requestPaused" && outside) {
        const q = msg.params.request, cors = [{ name: "access-control-allow-origin", value: "*" }, { name: "access-control-allow-headers", value: "content-type" }];
        let reply: unknown = null;
        if (q.method === "POST") { try { reply = outside(JSON.parse(q.postData ?? "null")); } catch { reply = null; } }
        if (q.method === "OPTIONS") ws.send(JSON.stringify({ id: ++n, method: "Fetch.fulfillRequest", params: { requestId: msg.params.requestId, responseCode: 204, responseHeaders: cors } }));
        else if (reply === null) ws.send(JSON.stringify({ id: ++n, method: "Fetch.failRequest", params: { requestId: msg.params.requestId, errorReason: "ConnectionRefused" } }));
        else ws.send(JSON.stringify({ id: ++n, method: "Fetch.fulfillRequest", params: { requestId: msg.params.requestId, responseCode: 200, responseHeaders: [...cors, { name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(reply)).toString("base64") } }));
      }
      if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)!(msg); waiting.delete(msg.id); }
    };
    // A browser that went away, or a page that never answers, fails the walk by name instead of leaving the run hanging.
    // The ten minutes are a guard against hanging, not a statement about speed.
    let gone: ((e: Error) => void) | null = null;
    const left = new Promise<never>((_, j) => { gone = j; });
    left.catch(() => { /* reported by whoever was waiting */ });
    ws.onclose = () => gone?.(new Error(`the browser closed in the middle of the walk of ${url}`));
    const guard = <T>(what: string, p: Promise<T>, ms = GUARD_MS): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, j) => { timer = setTimeout(() => j(new Error(`${what} did not answer in ${ms === 600_000 ? "ten minutes" : ms + " ms"}: ${url}`)), ms); });
      return Promise.race([p, left, late]).finally(() => clearTimeout(timer));
    };
    const cdp = (method: string, params: Record<string, unknown> = {}, ms = GUARD_MS) => guard(method, new Promise<any>((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); }), ms);
    // A walk that stood still says where: the last thing it was waiting for, whether the page still answers at all,
    // whether it counts as hidden, and whether its timers still run. Each question gets ten seconds of its own.
    const ask = async (expression: string, awaitPromise = false): Promise<string> => {
      try { const a = await cdp("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }, 10_000); return String(a.result?.result?.value); } catch { return "no answer"; }
    };
    const where = async (): Promise<string> => {
      const at = await ask("String(window.__at || 'nothing yet') + ', page ' + document.visibilityState + (document.hasFocus() ? ', has the focus' : ', without the focus')");
      if (at === "no answer") return "the page no longer answers anything";
      const timers = await ask("new Promise(function (r) { setTimeout(function () { r('run'); }, 100); })", true);
      return `it was waiting for: ${at}; its timers ${timers === "run" ? "still run" : "have stopped"}`;
    };
    await cdp("Page.enable");
    if (outside) await cdp("Fetch.enable", { patterns: [{ urlPattern: "https://sepolia.base.org/*" }] });
    if (Object.keys(node).length > 0) { await cdp("Runtime.enable"); await cdp("Runtime.addBinding", { name: "__node" }); }
    // A phone: 375 wide, touch, the narrow layout. The walk then also measures every screen against that width.
    if (phone) await cdp("Emulation.setDeviceMetricsOverride", { width: phone === true ? 375 : phone, height: 812, deviceScaleFactor: 2, mobile: true });
    // A printed sheet: A4 upright at the browser's 96 to the inch, with the page's print rules in force.
    if (sheet) { await cdp("Emulation.setDeviceMetricsOverride", { width: SHEET.width, height: SHEET.height, deviceScaleFactor: 1, mobile: false }); await cdp("Emulation.setEmulatedMedia", { media: "print" }); }
    // A browser with JavaScript switched off: the page's own scripts do not run; the walk's questions still do.
    if (noScript) await cdp("Emulation.setScriptExecutionDisabled", { value: true });
    // Someone who asked their computer for less motion.
    if (calm) await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    // From before the page's first line: whatever the page's own rules (its Content-Security-Policy) stop is kept for the walk to tell.
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "window.__stopped = []; document.addEventListener('securitypolicyviolation', function (e) { window.__stopped.push(String(e.blockedURI).slice(0, 80) + ' (' + e.violatedDirective + ')'); });" });
    const onLoad = new Promise<void>((r) => { loaded = r; });
    await cdp("Page.navigate", { url });
    await guard("the page's load", onLoad);
    // The page is treated as the window in front, and a key is pressed once: a ring around what has the focus
    // is drawn only in a window that has it, and around a button only for someone who is using the keyboard.
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    // contrast.js first: the measure of text against its background, which both walks use.
    // names.js too: whether every control has a name a screen reader can say.
    const script = ["contrast.js", "names.js", "focus.js", fixture].map((f) => fs.readFileSync(path.join(ROOT, "test", "fixtures", f), "utf8")).join("\n");
    const answer = await cdp("Runtime.evaluate", { expression: (phone ? `window.__PHONE = ${phone};\n` : "") + (outside ? "window.__OUTSIDE = true;\n" : "") + script, awaitPromise: true, returnByValue: true })
      .catch(async (e: Error) => { throw / did not answer in /.test(e.message) ? new Error(`the walk stood still (${await where()}): ${url}`) : e; });
    // The sheet for real: the PDF the browser makes of the page as the walk left it, on A4 with the page's own margins.
    let pdf: { pages: number; bytes: number } | undefined;
    if (sheet) {
      const made = await cdp("Page.printToPDF", { printBackground: true, paperWidth: 8.27, paperHeight: 11.69, preferCSSPageSize: true });
      const bytes = Buffer.from(made.result?.data ?? "", "base64");
      pdf = { pages: sheetsOf(bytes), bytes: bytes.length };
      if (process.env.ASF_PDF_OUT) fs.writeFileSync(process.env.ASF_PDF_OUT, bytes);
    }
    gone = null;
    ws.close();
    assert.equal(answer.result?.exceptionDetails, undefined, `the walk itself failed: ${JSON.stringify(answer.result?.exceptionDetails)?.slice(0, 400)}`);
    assert.deepEqual(dialogs, [], `the page stopped itself with a box of the browser's own: ${url}`);
    return { ...JSON.parse(answer.result.result.value), pdf } as Walk;
  } finally {
    chrome.kill();
    for (let i = 0; i < 40; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(100); } }
  }
}

const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".css": "text/css" };

/** The built demo console, served from docs/ on this machine. */
function serveDocs(): http.Server {
  const docs = path.join(ROOT, "docs");
  return http.createServer((req, res) => {
    const file = path.normalize(path.join(docs, decodeURIComponent((req.url ?? "/").split("?")[0]!)));
    if (!file.startsWith(docs + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
}

// The walks do not share anything (each has its own browser, server and, for the real console, its own firewall),
// so they run side by side: the file takes as long as its slowest walk, not the sum of them.
describe("walks", { concurrency: true }, () => {
it("the demo console, walked end to end, shows the owner no programming slip", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const out = await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/console/index.html?still`);
    t.diagnostic(`demo console: ${out.screens.length} screens, ${out.agents} agent pages, ${out.sellers} seller pages, ${out.changes} changes listed`);
    t.diagnostic(`demo console periods: ${JSON.stringify(out.periods)}`);
    assert.equal(out.demo, true);
    assert.equal(out.rowByKey, true, "the row of a watch did not take the keyboard's focus");
    // The small firm's demo leads to the busier one.
    assert.match(out.busier?.text ?? "", /twelve agents/, "the demo does not lead to the busier firm");
    // The side panel's trouble buttons: what a visitor is shown for a firewall out of reach, a slow one, and a wrong admin token.
    assert.match(out.demoLost ?? "", /^The firewall is not answering\. Last heard from at \d/, "the demo's bar for a firewall out of reach");
    assert.match(out.demoSlow ?? "", /^The firewall is answering slowly: its last answer took [2-5] seconds\./, "the demo's note for a slow firewall");
    assert.match(out.demoWrong ?? "", /^A wrong admin token was tried once\. Counted since \d.* today, last at \d/, "the demo's note about a wrong token");
    assert.equal(out.demoWrongSeen, true, "the demo's note about a wrong token could not be put away");
    assert.deepEqual(out.demoLooking, { bar: "You are looking only.", stop: false, refused: true, back: true }, "the demo as someone with the view-only token sees it");
    assert.deepEqual(out.demoNight, { card: true, refused: true, back: true }, "the demo's agent asking outside its hours");
    assert.equal(out.demoEndTold, 1, "the demo writes an agent's end into the list of changes, once");
    assert.match(out.busier?.to ?? "", /[?&]many\b/, "where the demo's link to the busier firm leads");
    assert.equal(out.threw, undefined, `the walk stopped after "${out.screens.at(-1)}": ${out.threw}`);
    assert.deepEqual(out.findings, [], "text that no owner should see");
    assert.deepEqual(out.pauseEnd, ["Nothing is signed for any agent. Payments resume by themselves at", "Nothing is signed for any agent until you resume."], "the stop switch with an end, as the owner reads it");
    assert.deepEqual(out.pauseTold, ["REFUSED PAUSED: payments are paused by the owner until T", true], "what an agent is told during a pause with an end");
    assert.deepEqual({ ...out.viewer, shown: "" }, { shown: "", heading: "Token for “view only”", says: "A view-only token has been in use since", buttons: ["Replace it", "Take it away"] }, "the card for the view-only token");
    assert.deepEqual(out.backup, { diff: "1 SETTING WOULD CHANGE SETTING NOW FROM THE FILE WHO \u00b7 hours any hour 00:00\u201323:59 Restore these Cancel", hours: { from: "00:00", to: "23:59" } }, "a restore brings an agent's hours back");
    assert.equal(out.forAWeek, "active, with an end", "an agent created for one week, in the Agents list");
    assert.deepEqual(out.stopped, { card: "CANNOT PAY RIGHT NOW 1 AGENT WHO Paused, resumes at X Nothing is", row: true, gone: true, ended: true, day: true }, "an agent that cannot pay, on the first page and in the Agents list; resumed and given a day from there");
    assert.deepEqual(out.soon, ["TIME ENDS WITHIN A DAY 1 AGENT WHO May pay until X One more day After that not", 86400000], "an agent whose time ends within a day, on the first page; given a day more from there");
    assert.deepEqual(out.agentEnd, ["This agent may pay until you pause or revoke it. Gi", "This agent may pay until X. After that nothing is signed for", "kept"], "an agent given an end, as its page says it");
    assert.equal(out.agentHours?.[0], "It may pay at any hour of the day. Gi", "an agent without hours, as its page says it");
    assert.match(out.agentHours?.[1] ?? "", /^It pays only between 09:00 and 18:00, by the clock of the machine the firewall runs on\. It is (inside|outside) those hours now$/, "an agent given hours, as its page says it");
    assert.deepEqual(out.agentHours?.slice(2), ["It pays only between 09:00 and 18:00 on Mon Tue Wed Thu Fri, b", "1111100"], "an agent given hours on working days");
    assert.deepEqual(out.agCap, ["Limit for a single payment: must be empty or an amount greater than 0", "0.02", "Above this agent\u2019s own limit for a single payment", "Above your single-payment limit"], "an agent's own limit for a single payment");
    assert.deepEqual(out.agByEnd, [true, true, true], "the Agents list by whose time ends soonest: the one given an end first, all still there, the old order back without it");
    assert.deepEqual(out.agStop, ["Every agent can pay right now.", "outside its hours, pays again from HH:MM", true, true], "the Agents list showing only those that cannot pay now");
    assert.deepEqual(out.whyPaused, ["You paused all payments", "You paused all payments until WHEN", "This agent is paused", "This agent is paused until WHEN", "This agent\u2019s time ended at WHEN",
      "Outside this agent\u2019s hours: 09:00\u201318:00 on Mon Tue Wed Thu Fri", "Outside this agent\u2019s hours: 22:00\u201306:00", false], "a refusal with the code PAUSED, as the activity words it");
    assert.deepEqual(out.presets, ["1111100", "22:00-06:00", "1111111"], "working days and nights, one press each");
    assert.deepEqual(out.like, [true, true, '{"from":"00:00","to":"23:59"}', true], "another agent like this one: a bad name refused, then the same budget and the same hours");
    assert.deepEqual(out.likeAll, [true, true, true, true, true, true], "carried over: single payment, week, month, one seller a day, sellers, hours");
    assert.deepEqual(out.likeHalf, [true, "The agent \u201clike-half\u201d was created, but not all of its limits could be set: no answer. It is paused. Set the rest on its page, then resume it."], "an agent whose limits could not all be set is paused");
    assert.deepEqual(out.fwClock, [null, true, false], "the demo has no firewall clock; a firewall's word about the hours wins over the browser's clock");
    assert.match(out.viewer?.shown ?? "", /^(64 hex|demo-view-only-token)$/, "the view-only token as it was shown");
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.ok(out.screens.length >= 25, `only ${out.screens.length} screens were looked at`);
    assert.ok((out.agents ?? 0) >= 2 && (out.sellers ?? 0) >= 4, "not every agent and seller page was opened");
    assert.ok((out.changes ?? 0) >= 5, "the owner's actions did not reach the list of changes");
    assert.equal(out.refusedValue, "Most for a single payment must be a positive amount"); // the field as the page names it, not its config name
    sameSums(out);
    agentsFound(out);
    assert.match(out.oops ?? "", /^That did not go through\. the walk made this one fail\. Nothing was changed by it/, "what the owner is told when an action fails");
    assert.equal(out.oopsGone, true, "the bar that says an action failed could not be put away");
    ringsSeen(out, 150, t);
    limitsOfThen(out);
    csvAgrees(out);
    periodsAgree(out);
  } finally { server.close(); }
});

// What a new owner sees before any agent has asked for anything (test/fixtures/empty.js).
interface Empty { screens: string[]; findings: string[]; errors: string[]; pages: Array<{ name: string; cards: number; hints: number; words: number }>; threw?: string; focused?: number; faintestRing?: number; textsFitted?: number; tabStops?: number; skip?: string }
it("with JavaScript off: the landing page still says what the product is, and the console says what it needs", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = (await walk(browser, `${at}/index.html`, false, "noscript.js", false, false, true)) as unknown as Bare;
    const cons = (await walk(browser, `${at}/console/index.html`, false, "noscript.js", false, false, true)) as unknown as Bare;
    t.diagnostic(`landing without scripts: ${JSON.stringify(page)}`);
    t.diagnostic(`console without scripts: ${JSON.stringify(cons)}`);
    for (const [name, out] of [["the landing page", page], ["the console", cons]] as Array<[string, Bare]>) {
      assert.equal(out.threw, undefined, `${name}: the walk stopped`);
      assert.deepEqual(out.findings, [], `${name} with scripts off`);
      assert.deepEqual(out.dead, [], `${name} shows buttons that nothing can work`);
      assert.deepEqual(out.frames, [], `${name} shows a frame with nothing in it`);
      assert.deepEqual(out.unseen, [], `${name} has text that only a script would bring into view`);
      assert.deepEqual(out.empty, [], `${name} shows boxes with nothing in them`);
      assert.deepEqual(out.pictures.filter((x) => /not loaded/.test(x)), [], `${name}: pictures`);
    }
    // The landing page is still the whole pitch; the console, which is nothing without its script, says so and why.
    assert.ok(page.words >= 1500 && page.headings >= 10, `the landing page says little with scripts off: ${page.words} words, ${page.headings} headings`);
    assert.match(page.notes.join(" "), /JavaScript is switched off.*opened one by one/, "the landing page does not say what needs JavaScript");
    assert.match(cons.notes.join(" "), /needs JavaScript.*talks only to the firewall/i, "the console does not say what it needs");
  } finally { server.close(); }
});

it("the demo console with nothing in it: every page says something a new owner can use", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const out = (await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/console/index.html?still&empty`, false, "empty.js")) as unknown as Empty;
    t.diagnostic(`empty console: ${out.pages.map((p) => `${p.name} ${p.cards} cards, ${p.hints} hints, ${p.words} words`).join("; ")}`);
    assert.equal(out.threw, undefined, `the walk stopped after "${out.screens.at(-1)}": ${out.threw}`);
    assert.deepEqual(out.findings, [], "in the console with nothing in it");
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.ok(out.pages.length >= 8, `only ${out.pages.length} pages were opened`);
    for (const p of out.pages) assert.ok(p.words >= 12, `the page ${p.name} says ${p.words} words to an owner who has nothing yet`);
  } finally { server.close(); }
});

it("the demo console on the narrowest screen, 320 wide: the same walk, nothing reaches past the edge", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const out = await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/console/index.html?still`, 320);
    t.diagnostic(`demo console at 320 wide: ${out.screens.length} screens`);
    assert.equal(out.threw, undefined, `the walk stopped after "${out.screens.at(-1)}": ${out.threw}`);
    assert.equal(out.width, 320, "the browser did not take the width");
    assert.deepEqual(out.findings, [], "on the narrowest screen");
    fingerSized(out, 300, t);
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.ok(out.screens.length >= 25, `only ${out.screens.length} screens were looked at`);
  } finally { server.close(); }
});

it("the demo console of a busier firm on a phone-sized screen: the same walk, nothing reaches past the edge, the long tables add up", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const out = await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/console/index.html?still&many`, true);
    t.diagnostic(`demo console at 375 wide: ${out.screens.length} screens`);
    assert.equal(out.threw, undefined, `the walk stopped after "${out.screens.at(-1)}": ${out.threw}`);
    assert.equal(out.width, 375, "the browser did not take the phone's width");
    assert.deepEqual(out.findings, [], "on a phone-sized screen");
    fingerSized(out, 300, t);
    // This walk is of a busier firm (?many): more sellers than the report lists by name, so its table ends in a line for the rest.
    t.diagnostic(`demo console at 375 wide periods: ${JSON.stringify(out.periods)}`);
    assert.equal(out.periods?.[2]?.sellerRows, 16, "the report did not have more sellers than it lists by name");
    // Twelve agents: every one has a page, and the Overview's picture, which has three lanes, says how many the third stands for.
    assert.equal(out.agents, 12, `${out.agents} agent pages were opened; the landing page and the demo both say twelve`);
    assert.ok((out.sellers ?? 0) > 20, `${out.sellers} seller pages were opened; the landing page says over twenty`);
    assert.match(out.busier?.text ?? "", /two agents/, "the busier demo does not lead back to the small firm");
    assert.doesNotMatch(out.busier?.to ?? "many", /many/, "where the busier demo's link back leads");
    assert.ok(out.lanes?.includes("+10 more"), `the picture shows ${JSON.stringify(out.lanes)} and passes over the other agents in silence`);
    sameSums(out);
    agentsFound(out);
    assert.match(out.oops ?? "", /^That did not go through\. the walk made this one fail\. Nothing was changed by it/, "what the owner is told when an action fails");
    assert.equal(out.oopsGone, true, "the bar that says an action failed could not be put away");
    ringsSeen(out, 150, t);
    periodsAgree(out);
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.ok(out.screens.length >= 25, `only ${out.screens.length} screens were looked at`);
  } finally { server.close(); }
});

it("the demo console in the dark theme: the same walk, and every text stands out from what is behind it", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const out = await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/console/index.html?still&theme=dark`, false, "walk.js", false, true);
    assert.equal(out.calm, true, "the browser did not ask for less motion");
    t.diagnostic(`demo console in the dark theme: ${out.screens.length} screens, ${out.textsMeasured} texts measured, the faintest ${out.leastContrast} to 1`);
    assert.equal(out.threw, undefined, `the walk stopped after "${out.screens.at(-1)}": ${out.threw}`);
    assert.equal(out.theme, "dark", "the walk was not in the dark theme");
    assert.deepEqual(out.findings, [], "in the dark theme");
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.ok(out.screens.length >= 25, `only ${out.screens.length} screens were looked at`);
    assert.ok((out.textsMeasured ?? 0) > 2000, `only ${out.textsMeasured} texts were measured against their background`);
  } finally { server.close(); }
});

// "Print it or save it as a PDF to show someone else": the report as it is printed (test/fixtures/print.js), from the dark theme.
interface Sheet { pdf?: { pages: number; bytes: number }; cards?: unknown[]; height?: number; themeAfter?: string; coloursCompared?: number; findings: string[]; errors: string[]; periods: string[]; print?: boolean; theme?: string; width?: number; textsMeasured?: number; leastContrast?: number; threw?: string }
it("the report as it is printed and as a PDF: nothing of the screen is left, nothing runs off the sheet or is cut between sheets, every text can be read", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const server = serveDocs();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const out = (await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/console/index.html?still&many&theme=dark#report`, false, "print.js", true)) as unknown as Sheet;
    t.diagnostic(`printed report: ${out.periods.length} periods on a sheet ${out.width} wide, ${out.textsMeasured} texts measured, the faintest ${out.leastContrast} to 1`);
    assert.equal(out.threw, undefined, `the walk stopped: ${out.threw}`);
    assert.equal(out.print, true, "the page's print rules were not in force");
    assert.equal(out.theme, "dark", "the report was not printed from the dark theme");
    assert.equal(out.width, SHEET.width, "the page was not a sheet wide");
    // The PDF itself: as many sheets as the report is long, give or take what is kept whole at the foot of a sheet.
    const least = Math.ceil((out.height ?? 0) / SHEET.height);
    t.diagnostic(`the PDF: ${out.pdf?.pages} sheets, ${out.pdf?.bytes} bytes; the report is ${out.height} tall on sheets of ${SHEET.height}; ${out.cards?.length} cards, ${out.coloursCompared} marks compared between the themes`);
    assert.ok((out.pdf?.bytes ?? 0) > 50_000, `the PDF is ${out.pdf?.bytes} bytes`);
    assert.ok((out.pdf?.pages ?? 0) >= least && (out.pdf?.pages ?? 0) <= least + 1, `the PDF has ${out.pdf?.pages} sheets for a report ${out.height} tall: ${least} would hold it`);
    assert.equal(out.themeAfter, "light", "the report was not also laid out from the light theme");
    assert.ok((out.coloursCompared ?? 0) > 500 && (out.cards?.length ?? 0) >= 10, "the sheets were not looked at whole");
    assert.deepEqual(out.findings, [], "on the printed report");
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.equal(out.periods.length, 3, "not every period was printed");
    assert.ok((out.textsMeasured ?? 0) > 300, `only ${out.textsMeasured} texts were measured against the paper`);
  } finally { server.close(); }
});

// The tour's pictures on the landing page are taken by scripts/shots.mjs, which keeps with each one a print of what its page
// said (times and dates left out). A page that says something else now has a picture that is behind it.
it("the tour's pictures are of the console as it is built now", async (t) => {
  if (browserOr(t) === null) return;
  const run = spawn(process.execPath, ["scripts/shots.mjs", "--check"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  run.stdout.on("data", (c) => { said += String(c); });
  run.stderr.on("data", (c) => { said += String(c); });
  const code = await new Promise<number | null>((r) => run.on("exit", r));
  t.diagnostic(said.trim().split("\n")[0] ?? "");
  assert.equal(code, 0, said.trim());
});

// The landing page, as a visitor meets it: every link, picture and button (test/fixtures/landing.js).
interface Bare { words: number; notes: string[]; headings: number; unseen: string[]; dead: string[]; pictures: string[]; empty: string[]; frames: string[]; findings: string[]; errors: string[]; threw?: string }
interface Landing { rules?: string; tourBytes?: number; tourPicture?: string; weight?: { total: number; files: number; heaviest: string[] }; head?: { title: string; description: string; image: string; imageSize?: string; icon: string }; calm?: boolean; motionsSeen?: number; tabStops?: number; skip?: string; targets?: number; smallestTarget?: number; textsFitted?: number; sample?: { text: string; to: string } | null; focused?: number; faintestRing?: number; busier?: string; textsMeasured?: number; leastContrast?: number; findings: string[]; errors: string[]; repoPaths: string[]; pressed: number; pictures: number; links: number; parts?: number; width?: number; threw?: string }
// 320 wide is the smallest phone, and a desktop window zoomed to four times its size.
for (const phone of [false, true, 320] as const) {
  it(`the landing page${phone === 320 ? " on the narrowest screen" : phone ? " on a phone-sized screen" : ""}: links lead somewhere, pictures load, buttons work, nothing is broken`, async (t) => {
    const browser = browserOr(t);
    if (browser === null) return;
    const server = serveDocs();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      // The test stands in for the testnet node behind "Check these transactions on chain now": the page's question has to get
      // past the page's own rules to reach it, and nothing leaves this machine. The first time the button is pressed every
      // receipt matches the recording; the second time one names another seller and one question gets no answer.
      const rec: { payer: string; payee: string; lines: Array<{ tx?: string | null; usd6: string }> } = (() => { const w: any = {}; new Function("window", fs.readFileSync(path.join(ROOT, "docs", "run", "data.js"), "utf8"))(w); return w.ASFRun; })();
      const paid = rec.lines.filter((l) => l.tx);
      const topic = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();
      const receipt = (payee: string, usd6: string) => ({ status: "0x1", blockNumber: "0x1e8480", logs: [{ topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", topic(rec.payer), topic(payee)], data: "0x" + BigInt(usd6).toString(16).padStart(64, "0") }] });
      const questions: string[] = [];
      const node = (q: any): unknown => {
        const round = Math.floor(questions.length / paid.length), i = paid.findIndex((l) => l.tx === q?.params?.[0]);
        questions.push(String(q?.method));
        if (q?.method !== "eth_getTransactionReceipt" || i < 0) return { jsonrpc: "2.0", id: q?.id ?? null, error: { code: -32601, message: "not a question this page asks" } };
        if (round > 0 && i === 1) return null;
        return { jsonrpc: "2.0", id: q.id, result: receipt(round > 0 && i === 0 ? "0x000000000000000000000000000000000000dEaD" : rec.payee, paid[i]!.usd6) };
      };
      const out = (await walk(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`, phone, "landing.js", false, phone === 320, false, {}, node)) as unknown as Landing & { chainBefore?: string[]; chain1?: { button: string; lines: string[] }; chain2?: { button: string; lines: string[] } };
      assert.ok(paid.length >= 3, "the recording has fewer than three settled payments");
      assert.deepEqual(out.chainBefore, paid.map(() => "not checked yet"), "the transactions before anyone asked");
      assert.deepEqual(questions, [...paid, ...paid].map(() => "eth_getTransactionReceipt"), "what the page asked the testnet node");
      assert.equal(out.chain1?.button, `✓ ${paid.length} of ${paid.length} confirmed on chain just now · check again`, "the button after receipts that match");
      assert.deepEqual(out.chain1?.lines, paid.map((l) => `✓ block 2,000,000 · ${(Number(l.usd6) / 1e6).toFixed(2)} USDC from the firewall's wallet to the seller`), "what each matching receipt is told as");
      assert.equal(out.chain2?.button, "Check again", "the button after a receipt that does not match");
      assert.deepEqual(out.chain2?.lines.slice(0, 2), ["receipt does not match — open the link", "public RPC did not answer — open the link instead"], "a receipt naming another seller, and a question left unanswered");
      assert.ok(out.chain2!.lines.slice(2).every((l) => l.startsWith("✓ block ")), "the other receipts the second time");
      if (phone === 320) assert.equal(out.calm, true, "the browser did not ask for less motion");
      t.diagnostic(`landing page${phone ? ` at ${phone === true ? 375 : phone} wide` : ""}: ${out.links} links, ${out.pictures} pictures, ${out.pressed} buttons pressed, ${out.parts} parts, ${out.textsMeasured} texts measured, the faintest ${out.leastContrast} to 1`);
      assert.equal(out.threw, undefined, `the walk stopped: ${out.threw}`);
      assert.deepEqual(out.findings, [], "broken on the landing page");
      if (phone) assert.equal(out.width, phone === true ? 375 : phone, "the page is wider than the screen");
      assert.deepEqual(out.errors, [], "script or loading errors on the landing page");
      // A link into the repository must name something that is in it.
      for (const rel of out.repoPaths) assert.ok(fs.existsSync(path.join(ROOT, decodeURIComponent(rel))), `the page links to ${rel}, which is not in the repository`);
      assert.match(out.busier ?? "", /twelve agents and over twenty sellers/, "the landing page does not lead to the busier demo");
      ringsSeen(out, 15, t);
      t.diagnostic(`before a visitor scrolls: ${JSON.stringify(out.weight)}; the tour's pictures: ${Math.round((out.tourBytes ?? 0) / 1024)} KB, ${out.tourPicture}`);
      // The page runs no script written into it and talks to nobody but itself and the one testnet node it names.
      assert.match(out.rules ?? "", /^default-src 'none'; script-src 'self'; .*connect-src 'self' https:\/\/sepolia\.base\.org;/, "the landing page does not say what it may do");
      // Measured at 145 KB in 9 files. The tour's pictures alone are 2 MB: fetched with the page, they would be paid for
      // by everyone who never scrolls that far. Twice the measured weight leaves room to write, not room for a picture.
      assert.ok(out.weight && out.weight.total > 50_000, `the weight of the page was not measured: ${JSON.stringify(out.weight)}`);
      assert.ok(out.weight.total <= 300_000, `the landing page fetches ${Math.round(out.weight.total / 1024)} KB before a visitor scrolls (300 KB is the most): ${out.weight.heaviest.join(", ")}`);
      assert.equal(out.head?.imageSize, "1200x630", "the picture a link to the page is shown with");
      if (phone) fingerSized(out, 40, t);
      // The report to take away: the page says how many pages it has, and the file has that many.
      const sample = fs.readFileSync(path.join(ROOT, "docs", out.sample?.to ?? ""));
      assert.equal(sample.subarray(0, 5).toString("latin1"), "%PDF-", "the sample report is not a PDF");
      assert.equal(out.sample?.text, `The demo's last 30 days as a PDF, ${sheetsOf(sample)} pages`, "what the landing page says of the sample report");
      assert.ok(out.links >= 15 && out.pressed >= 14 && out.pictures >= 2 && (out.parts ?? 0) >= 10, "the walk did not reach the whole page");
      assert.ok((out.textsMeasured ?? 0) > 500, `only ${out.textsMeasured} texts were measured against their background`);
    } finally { server.close(); }
  });
}

/** A port nothing listens on, and `count` free ports in a row after `from`. */
const freePort = () => new Promise<number>((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
const isFree = (port: number) => new Promise<boolean>((r) => { const s = net.createServer(); s.once("error", () => r(false)); s.listen(port, "127.0.0.1", () => s.close(() => r(true))); });
async function freeRun(count: number): Promise<number> {
  for (let base = 21000 + (process.pid % 4000) * 8; base < 60000; base += 16) {
    let ok = true;
    for (let i = 0; i < count && ok; i++) ok = await isFree(base + i);
    if (ok) return base;
  }
  throw new Error("no run of free ports");
}

it("the real console of a practice firewall, walked the same way, shows the owner no programming slip", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  // `npm start -- --practice` with its settings, keys and ports all its own: nothing of the developer's is read or changed.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asf-walk-fw-"));
  const port = await freePort(), practice = await freeRun(8);
  const fw = spawn(process.execPath, ["src/start.ts", "--practice", "--no-open"], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ASF_DIR: dir, ASF_KEY_DIR: path.join(dir, "keys"), ASF_PORT: String(port), ASF_PRACTICE_PORT: String(practice) },
  });
  let said = "";
  fw.stdout.on("data", (c) => { said += String(c); });
  fw.stderr.on("data", (c) => { said += String(c); });
  let gone = false;
  fw.on("exit", () => { gone = true; });
  try {
    // The first run ends by letting a demo agent buy a few things, so the console is not empty. A guard, not a time limit.
    for (let i = 0; i < 2400 && !gone && !/Demo agent finished\.|Practice seller did not start|Practice run skipped/.test(said); i++) await sleep(50);
    assert.match(said, /Demo agent finished\./, `the practice firewall did not come up:\n${said.slice(-1500)}`);
    const token = fs.readFileSync(path.join(dir, "admin.token"), "utf8").trim();
    const out = await walk(browser, `http://127.0.0.1:${port}/app#k=${token}`);
    t.diagnostic(`real console: ${out.screens.length} screens, ${out.agents} agent pages, ${out.sellers} seller pages, ${out.changes} changes listed; a refused value read "${out.refusedValue}"`);
    assert.equal(out.demo, false);
    assert.equal(out.threw, undefined, `the walk stopped after "${out.screens.at(-1)}": ${out.threw}`);
    assert.deepEqual(out.findings, [], "text that no owner should see");
    assert.deepEqual(out.pauseEnd, ["Nothing is signed for any agent. Payments resume by themselves at", "Nothing is signed for any agent until you resume."], "the stop switch with an end, as the owner reads it");
    assert.deepEqual(out.pauseTold, ["REFUSED PAUSED: payments are paused by the owner until T", true], "what an agent is told during a pause with an end");
    assert.deepEqual({ ...out.viewer, shown: "" }, { shown: "", heading: "Token for “view only”", says: "A view-only token has been in use since", buttons: ["Replace it", "Take it away"] }, "the card for the view-only token");
    assert.deepEqual(out.backup, { diff: "1 SETTING WOULD CHANGE SETTING NOW FROM THE FILE WHO \u00b7 hours any hour 00:00\u201323:59 Restore these Cancel", hours: { from: "00:00", to: "23:59" } }, "a restore brings an agent's hours back");
    assert.equal(out.forAWeek, "active, with an end", "an agent created for one week, in the Agents list");
    assert.deepEqual(out.stopped, { card: "CANNOT PAY RIGHT NOW 1 AGENT WHO Paused, resumes at X Nothing is", row: true, gone: true, ended: true, day: true }, "an agent that cannot pay, on the first page and in the Agents list; resumed and given a day from there");
    assert.deepEqual(out.soon, ["TIME ENDS WITHIN A DAY 1 AGENT WHO May pay until X One more day After that not", 86400000], "an agent whose time ends within a day, on the first page; given a day more from there");
    assert.deepEqual(out.agentEnd, ["This agent may pay until you pause or revoke it. Gi", "This agent may pay until X. After that nothing is signed for", "kept"], "an agent given an end, as its page says it");
    assert.equal(out.agentHours?.[0], "It may pay at any hour of the day. Gi", "an agent without hours, as its page says it");
    assert.match(out.agentHours?.[1] ?? "", /^It pays only between 09:00 and 18:00, by the clock of the machine the firewall runs on\. It is (inside|outside) those hours now$/, "an agent given hours, as its page says it");
    assert.deepEqual(out.agentHours?.slice(2), ["It pays only between 09:00 and 18:00 on Mon Tue Wed Thu Fri, b", "1111100"], "an agent given hours on working days");
    assert.deepEqual(out.agCap, ["Limit for a single payment: must be empty or an amount greater than 0", "0.02", "Above this agent\u2019s own limit for a single payment", "Above your single-payment limit"], "an agent's own limit for a single payment");
    assert.ok(out.agByEnd === "one agent" || JSON.stringify(out.agByEnd) === "[true,true,true]", `the Agents list by whose time ends soonest: ${JSON.stringify(out.agByEnd)}`);
    assert.deepEqual(out.agStop, ["Every agent can pay right now.", "outside its hours, pays again from HH:MM", true, true], "the Agents list showing only those that cannot pay now");
    assert.deepEqual(out.whyPaused, ["You paused all payments", "You paused all payments until WHEN", "This agent is paused", "This agent is paused until WHEN", "This agent\u2019s time ended at WHEN",
      "Outside this agent\u2019s hours: 09:00\u201318:00 on Mon Tue Wed Thu Fri", "Outside this agent\u2019s hours: 22:00\u201306:00", false], "a refusal with the code PAUSED, as the activity words it");
    assert.deepEqual(out.presets, ["1111100", "22:00-06:00", "1111111"], "working days and nights, one press each");
    assert.deepEqual(out.like, [true, true, '{"from":"00:00","to":"23:59"}', true], "another agent like this one: a bad name refused, then the same budget and the same hours");
    assert.deepEqual(out.likeAll, [true, true, true, true, true, true], "carried over: single payment, week, month, one seller a day, sellers, hours");
    assert.deepEqual(out.likeHalf, [true, "The agent \u201clike-half\u201d was created, but not all of its limits could be set: no answer. It is paused. Set the rest on its page, then resume it."], "an agent whose limits could not all be set is paused");
    assert.deepEqual(out.fwClock, ["The firewall's clock says HH:MM (ZONE).", true, false], "the firewall's clock on an agent's page, and its word about the hours");
    assert.match(out.viewer?.shown ?? "", /^(64 hex|demo-view-only-token)$/, "the view-only token as it was shown");
    assert.deepEqual(out.errors, [], "script errors in the console");
    assert.ok(out.screens.length >= 22, `only ${out.screens.length} screens were looked at`);
    assert.ok((out.agents ?? 0) >= 1 && (out.sellers ?? 0) >= 3, "not every agent and seller page was opened");
    assert.ok((out.changes ?? 0) >= 5, "the owner's actions did not reach the list of changes");
    assert.ok(out.refusedValue && !/_usd|\bnull\b/.test(out.refusedValue), `a refused value was told in the firewall's inside words: ${out.refusedValue}`);
    t.diagnostic(`real console sums, steady after ${out.sumReadings} readings: ${JSON.stringify(out.sums)}`);
    t.diagnostic(`real console periods: ${JSON.stringify(out.periods)}`);
    sameSums(out);
    agentsFound(out);
    assert.match(out.oops ?? "", /^That did not go through\. the walk made this one fail\. Nothing was changed by it/, "what the owner is told when an action fails");
    assert.equal(out.oopsGone, true, "the bar that says an action failed could not be put away");
    // The firewall went quiet while the console was open: the owner is told the numbers are old and from when, and told no longer once it is back.
    assert.match(out.lost ?? "", /^The firewall is not answering\. Last heard from at \d.*as it was then.*no agent can pay through it/, "what the owner is told when the firewall goes quiet");
    assert.equal(out.lostGone, true, "the bar stayed after the firewall answered again");
    // The token stopped being accepted while the console was open: nothing of the old screen stays, and the owner is told why.
    assert.match(out.shutOut ?? "", /no longer accepts the token this page was opened with.*put away.*admin\.token/, "what the owner is told when the token stops being accepted");
    assert.deepEqual(out.shutOutLeft, { nav: false, token: "forgotten", pause: false }, "what is left of the console once the token is refused");
    assert.deepEqual(out.looking, { bar: "You are looking only. This browser holds the view-only token. Every ", stop: false, card: false, offered: [true, true, 0], pages: 8, refused: "can look and change nothing: sign in with the admin token to change this", changed: false }, "the console as someone with the view-only token sees it");
    assert.deepEqual(out.idle, { says: "After 15 minutes", early: false, said: "This page signed itself out: nobody had touched it for 15 minutes, and th", token: "forgotten", back: true }, "a console left open signs itself out when told to, and not before or again");
    assert.match(out.hung ?? "", /^The firewall is not answering\./, "what the owner is told when the firewall takes questions and never answers");
    assert.equal(out.hungGone, true, "the bar stayed after the firewall answered in time again");
    // Slow and not gone: said quietly, with how long, and no alarm.
    assert.match(out.slow?.said ?? "", /^The firewall is answering slowly: its last answer took [2-5] seconds\. What this page shows is right/, "what the owner is told when the firewall answers slowly");
    assert.deepEqual({ alarm: out.slow?.alarm, nav: out.slow?.nav, role: out.slow?.role }, { alarm: false, nav: true, role: "status" }, "a slow firewall was treated as one that is gone");
    assert.equal(out.slowGone, true, "the note stayed after the answers were quick again");
    // Signing out leaves nothing behind in the browser, and the token pasted again opens the console.
    assert.deepEqual(out.signedOut, { said: "You signed out: this browser no longer holds the admin token", nav: false, token: "forgotten", button: false, stayed: true }, "what signing out leaves");
    assert.equal(out.signedIn, true, "the token pasted after signing out did not open the console");
    assert.equal(out.lostAlone, true, "a request of the page's own that failed meanwhile put up a second bar");
    // The firewall's older, read-only page under the rules the server now sends with it: nothing it does is stopped by them.
    const dash = (await walk(browser, `http://127.0.0.1:${port}/`, false, "dashboard.js")) as unknown as { stopped: string[]; words: number; rows: number; asked: string[]; errors: string[]; findings: string[] };
    t.diagnostic(`dashboard: ${JSON.stringify(dash)}`);
    assert.deepEqual(dash.stopped, [], "the dashboard's own rules stopped something it does");
    assert.deepEqual(dash.errors, [], "script errors in the dashboard");
    assert.ok(dash.asked.includes("/api/log") && dash.words > 20, `the dashboard did not fill: ${JSON.stringify(dash)}`);
    ringsSeen(out, 150, t);
    limitsOfThen(out);
    csvAgrees(out);
    periodsAgree(out);
  } finally {
    fw.kill("SIGINT");
    for (let i = 0; i < 200 && !gone; i++) await sleep(50);
    if (!gone) fw.kill("SIGKILL");
    for (let i = 0; i < 40; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(100); } }
  }
});

it("the firewall stopped and started again with a new admin token, under a console that stays open: the owner is told each time, the old token opens nothing, the new one does", async (t) => {
  const browser = browserOr(t);
  if (browser === null) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asf-walk-restart-"));
  const port = await freePort();
  let fw: ReturnType<typeof spawn> | null = null, said = "";
  const start = async (...more: string[]): Promise<void> => {
    let gone = false;
    const p = spawn(process.execPath, ["src/start.ts", "--no-open", ...more], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ASF_DIR: dir, ASF_KEY_DIR: path.join(dir, "keys"), ASF_PORT: String(port) } });
    p.stdout!.on("data", (c) => { said += String(c); });
    p.stderr!.on("data", (c) => { said += String(c); });
    p.on("exit", () => { gone = true; });
    fw = p;
    // A guard, not a time limit: the firewall answers its own page once it is up.
    for (let i = 0; i < 2400 && !gone; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/app`)).ok) return; } catch { /* not up yet */ } await sleep(50); }
    throw new Error(`the firewall did not come up:\n${said.slice(-1500)}`);
  };
  const stop = async (): Promise<void> => {
    const p = fw; fw = null;
    if (p === null || p.exitCode !== null) return;
    const left = new Promise<void>((r) => p.on("exit", () => r()));
    p.kill("SIGINT");
    await Promise.race([left, sleep(10_000).then(() => { p.kill("SIGKILL"); return left; })]);
  };
  const token = () => fs.readFileSync(path.join(dir, "admin.token"), "utf8").trim();
  try {
    await start();
    const first = token();
    let second = "";
    const out = (await walk(browser, `http://127.0.0.1:${port}/app#k=${first}`, false, "restart.js", false, false, false, {
      "stop the firewall": async () => { await stop(); return "stopped"; },
      "start the firewall with a new token": async () => { await start("--new-token"); second = token(); return second; },
      "say the token in the file": async () => token(),
    })) as unknown as { threw?: string; errors: string[]; findings: string[]; stopped?: string; lost?: string; keptWhileLost?: boolean; shutOut?: string; left?: unknown; oldRefused?: string; oldKept?: boolean; opened?: unknown; wrong?: string; wrongSeen?: boolean; wrongStaysSeen?: boolean; replaceAsk?: string; replaced?: string; replacedElsewhere?: string; afterElsewhere?: unknown; tokenAge?: string | null; tokenAgeAfter?: string | null; replacedHolds?: unknown; afterReplace?: unknown };
    assert.equal(out.threw, undefined, `the walk stopped: ${out.threw}`);
    assert.equal(out.stopped, "stopped");
    assert.ok(second !== "" && second !== first, "the firewall came back with the token it had");
    assert.match(said, /A new admin token was written to .*admin\.token\. The old one is no longer accepted/, "what the owner is told at the start");
    t.diagnostic(`restart under an open console: "${out.lost?.slice(0, 70)}…" then "${out.shutOut?.slice(0, 70)}…"`);
    assert.match(out.lost ?? "", /^The firewall is not answering\. Last heard from at \d.*no agent can pay through it/, "what the owner is told while the firewall is stopped");
    assert.equal(out.keptWhileLost, true, "the console was put away while the firewall was only stopped");
    assert.match(out.shutOut ?? "", /no longer accepts the token this page was opened with.*put away.*admin\.token/, "what the owner is told once the firewall is back with another token");
    assert.deepEqual(out.left, { nav: false, token: "forgotten", bar: false, pause: false, out: false }, "what is left of the console once the token is refused");
    assert.match(out.oldRefused ?? "", /^That token was not accepted\./, "what the owner is told when the old token is pasted again");
    assert.deepEqual(out.opened, { nav: true, bar: false, box: false, oops: false }, "the console after the new token was pasted");
    // The old console's last questions and the old token pasted again: the firewall counted them, and the owner is told.
    const tries = /^A wrong admin token was tried once\. Counted since \d.* today, last at \d/.test(out.wrong ?? "") ? 1 : Number(/^A wrong admin token was tried (\d+) times\. Counted since \d.* today, last at \d/.exec(out.wrong ?? "")?.[1] ?? 0);
    assert.ok(tries >= 1 && tries <= 4, `what the owner is told about the wrong tokens: ${out.wrong}`);
    t.diagnostic(`after the restart the first page says: "${out.wrong?.slice(0, 120)}…"`);
    assert.deepEqual([out.wrongSeen, out.wrongStaysSeen], [true, true], "the note about wrong tokens could not be put away, or came back by itself");
    // How long the token has been in use: said before it is replaced and after.
    for (const [when, text] of [["before", out.tokenAge], ["after", out.tokenAgeAfter]]) assert.match(text ?? "", /^This token has been in use since \d.* today\.$/, `how long the token has been in use, ${when} it was replaced`);
    // The token replaced from the page: asked twice, done, and the page that did it stays in.
    assert.match(out.replaceAsk ?? "", /Replace it now.*Keep the token.*Every other open console will be signed out\.$/, "what the second press says before anything is done");
    assert.match(out.replaced ?? "", /^Replaced\. This page goes on with the new token\. Every other open console is put away .* the one line in .*admin\.token\.$/, "what the owner is told once the token is replaced");
    assert.deepEqual(out.replacedHolds, { other: true, shown: false, sameAsFile: true }, "the token the page holds after replacing it");
    assert.deepEqual(out.afterReplace, { nav: true, box: false, bar: false, guesses: false }, "the page that replaced the token, a few refreshes later");
    assert.notEqual(token(), second, "the token file still holds the token from before");
    assert.match(out.replacedElsewhere ?? "", /^The admin token was replaced at \d.*from a console of this firewall\. This page still held the one before it.*put away\. If it was you, paste the new one.*admin\.token.*If it was not you, someone else holds a token to your firewall: sign in, look at Changes, and replace the token again\.$/, "what a console is told when another one replaced the token");
    assert.deepEqual(out.afterElsewhere, { nav: true, guesses: false }, "the console after the token another console made was pasted");
    assert.deepEqual(out.findings, [], "text that no owner should see");
    assert.deepEqual(out.errors, [], "script errors in the console");
  } finally {
    await stop();
    for (let i = 0; i < 40; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(100); } }
  }
});
});
