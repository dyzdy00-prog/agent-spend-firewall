// Runs in the firewall's older, read-only page (GET /) once it has had time to ask for the log: whether the rules the
// server now sends with it stopped anything it does, and whether it still shows what it showed.
(async function () {
  var out = { findings: [], errors: [] };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  window.addEventListener("unhandledrejection", function (e) { out.errors.push("rejection: " + String((e.reason && e.reason.message) || e.reason).slice(0, 200)); });
  await new Promise(function (r) { setTimeout(r, 2500); });
  out.stopped = (window.__stopped || []).slice(0, 10);
  out.words = (document.body.innerText || "").split(/\s+/).filter(Boolean).length;
  out.rows = document.querySelectorAll("table tr, .row, li").length;
  out.asked = performance.getEntriesByType("resource").map(function (e) { return e.name.replace(location.origin, "").split("?")[0]; });
  window.__faint("the dashboard", out);
  return JSON.stringify(out);
})()
