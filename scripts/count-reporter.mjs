// A second reporter for `npm test`: writes how many tests each test file holds, for scripts/test-counts.mjs.
// A suite is not a test; a skipped test is one (the browser walks are skipped on a machine without Chrome, and still exist).
import path from "node:path";

export default async function* countReporter(source) {
  const byFile = {};
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const d = event.data;
    if (!d || !d.file || (d.details && d.details.type === "suite")) continue;
    const name = path.basename(d.file);
    byFile[name] = (byFile[name] || 0) + 1;
  }
  yield JSON.stringify(byFile, Object.keys(byFile).sort(), 1) + "\n";
}
