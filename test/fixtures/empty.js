// Runs inside the demo console with nothing in it (docs/console/index.html?still&empty): what a new owner sees
// before any agent has asked for anything. Every page of the menu is opened. None may show a programming slip,
// a table that is all headings and no rows, or a card with nothing in it; the shared checks (contrast, names,
// cut text, the keyboard) look at each page as well.
(async function () {
  var out = { screens: [], findings: [], errors: [], pages: [] };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  window.addEventListener("unhandledrejection", function (e) { out.errors.push("rejection: " + String((e.reason && e.reason.message) || e.reason).slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { window.__at = what; for (var i = 0; i < 600; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
  var SLIP = /[^\n]*(\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b|\bInfinity\b)[^\n]*/gi;
  var shown = function (el) { return el.getClientRects().length > 0; };
  var said = function (el) { return (el.innerText || "").replace(/\s+/g, " ").trim(); };
  try {
    var tabs = await need("the menu", function () { var b = document.querySelectorAll("nav button"); return b.length >= 6 ? [].slice.call(b) : null; });
    var names = tabs.map(function (b) { return said(b).replace(/\s*\d+$/, ""); }).filter(function (n) { return n && n !== "?"; });
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var b = [].slice.call(document.querySelectorAll("nav button")).filter(function (x) { return said(x).indexOf(name) === 0; })[0];
      if (!b) continue;
      b.click(); await sleep(400);
      await need("the page " + name, function () { return document.querySelector("main h1"); });
      out.screens.push(name);
      var m = document.body.innerText.match(SLIP);
      if (m) m.slice(0, 5).forEach(function (line) { out.findings.push(name + ": " + line.trim().slice(0, 160)); });
      var page = { name: name, cards: 0, hints: document.querySelectorAll("main .empty").length, words: said(document.querySelector("main")).split(" ").length };
      [].slice.call(document.querySelectorAll("main table")).filter(shown).forEach(function (t) {
        if (t.querySelector("thead") && !t.querySelector("tbody tr")) out.findings.push(name + ": a table that is all headings and no rows: “" + said(t.querySelector("thead")).slice(0, 60) + "”");
      });
      [].slice.call(document.querySelectorAll("main .card")).filter(shown).forEach(function (c) {
        page.cards++;
        var h2 = c.querySelector("h2"), rest = said(c).slice(h2 ? said(h2).length : 0).trim();
        if (!rest && !c.querySelector("svg, canvas, input, select, button, .meter, .bars, .heat")) out.findings.push(name + ": a card with nothing in it: “" + (h2 ? said(h2) : "no heading") + "”");
      });
      [].slice.call(document.querySelectorAll("main .tile .v, main .tile small")).filter(shown).forEach(function (v) { if (!said(v)) out.findings.push(name + ": a figure with nothing in it"); });
      out.pages.push(page);
      window.__faint(name, out); window.__named(name, out); window.__cut(name, out); window.__focused(name, out); window.__order(name, out);
    }
  } catch (e) { out.threw = String(e && e.message || e); }
  return JSON.stringify(out);
})()
