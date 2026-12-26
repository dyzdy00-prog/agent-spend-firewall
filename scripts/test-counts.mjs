// Keeps the two tables of test counts honest: the one on the landing page (docs/index.html) and the one in the README.
//   node scripts/test-counts.mjs --check   fails when a table disagrees with the last `npm test` (npm test runs this itself)
//   node scripts/test-counts.mjs --write   brings both tables up to date
// The counts come from .test-counts.json, written by scripts/count-reporter.mjs during `npm test`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTH = 40; // the landing page's table is plain text, numbers flush right at this column

/** What the tests cover, as both tables name it. Every test file belongs to exactly one line. */
export const GROUPS = [
  { page: "the rule engine", files: ["policy.test.ts"] },
  { page: "reading the bytes to be signed", files: ["evm.test.ts", "svm.test.ts", "svm-v1.test.ts"] },
  { page: "the firewall and its owner's API", files: ["firewall.test.ts", "firewall-svm.test.ts", "console.test.ts"] },
  { page: "the guard on internal addresses", files: ["netguard.test.ts"] },
  { page: "the state it keeps, keys, set-up", files: ["store.test.ts", "keys-signers.test.ts", "setup.test.ts"] },
  { page: "alerts and the public catalogs", files: ["notify.test.ts", "catalog.test.ts"] },
  { page: "the three ready-made agents", files: ["researcher.test.ts", "shopper.test.ts", "watcher.test.ts", "reader.test.ts"] },
  { page: "the tools an agent is given (MCP)", files: ["mcp.test.ts"] },
  { page: "the practice payments", files: ["practice-facilitator.test.ts"] },
  { page: "the page that reads a 402 answer", files: ["check-402.test.ts"] },
  { page: "the browser walks", files: ["walk.test.ts"] },
];

/** The count of each group and the total, or the reasons they cannot be told. */
export function tally(byFile, testFiles) {
  const problems = [], seen = new Set();
  const groups = GROUPS.map((g) => {
    let n = 0;
    for (const f of g.files) {
      if (seen.has(f)) problems.push(`${f} is listed twice in scripts/test-counts.mjs`);
      seen.add(f);
      if (!testFiles.includes(f)) problems.push(`${f} is listed in scripts/test-counts.mjs and is not in test/`);
      else if (!(f in byFile)) problems.push(`${f} ran no tests in the last npm test`);
      n += byFile[f] || 0;
    }
    return { ...g, n };
  });
  for (const f of testFiles) if (!seen.has(f)) problems.push(`${f} belongs to no line of the tables: add it to GROUPS in scripts/test-counts.mjs`);
  return { groups, total: groups.reduce((t, g) => t + g.n, 0), problems };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const line = (label, n) => label + " ".repeat(Math.max(1, WIDTH - label.length - String(n).length)) + n;

/** The landing page with these counts in it. Throws when the table is not where it is expected. */
export function pageWith(html, groups, total) {
  const swap = (re, to, what) => { if (!re.test(html)) throw new Error(`docs/index.html: ${what} not found`); html = html.replace(re, to); };
  for (const g of groups) swap(new RegExp("^" + esc(g.page) + " +[0-9]+$", "m"), line(g.page, g.n), `the line “${g.page}”`);
  swap(/^ +[0-9]+<\/pre>$/m, line("", total).replace(/^ /, " ") + "</pre>", "the total under the table");
  swap(/<b>[0-9]+<\/b> tests,/, `<b>${total}</b> tests,`, "the number of tests in words");
  swap(/<b>[0-9]+<\/b> walks side by side/, `<b>${groups.find((g) => g.files[0] === "walk.test.ts").n}</b> walks side by side`, "the number of walks in words");
  return html;
}

/** The README with these counts in it: a row is known by the first file it names. */
export function readmeWith(md, groups) {
  for (const g of groups) {
    const re = new RegExp("^(\\|[^|\\n]+\\| )[0-9]+( \\| `test/" + esc(g.files[0]) + "`[^\\n]*)$", "m");
    if (!re.test(md)) throw new Error(`README.md: the row of test/${g.files[0]} not found`);
    md = md.replace(re, `$1${g.n}$2`);
    for (const f of g.files) if (!md.includes("`test/" + f + "`")) throw new Error(`README.md: test/${f} is not named in the table`);
  }
  return md;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== "--check" && mode !== "--write") { console.error("usage: node scripts/test-counts.mjs --check | --write"); process.exit(2); }
  const counts = path.join(ROOT, ".test-counts.json");
  if (!fs.existsSync(counts)) { console.error("no .test-counts.json: run npm test first"); process.exit(1); }
  const byFile = JSON.parse(fs.readFileSync(counts, "utf8"));
  const testFiles = fs.readdirSync(path.join(ROOT, "test")).filter((f) => f.endsWith(".test.ts"));
  const { groups, total, problems } = tally(byFile, testFiles);
  if (problems.length) { console.error("test counts:\n  " + problems.join("\n  ")); process.exit(1); }
  const pagePath = path.join(ROOT, "docs", "index.html"), readmePath = path.join(ROOT, "README.md");
  const page = fs.readFileSync(pagePath, "utf8"), readme = fs.readFileSync(readmePath, "utf8");
  const page2 = pageWith(page, groups, total), readme2 = readmeWith(readme, groups);
  if (mode === "--write") {
    if (page2 !== page) fs.writeFileSync(pagePath, page2);
    if (readme2 !== readme) fs.writeFileSync(readmePath, readme2);
    console.log(`test counts: ${total} tests in ${testFiles.length} files; ${page2 !== page || readme2 !== readme ? "tables brought up to date" : "tables already right"}`);
  } else {
    const stale = [page2 !== page ? "docs/index.html" : null, readme2 !== readme ? "README.md" : null].filter(Boolean);
    if (stale.length) {
      console.error(`test counts: ${stale.join(" and ")} ${stale.length > 1 ? "do" : "does"} not say what npm test just ran (${total} tests: ${groups.map((g) => g.n).join(", ")}).\n  Bring ${stale.length > 1 ? "them" : "it"} up to date with: node scripts/test-counts.mjs --write`);
      process.exit(1);
    }
    console.log(`test counts: both tables say what ran (${total} tests in ${testFiles.length} files)`);
  }
}
