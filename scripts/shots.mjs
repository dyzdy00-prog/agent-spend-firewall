// Takes the pictures of the landing page's tour again, from the demo console as it is built now (docs/console/index.html?tour).
//   node scripts/shots.mjs            writes docs/shots/*.jpg and docs/sample-report.pdf
//   node scripts/shots.mjs <folder>   writes them elsewhere, to look before replacing
//   node scripts/shots.mjs --check    takes nothing; fails when a page says something other than when its picture was taken
// With each picture goes a print of what its page said (docs/shots/shots.json), times and dates left out: scripts/shot-print.js.
// Needs Chrome or Chromium (CHROME_BIN names one). The demo's history is counted back from the moment the page opens,
// so the times in the pictures differ from run to run; the amounts do not.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTH = 1180, SCALE = 2; // 2360 pixels wide, as the page's <img> says
const PRINT = fs.readFileSync(path.join(ROOT, "scripts", "shot-print.js"), "utf8");

/** A picture: the page of the console, how tall the picture is (in the page's own pixels), and what to press first. */
export const SHOTS = [
  { name: "overview", hash: "overview", height: 1010 },
  { name: "approvals", hash: "approvals", height: 560 },
  { name: "agents", hash: "agents", height: 700 },
  { name: "rules", hash: "rules", height: 1400 },
  { name: "sellers", hash: "sellers", height: 900 },
  { name: "watch", hash: "agents", height: 1250, press: "#watches tr.clk", then: "main .crumb" },
  { name: "report", hash: "report", height: 1010, then: "#repWhy" },
  // The picture a link to the landing page is shown with when it is passed on: 1200 by 630, what the previews ask for.
  { name: "share", hash: "report", width: 1000, height: 525, scale: 1.2, then: "#repWhy" },
];

/** The report as a PDF, next to the landing page. */
export const SAMPLE = "sample-report.pdf";
/** How many sheets a PDF made by the browser has. */
export const pagesOf = (bytes) => (bytes.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) || []).length;

function findBrowser() {
  const named = process.env.CHROME_BIN;
  if (named && fs.existsSync(named)) return named;
  for (const p of ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]) if (fs.existsSync(p)) return p;
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try { const p = execFileSync("which", [name], { encoding: "utf8" }).trim(); if (p) return p; } catch { /* not installed */ }
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".css": "text/css" };

async function main() {
  const check = process.argv[2] === "--check";
  const outDir = path.resolve((!check && process.argv[2]) || path.join(ROOT, "docs", "shots"));
  const prints = {};
  // ASF_SHOTS_CLOCK_H moves the page's clock by that many hours: for seeing that the print does not depend on the time of day.
  const shift = Number(process.env.ASF_SHOTS_CLOCK_H || 0);
  const browser = findBrowser();
  if (!browser) { console.error("no Chrome or Chromium found (set CHROME_BIN)"); process.exit(1); }
  fs.mkdirSync(outDir, { recursive: true });
  const docs = path.join(ROOT, "docs");
  const server = http.createServer((req, res) => {
    const file = path.normalize(path.join(docs, decodeURIComponent((req.url || "/").split("?")[0])));
    if (!file.startsWith(docs + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/console/index.html?tour`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "asf-shots-"));
  const chrome = spawn(browser, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  try {
    let port = 0;
    for (let i = 0; i < 1200 && !port; i++) { await sleep(50); try { port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch { /* not written yet */ } }
    if (!port) throw new Error("the browser did not start");
    let wsUrl = "";
    for (let i = 0; i < 400 && !wsUrl; i++) {
      try { wsUrl = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page") || {}).webSocketDebuggerUrl || ""; } catch { /* not listening yet */ }
      if (!wsUrl) await sleep(50);
    }
    if (!wsUrl) throw new Error("the browser has no page");
    const ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.onopen = () => r(); ws.onerror = () => j(new Error("cannot reach the browser")); });
    let n = 0, loaded = null;
    const waiting = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data));
      if (msg.method === "Page.loadEventFired" && loaded) { loaded(); loaded = null; }
      if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    };
    const cdp = (method, params = {}) => new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
    const page = async (expression) => { const a = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (a.result && a.result.exceptionDetails) throw new Error(JSON.stringify(a.result.exceptionDetails).slice(0, 300)); return a.result.result.value; };
    // Waits for something to be on the page. The limit is a guard against hanging, not a statement about speed.
    const need = async (selector) => { for (let i = 0; i < 400; i++) { if (await page(`!!document.querySelector(${JSON.stringify(selector)})`)) return; await sleep(50); } throw new Error("never appeared: " + selector); };
    await cdp("Page.enable");
    if (shift) await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(function () { var d = ${shift} * 3600000, R = Date; function D() { if (!(this instanceof D)) return new R(R.now() + d).toString(); return arguments.length ? new R(...arguments) : new R(R.now() + d); } D.now = function () { return R.now() + d; }; D.parse = R.parse; D.UTC = R.UTC; D.prototype = R.prototype; window.Date = D; })();` });
    for (const s of SHOTS) {
      const width = s.width || WIDTH, scale = s.scale || SCALE;
      await cdp("Emulation.setDeviceMetricsOverride", { width, height: s.height, deviceScaleFactor: scale, mobile: false });
      // A fresh page each time: about:blank first, so a change of the part after # is a new load and not a jump within the page.
      let onLoad = new Promise((r) => { loaded = r; });
      await cdp("Page.navigate", { url: "about:blank" }); await onLoad;
      onLoad = new Promise((r) => { loaded = r; });
      await cdp("Page.navigate", { url: `${base}#${s.hash}` }); await onLoad;
      await need("main h1");
      if (s.press) { await need(s.press); await page(`document.querySelector(${JSON.stringify(s.press)}).click()`); }
      if (s.then) await need(s.then);
      await page("document.fonts.ready.then(function () { window.scrollTo(0, 0); return true; })");
      await sleep(700); // the charts draw themselves in
      const slips = await page("(document.body.innerText.match(/\\b(undefined|NaN|null)\\b|\\[object Object\\]|Invalid Date/gi) || []).join(', ')");
      if (slips) throw new Error(`${s.name}: the page shows ${slips}`);
      // What the page says, without the times: kept next to the pictures, so a test can tell when a picture has fallen behind.
      const said = await page(PRINT);
      prints[s.name] = crypto.createHash("sha256").update(said).digest("hex").slice(0, 16);
      if (process.env.ASF_SHOTS_SAY) fs.writeFileSync(path.join(process.env.ASF_SHOTS_SAY, s.name + ".txt"), said + "\n");
      if (check) continue;
      const shot = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 84, clip: { x: 0, y: 0, width, height: s.height, scale: 1 } });
      const file = path.join(outDir, s.name + ".jpg");
      fs.writeFileSync(file, Buffer.from(shot.result.data, "base64"));
      // The tour's pictures at half the size as well, for every screen that would only shrink the full one.
      if (!s.width) {
        const half = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 84, clip: { x: 0, y: 0, width, height: s.height, scale: 0.5 } });
        fs.mkdirSync(path.join(outDir, "small"), { recursive: true });
        fs.writeFileSync(path.join(outDir, "small", s.name + ".jpg"), Buffer.from(half.result.data, "base64"));
      }
      console.log(`${s.name}.jpg  ${width * scale}x${s.height * scale}  ${Math.round(fs.statSync(file).size / 1024)} KB${s.width ? "" : ", small " + Math.round(fs.statSync(path.join(outDir, "small", s.name + ".jpg")).size / 1024) + " KB"}  “${await page("document.querySelector('main h1').innerText")}”`);
    }
    // The report a visitor can take away: the busier demo's last 30 days, as the PDF the Print button makes.
    {
      await cdp("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 1000, deviceScaleFactor: 1, mobile: false });
      let onLoad = new Promise((r) => { loaded = r; });
      await cdp("Page.navigate", { url: "about:blank" }); await onLoad;
      onLoad = new Promise((r) => { loaded = r; });
      await cdp("Page.navigate", { url: base.replace("?tour", "?still&many") + "#report" }); await onLoad;
      await need("#repWhy");
      await page("document.querySelectorAll('.chips .chip')[2].click()");
      await sleep(700);
      await need("#repWhy");
      await page("document.fonts.ready.then(function () { return true; })");
      prints[SAMPLE] = crypto.createHash("sha256").update(await page(PRINT)).digest("hex").slice(0, 16);
      if (!check) {
        const made = await cdp("Page.printToPDF", { printBackground: true, paperWidth: 8.27, paperHeight: 11.69, preferCSSPageSize: true });
        const bytes = Buffer.from(made.result.data, "base64");
        const file = path.join(outDir === path.join(ROOT, "docs", "shots") ? path.join(ROOT, "docs") : outDir, SAMPLE);
        fs.writeFileSync(file, bytes);
        console.log(`${SAMPLE}  ${pagesOf(bytes)} sheets  ${Math.round(bytes.length / 1024)} KB`);
      }
    }
    ws.close();
    const kept = path.join(ROOT, "docs", "shots", "shots.json");
    if (!check) { fs.writeFileSync(path.join(outDir, "shots.json"), JSON.stringify(prints, null, 1) + "\n"); return; }
    const was = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, "utf8")) : {};
    const stale = SHOTS.map((s) => s.name).filter((name) => was[name] !== prints[name]);
    if (was[SAMPLE] !== prints[SAMPLE]) { console.error(`sample report: docs/${SAMPLE} is of a report that says something else now.\n  Make it again with: node scripts/shots.mjs`); process.exitCode = 1; }
    if (stale.length) {
      console.error(`tour pictures: ${stale.map((x) => x + ".jpg").join(", ")} ${stale.length > 1 ? "are" : "is"} of a page that says something else now.\n  Take them again with: node scripts/shots.mjs`);
      process.exitCode = 1;
    } else console.log(`tour pictures: all ${SHOTS.length} are of the console as it is built now`);
  } finally {
    chrome.kill(); server.close();
    for (let i = 0; i < 40; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(100); } }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
