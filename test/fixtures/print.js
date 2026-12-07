// Runs inside the console's Report page as it is printed (test/walk.test.ts sets a sheet-wide page and the print rules):
// what belongs to the screen is gone, the report's own heading is there, nothing runs off the sheet, every text can be read.
(async function () {
  var out = { findings: [], errors: [], periods: [] };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { for (var i = 0; i < 600; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
  var shown = function (el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"; };
  var SLIP = /[^\n]*(\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b|\bInfinity\b)[^\n]*/gi;
  try {
    out.print = window.matchMedia("print").matches;
    out.theme = document.documentElement.getAttribute("data-theme");
    out.width = window.innerWidth;
    var chips = await need("the periods", function () { var c = document.querySelectorAll(".chips .chip"); return c.length === 3 ? c : null; });
    for (var c = 0; c < 3; c++) {
      document.querySelectorAll(".chips .chip")[c].click();          // not on the sheet, and still there to be pressed by a script
      await sleep(250); await need("the report", function () { return document.getElementById("repWhy"); });
      var name = "printed report, period " + (c + 1);
      out.periods.push(name);
      // 1. what belongs to the screen
      [["the menu", "nav"], ["the practice panel", "aside"], ["the theme button", "#themeBtn"], ["the period buttons", ".chips"], ["the Print button", "main .btn.solid"], ["the CSV button", "#repCsv"], ["the name box", "#repName"]]
        .forEach(function (x) { if (shown(document.querySelector(x[1]))) out.findings.push(name + ": " + x[0] + " is on the sheet"); });
      // 2. what belongs to the sheet
      var stamp = document.getElementById("repStamp");
      if (!shown(stamp) || !/Agent Spend Firewall · owner report/i.test(stamp.innerText)) out.findings.push(name + ": the report's own heading is not on the sheet");
      ["#repWhy", ".tiles", ".repfoot"].forEach(function (s) { if (!shown(document.querySelector(s))) out.findings.push(name + ": " + s + " is not on the sheet"); });
      // 3. nothing runs off the sheet
      var w = window.innerWidth, page = document.documentElement.scrollWidth, seen = 0;
      if (page > w + 1) out.findings.push(name + ": the sheet is " + w + " wide and the report " + page);
      [].slice.call(document.querySelectorAll("main *")).forEach(function (el) {
        if (seen >= 3) return;
        var r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.right <= w + 2) return;
        seen++; out.findings.push(name + ": runs off the sheet: <" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.split(" ")[0] : "") + "> to " + Math.round(r.right) + " of " + w);
      });
      // 4. the paper is light whatever the theme on the screen, and every text stands out from it
      var paper = getComputedStyle(document.body).backgroundColor, m = /rgba?\(([0-9]+), ([0-9]+), ([0-9]+)/.exec(paper);
      if (!m || Number(m[1]) + Number(m[2]) + Number(m[3]) < 600) out.findings.push(name + ": the sheet is not light: " + paper);
      window.__faint(name, out);
      var slip = document.body.innerText.match(SLIP);
      if (slip) slip.slice(0, 3).forEach(function (line) { out.findings.push(name + ": " + line.trim().slice(0, 160)); });
    }
  } catch (e) { out.threw = String(e && e.message || e); }
  return JSON.stringify(out);
})()
