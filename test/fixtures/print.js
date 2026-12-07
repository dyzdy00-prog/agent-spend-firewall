// Runs inside the console's Report page as it is printed (test/walk.test.ts sets a sheet-wide page and the print rules):
// what belongs to the screen is gone, the report's own heading is there, nothing runs off the sheet, every text can be read.
(async function () {
  var out = { findings: [], errors: [], periods: [] };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { window.__at = what; for (var i = 0; i < 600; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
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
      // 5. how it falls on pages
      out.height = document.documentElement.scrollHeight;
      out.cards = [].slice.call(document.querySelectorAll("main .card, main .tiles, main .lead")).filter(shown).map(function (el) {
        var h2 = el.querySelector("h2"), t = el.querySelector("table"), hd = t && t.querySelector("thead"), tr = t && t.querySelector("tbody tr");
        return { name: (h2 ? h2.innerText : el.className).slice(0, 40), h: Math.round(el.getBoundingClientRect().height), avoid: getComputedStyle(el).breakInside, head: hd ? getComputedStyle(hd).display : "", row: tr ? getComputedStyle(tr).breakInside : "" };
      });
      // 6. a text that its own box cuts short
      var cut = 0;
      [].slice.call(document.querySelectorAll("main *")).forEach(function (el) {
        if (cut >= 3 || !el.childNodes.length || el.children.length || !el.innerText.trim() || el.scrollWidth <= el.clientWidth + 1) return;
        var o = getComputedStyle(el).overflowX; if (o !== "hidden" && o !== "clip") return;
        cut++; out.findings.push(name + ": “" + el.innerText.trim().slice(0, 30) + "” is cut short by its own box (" + el.clientWidth + " of " + el.scrollWidth + ")");
      });
      // 7. what is taller than a sheet must be a table that goes on under its heading; the rest is kept whole
      out.cards.forEach(function (k) {
        if (k.row && k.row !== "avoid") out.findings.push(name + ": a row of “" + k.name + "” may be cut in two between sheets");
        if (k.head && k.head !== "table-header-group") out.findings.push(name + ": “" + k.name + "” does not repeat its heading on the next sheet");
        if (k.h > window.innerHeight && (k.avoid === "avoid" || !k.row)) out.findings.push(name + ": “" + k.name + "” is " + k.h + " tall on a sheet of " + window.innerHeight + " and cannot go on to the next");
        if (k.h <= window.innerHeight && k.avoid !== "avoid" && !k.row && k.name !== "tiles") out.findings.push(name + ": “" + k.name + "” may be cut in two between sheets");
      });
      var slip = document.body.innerText.match(SLIP);
      if (slip) slip.slice(0, 3).forEach(function (line) { out.findings.push(name + ": " + line.trim().slice(0, 160)); });
    }
    // 8. the paper does not know which theme the screen had: printed from the other one, every colour is the same
    var colours = function () { return [].slice.call(document.querySelectorAll("main *")).filter(shown).map(function (el) {
      var s = getComputedStyle(el);
      return { el: "<" + el.tagName.toLowerCase() + (typeof el.className === "string" && el.className ? "." + el.className.split(" ").join(".") : "") + ">", c: [s.color, s.backgroundColor, s.borderTopColor].concat(el instanceof SVGElement ? [s.fill, s.stroke] : []).join(" | ") }; }); };
    var dark = colours();
    document.getElementById("themeBtn").click(); await sleep(400);
    out.themeAfter = document.documentElement.getAttribute("data-theme");
    var light = colours(), diff = 0;
    if (dark.length !== light.length) out.findings.push("printed from the light theme the report has " + light.length + " marks, from the dark one " + dark.length);
    else dark.forEach(function (d, i) { if (d.c !== light[i].c && diff < 5) { diff++; out.findings.push("printed from the dark theme " + d.el + " is " + d.c + "; from the light one " + light[i].c); } });
    out.coloursCompared = dark.length;
    document.getElementById("themeBtn").click(); await sleep(400);
  } catch (e) { out.threw = String(e && e.message || e); }
  return JSON.stringify(out);
})()
