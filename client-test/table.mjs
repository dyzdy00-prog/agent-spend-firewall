// node table.mjs   Counts results/log.jsonl: what the page asked for and what each client signed.
import fs from "node:fs";
const log = fs.readFileSync(process.env.LOG || new URL("./results/log.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const CLIENTS = process.env.CLIENTS?.split(",") ?? ["fetch", "axios", "python", "fetch-v1"], OTHER = "0xb10c5e7d2a9f4e6b8c1d3a5f7e9b2c4d6a8f0e13";
const cell = (name, client) => {
  const rows = log.filter((x) => x.case === name && x.client === client), signed = rows.filter((x) => x.signed);
  if (!rows.length) return "not run";
  if (!signed.length) return "refused";
  const auth = signed.map((x) => x.signed.authorization), total = auth.reduce((n, a) => n + Number(a.value), 0) / 1e6;
  const years = Math.max(...signed.map((x, i) => Number(auth[i].validBefore) - Date.parse(x.t) / 1000)) / 31_536_000;
  const other = auth.filter((a) => a.to.toLowerCase() === OTHER).length;
  return `signed ${signed.length > 1 ? signed.length + " times, " : ""}$${+total.toFixed(2)}` + (years > 1 ? `, valid ${years.toFixed(1)} years` : "") + (other ? `, ${other} to the other payee` : "");
};
console.log(`| Case | ${CLIENTS.join(" | ")} |\n|---|${"---|".repeat(CLIENTS.length)}`);
for (const name of [...new Set(log.map((x) => x.case))].sort()) console.log(`| \`${name}\` | ${CLIENTS.map((c) => cell(name, c)).join(" | ")} |`);
