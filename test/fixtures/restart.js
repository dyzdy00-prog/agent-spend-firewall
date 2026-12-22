// Runs inside the real console (test/walk.test.ts) while the test stops the firewall behind it and starts it again
// with a new admin token (`npm start -- --new-token`). Nothing is faked in the page: the questions it asks go to a
// firewall that is really gone, and then to one that really refuses the token the page was opened with.
(async function () {
  var out = { errors: [], findings: [] };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { window.__at = what; for (var i = 0; i < 1200; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
  // Asks the test, outside the browser, to do something to the firewall, and waits for it to say it is done.
  var node = function (what) { window.__at = "the test to " + what; return new Promise(function (r) { window.__nodeDone = r; window.__node(what); }); };
  var said = function () { return document.querySelector(".login .sub").innerText.replace(/\s+/g, " ").trim(); };
  var slips = function (name) { var m = document.body.innerText.match(/[^\n]*(\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b)[^\n]*/gi); if (m) m.slice(0, 5).forEach(function (l) { out.findings.push(name + ": " + l.trim().slice(0, 160)); }); };
  try {
    await need("the console", function () { return document.querySelector("nav"); });
    var old = sessionStorage.getItem("asf-admin");
    out.stopped = await node("stop the firewall");
    var bar = await need("the bar that says the firewall is not answering", function () { var b = document.getElementById("lost"); return b && !b.hidden ? b : null; });
    out.lost = bar.innerText.replace(/\s+/g, " ").trim(); out.keptWhileLost = !!document.querySelector("nav"); slips("the firewall stopped");
    var fresh = await node("start the firewall with a new token");
    var box = await need("the box for the new token", function () { return document.getElementById("loginTok"); });
    out.shutOut = said(); slips("the token no longer accepted");
    out.left = { nav: !!document.querySelector("nav"), token: sessionStorage.getItem("asf-admin") === null ? "forgotten" : "kept", bar: !document.getElementById("lost").hidden, pause: !document.getElementById("stopBtn").hidden, out: !document.getElementById("outBtn").hidden };
    // The token the page was opened with, pasted again: the firewall that runs now refuses it, and the page says so.
    box.value = old; document.getElementById("loginGo").click();
    out.oldRefused = (await need("the refusal of the old token", function () { var e = document.getElementById("loginErr"); return e && /not accepted/.test(e.innerText) ? e : null; })).innerText.trim();
    out.oldKept = sessionStorage.getItem("asf-admin") === old;
    // The new one opens the console, and nothing of the stop is left on it.
    document.getElementById("loginTok").value = fresh; document.getElementById("loginGo").click();
    await need("the console again, with the new token", function () { return document.querySelector("nav"); });
    await sleep(3500);      // two of the page's own refreshes
    out.opened = { nav: !!document.querySelector("nav"), bar: !document.getElementById("lost").hidden, box: !!document.getElementById("loginTok"), oops: !!document.querySelector(".halt.oops, #oops:not([hidden])") };
    slips("the console again");
    // The tries with the old token were counted by the firewall that runs now, and the owner is told on the first page; once seen, it is put away.
    var card = await need("the note about wrong tokens", function () { return document.getElementById("wrongTok"); });
    out.wrong = card.innerText.replace(/\s+/g, " ").trim();
    document.getElementById("wrongSeen").click(); await sleep(200);
    out.wrongSeen = !document.getElementById("wrongTok"); await sleep(1800); out.wrongStaysSeen = !document.getElementById("wrongTok");
    // The token replaced from the page itself, while the firewall runs: two presses, the page stays open with the new one,
    // the file on disk holds the same line, and the page's own last questions with the old one are not told as guesses.
    [].slice.call(document.querySelectorAll("nav a, nav button")).filter(function (x) { return /^Connect$/.test(x.innerText.trim()); })[0].click();
    var go = await need("the button that replaces the token", function () { return document.getElementById("tokGo"); });
    out.tokenAge = document.getElementById("tokAge") ? document.getElementById("tokAge").innerText.trim() : null;
    go.click();
    var yes = await need("the second press", function () { return document.getElementById("tokYes"); });
    out.replaceAsk = document.getElementById("tokCard").innerText.replace(/\s+/g, " ").trim().slice(-120);
    // The hard moment, made on purpose: one refresh of the page's own is held back, so its questions reach the firewall with
    // the old token just after the new one is in force. They are refused; that must not sign this page out, nor count as guessing.
    var real = window.fetch, heldBack = 0;
    window.fetch = function (u, o) { if (o && o.method === "GET") { heldBack++; var a = arguments; return new Promise(function (r) { setTimeout(function () { r(real.apply(window, a)); }, 2500); }); } return real.apply(window, arguments); };
    await need("a refresh of the page's own, held back", function () { return heldBack >= 6; });
    var before = sessionStorage.getItem("asf-admin"); yes = document.getElementById("tokYes"); yes.click(); window.fetch = real; out.heldBack = heldBack;
    out.replaced = (await need("the word that it was replaced", function () { return document.getElementById("tokDone"); })).innerText.replace(/\s+/g, " ").trim();
    var held = sessionStorage.getItem("asf-admin");
    out.tokenAgeAfter = document.getElementById("tokAge") ? document.getElementById("tokAge").innerText.trim() : null;
    out.replacedHolds = { other: held !== before && held !== fresh, shown: !!document.getElementById("tokNew"), sameAsFile: (await node("say the token in the file")) === held };
    await sleep(4000);      // more than two refreshes with the new token
    out.afterReplace = { nav: !!document.querySelector("nav"), box: !!document.getElementById("loginTok"), bar: !document.getElementById("lost").hidden };
    [].slice.call(document.querySelectorAll("nav a, nav button")).filter(function (x) { return /^Overview$/.test(x.innerText.trim()); })[0].click(); await sleep(300);
    out.afterReplace.guesses = !!document.getElementById("wrongTok");
    slips("after the token was replaced from the page");
    // The same thing seen from the other side: another console replaces the token, and this page still holds the one before it.
    // The firewall tells it that the token was replaced and when, and the page tells the owner that, with what to do in either case.
    var other = await (await fetch("/admin/token", { method: "POST", headers: { authorization: "Bearer " + held } })).json();
    await need("the box for the token, after another console replaced it", function () { return document.getElementById("loginTok"); });
    out.replacedElsewhere = said(); slips("the token replaced by another console");
    document.getElementById("loginTok").value = other.token; document.getElementById("loginGo").click();
    await need("the console again, with the token the other console made", function () { return document.querySelector("nav"); });
    await sleep(300); out.afterElsewhere = { nav: !!document.querySelector("nav"), guesses: !!document.getElementById("wrongTok") };
  } catch (e) { out.threw = String(e && e.message || e) + " | " + document.body.innerText.replace(/\s+/g, " ").slice(0, 300); }
  (window.__stopped || []).slice(0, 10).forEach(function (x) { out.findings.push("the page's own rules stopped it: " + x); });
  return JSON.stringify(out);
})()
