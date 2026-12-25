// Runs inside the console in a headless browser (test/walk.test.ts): the demo console (docs/console/index.html?still),
// and the real console of a practice firewall started for the test.
// Presses every practice button as each agent, opens every screen, performs the owner's actions,
// and collects any text that is plainly a programming slip shown to the owner.
(async function () {
  var out = { screens: [], findings: [], errors: [] };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  // The page keeps to itself: anything its own rules had to stop is told, and so is anything fetched from somewhere else.
  var MADE = "the walk made this one fail", quiet = false;      // quiet: while the walk has the firewall out of reach
  window.addEventListener("unhandledrejection", function (e) { var m = String((e.reason && e.reason.message) || e.reason); if (m !== MADE && !(quiet && (e.reason instanceof TypeError || e.reason && e.reason.lost))) out.errors.push("rejection: " + m.slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { window.__at = what; for (var i = 0; i < 600; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
  // Any letter case: a card's small heading is drawn in capitals, and innerText gives "2 UNDEFINED".
  var SLIP = /[^\n]*(\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b|\bInfinity\b)[^\n]*/gi;
  var look = function (name) {
    var t = document.body.innerText, m = t.match(SLIP);
    out.screens.push(name);
    if (m) m.slice(0, 5).forEach(function (line) { out.findings.push(name + ": " + line.trim().slice(0, 160)); });
    if (window.__PHONE) { out.width = window.innerWidth; wide(name); }
    faint(name);
  };
  var faint = function (name) { window.__faint(name, out); window.__named(name, out); window.__cut(name, out); window.__focused(name, out); window.__touch(name, out); window.__order(name, out); window.__still(name, out); };
  // On a phone-sized screen nothing may reach past the right edge unless it sits in a box that scrolls sideways by itself.
  var wide = function (name) {
    var w = window.innerWidth, page = document.documentElement.scrollWidth;
    if (page > w + 1) out.findings.push(name + ": the page scrolls sideways (" + page + " wide on a " + w + " screen)");
    var seen = 0;
    [].slice.call(document.querySelectorAll("main *, header *, nav")).forEach(function (el) {
      if (seen >= 3) return;
      var r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.right <= w + 2) return;
      for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) { var o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return; }
      if (getComputedStyle(el).position === "fixed") return;
      seen++; out.findings.push(name + ": reaches past the screen: <" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "") + "> to " + Math.round(r.right) + " of " + w);
    });
  };
  var buttons = function (root) { return [].slice.call((root || document).querySelectorAll("button")); };
  // `within` is a selector, looked up afresh on every try: the console redraws the page and an element kept from before is no longer on it.
  var btn = function (re, within) { return need("button " + re, function () { return buttons(within ? document.querySelector(within) : null).filter(function (x) { return re.test(x.innerText.trim()); })[0]; }); };
  var nav = async function (label) { (await need("page " + label, function () { return buttons(document.querySelector("nav")).filter(function (x) { return x.innerText.trim().indexOf(label) === 0; })[0]; })).click(); await sleep(150); };
  var type = function (el, v) { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  var said = function () { return need("the agent's answer", function () { var s = document.querySelector(".say"); return s && !/waiting for the firewall/.test(s.innerText) && s.innerText; }); };
  var DEMO = !!window.ASF_DEMO;
  out.demo = DEMO;
  // Presses a button if it is there: in the real console some steps depend on the owner's rules.
  var maybe = function (re, within) { var b = buttons(within ? document.querySelector(within) : null).filter(function (x) { return re.test(x.innerText.trim()); })[0]; if (b) b.click(); return !!b; };
  try {
    if (DEMO) { var auto = await need("the autopilot switch", function () { return document.querySelector(".autob"); }); if (!/off/.test(auto.className)) auto.click(); }
    else await need("the practice panel", function () { return document.querySelector("aside .act"); });
    // 1. every practice button, as each agent
    var acts = DEMO ? [/Buy weather/, /same data again/, /Buy a dataset/, /Poisoned/, /swaps its wallet/, /takes money/, /takes money/, /raises its price/, /internal address/, /Runaway/]
      : [/^Buy data/, /same data again/, /Buy a dataset/, /\$5 report/, /swaps its wallet/, /takes money/, /takes money/, /raises its price/, /internal address/, /Runaway/];
    var people = (await need("the agent picker", function () { return document.querySelector("aside select"); })).options.length;
    for (var a = 0; a < Math.min(2, people); a++) {
      var who = await need("the agent picker", function () { return document.querySelector("aside select"); });
      who.selectedIndex = a; who.dispatchEvent(new Event("change"));
      for (var i = 0; i < acts.length; i++) {
        (await btn(acts[i], "aside")).click();
        if (/dataset/.test(acts[i].source)) await sleep(300); else { await sleep(/Runaway/.test(acts[i].source) ? 3200 : 150); await said(); }
      }
    }
    look("after the practice buttons");
    // An action that fails and has no words of its own for it: the owner is told, once, at the top of the page.
    Promise.reject(new Error(MADE));
    var bar = await need("the bar that says an action failed", function () { return document.getElementById("oops"); });
    out.oops = bar.innerText.replace(/\s+/g, " ").trim(); look("an action that did not go through");
    document.getElementById("oopsOk").click(); await sleep(200); out.oopsGone = !document.getElementById("oops");
    // The demo's own trouble buttons: the pretend firewall out of reach, then slow, then asked with a wrong admin token.
    // A visitor sees what the console does about each; each goes away by itself or at a press.
    if (DEMO) {
      var shown = function (id) { return function () { var b = document.getElementById(id); return b && !b.hidden ? b : null; }; };
      var words = function (el) { return el.innerText.replace(/\s+/g, " ").trim(); };
      quiet = true;
      document.getElementById("tr-gone").click();
      out.demoLost = words(await need("the demo's bar for a firewall out of reach", shown("lost"))); look("demo: the firewall out of reach");
      await need("the demo's bar put away", function () { return document.getElementById("lost").hidden; });
      document.getElementById("tr-slow").click();
      out.demoSlow = words(await need("the demo's note for a slow firewall", shown("slow"))); look("demo: the firewall slow");
      await need("the demo's note put away", function () { return document.getElementById("slow").hidden; });
      quiet = false;
      document.getElementById("tr-token").click();
      out.demoWrong = words(await need("the demo's note about a wrong token", function () { return document.getElementById("wrongTok"); })); look("demo: a wrong admin token");
      document.getElementById("wrongSeen").click(); await sleep(200); out.demoWrongSeen = !document.getElementById("wrongTok");
      // The demo as a viewer: the bar says so, the stop switch is gone, a change is refused in the firewall's words; pressed again, the owner is back.
      document.getElementById("tr-viewer").click();
      var dvb = await need("the demo's bar for looking only", function () { return document.getElementById("viewBar"); });
      out.demoLooking = { bar: dvb.innerText.replace(/\s+/g, " ").trim().slice(0, 21), stop: !document.getElementById("stopBtn").hidden };
      look("the demo, looking only");
      await nav("Agents");
      (await need("a Pause button in the demo", function () { return document.querySelector("[id^=agPause-]"); })).click();
      out.demoLooking.refused = !!(await need("why the demo refused the press", function () { return /can look and change nothing/.test(document.querySelector("main").innerText); }));
      look("the demo, a press refused while looking only");
      var putAway = document.getElementById("oopsOk"); if (putAway) putAway.click();
      document.getElementById("tr-viewer").click();
      await need("the demo as the owner again", function () { return !document.getElementById("viewBar") && !document.getElementById("stopBtn").hidden; });
      out.demoLooking.back = true; await nav("Overview");
      // The demo's agent asks outside its hours: refused in the firewall's words, listed on the first page; pressed again, the whole day is back.
      document.getElementById("tr-night").click();
      var nc = await need("the demo's card of agents that cannot pay", function () { return document.getElementById("stoppedCard"); });
      var nl = await need("the refusal in the demo's log", function () { return window.__asfConsole.S.log.filter(function (e) { return e.code === "PAUSED" && /^this agent pays only between \d\d:\d\d and \d\d:\d\d; the firewall's clock says \d\d:\d\d$/.test(e.reason || ""); })[0]; });
      out.demoNight = { card: /Outside its hours, pays again from \d\d:\d\d/.test(nc.innerText.replace(/\s+/g, " ")), refused: !!nl };
      look("the demo, an agent outside its hours");
      document.getElementById("tr-night").click();
      await need("the demo's agent with the whole day back", function () { return !document.getElementById("stoppedCard"); });
      out.demoNight.back = true;
    }
    // The firewall goes quiet while the console is open (the real console only: the demo has no firewall to lose by itself).
    // The page says its numbers are old and from when; when the firewall answers again, it puts that away.
    if (!out.demo) {
      quiet = true; Promise.reject(new TypeError("Failed to fetch")); var ask = window.fetch; window.fetch = function () { return Promise.reject(new TypeError("Failed to fetch")); };
      var lost = await need("the bar that says the firewall is not answering", function () { var b = document.getElementById("lost"); return b && !b.hidden ? b : null; });
      out.lost = lost.innerText.replace(/\s+/g, " ").trim(); look("the firewall out of reach");
      // One of the page's own requests failing meanwhile adds no second bar: the first speaks for it.
      Promise.reject(new TypeError("Failed to fetch")); await sleep(400);
      out.lostAlone = !document.getElementById("oops");
      window.fetch = ask;
      await need("the bar put away once the firewall answers", function () { return document.getElementById("lost").hidden; });
      out.lostGone = true; await sleep(300);
      // The other way of going quiet: the firewall takes the question in and never answers. The page gives up on such a
      // question and says the same thing.
      window.fetch = function () { return new Promise(function () {}); };
      out.hung = (await need("the bar, for a firewall that takes questions and never answers", function () { var b = document.getElementById("lost"); return b && !b.hidden ? b : null; })).innerText.replace(/\s+/g, " ").trim().slice(0, 40);
      window.fetch = ask;
      await need("the bar put away once the firewall answers in time", function () { return document.getElementById("lost").hidden; });
      out.hungGone = true; await sleep(300); quiet = false;
      // Slow, not gone: every answer comes, two and a half seconds late. The page says so quietly, keeps its numbers and no alarm,
      // and stops saying it once the answers are quick again.
      window.fetch = function () { var a = arguments; return new Promise(function (r) { setTimeout(function () { r(ask.apply(window, a)); }, 2500); }); };
      var slowEl = await need("the note that the firewall is answering slowly", function () { var b = document.getElementById("slow"); return b && !b.hidden ? b : null; });
      out.slow = { said: slowEl.innerText.replace(/\s+/g, " ").trim(), alarm: !document.getElementById("lost").hidden, nav: !!document.querySelector("nav"), role: slowEl.getAttribute("role") };
      look("the firewall answering slowly");
      window.fetch = ask;
      await need("the note put away once the answers are quick", function () { return document.getElementById("slow").hidden; });
      out.slowGone = true; await sleep(300);
    }
    // The way past the menu: pressed, the keyboard is in the page itself.
    var skip = document.getElementById("skip"); if (skip) { skip.click(); out.skipped = document.activeElement === document.querySelector("main"); document.activeElement.blur(); }
    // 2. every page
    var pages = ["Overview", "Approvals", "Activity", "Agents", "Sellers", "Report", "Rules", "Connect"];
    for (var p = 0; p < pages.length; p++) {
      await nav(pages[p]);
      if (pages[p] === "Report") await need("the report", function () { return document.getElementById("repWhy"); });
      await need("the heading of " + pages[p], function () { return document.querySelector("main h1"); });
      look(pages[p]);
      // The picture's lanes by name: with more agents than lanes, the last one must say how many it stands for.
      if (pages[p] === "Overview") out.lanes = [].slice.call(document.querySelectorAll(".lane text")).map(function (t) { return t.textContent; });
    }
    // 2b. the same money, read on different pages: what one page calls "spent this hour" the others must add up to.
    var usdIn = function (t) { var m = /\$([0-9]+(?:\.[0-9]+)?)/.exec(String(t)); return m ? Number(m[1]) : 0; };
    var cardOf = function (re) { return [].slice.call(document.querySelectorAll("main .card")).filter(function (c) { var h = c.querySelector("h2"); return h && re.test(h.innerText.trim()); })[0]; };
    var column = function (card, i, read) { return [].slice.call(card.querySelectorAll("tbody tr")).reduce(function (t, r) { return t + (r.cells[i] ? read(r.cells[i].innerText) : 0); }, 0); };
    var tile = function (re) { var x = [].slice.call(document.querySelectorAll("main .tile")).filter(function (q) { return re.test(q.innerText.trim()); })[0]; return x ? x.innerText : ""; };
    // The real console refreshes what it shows every few seconds, so two pages read a moment apart can differ by a payment
    // that arrived in between. The sums are read until two readings in a row say the same: a difference in time goes away,
    // a page that disagrees with another does so every time.
    var readSums = async function () {
      var sums = {};
      await nav("Overview"); await need("the tiles", function () { return tile(/^Spent/i); });
      sums.hourOverview = usdIn(tile(/^Spent/i)); sums.hourStoppedOverview = Number((/([0-9]+) payments? refused/.exec(tile(/^Stopped/i)) || [0, 0])[1]);
      await nav("Agents"); var ya = await need("the agents table", function () { return cardOf(/^Your agents/i); });
      sums.hourAgents = column(ya, 3, usdIn); sums.hourStoppedAgents = column(ya, 4, function (t) { return Number((/\/\s*([0-9]+)/.exec(t) || [0, 0])[1]); });
      await nav("Sellers"); var th = await need("the sellers table", function () { var c = cardOf(/^This hour/i); return c && c.querySelector("tbody tr") ? c : null; });
      sums.hourSellers = column(th, 2, usdIn); sums.hourStoppedSellers = column(th, 3, function (t) { return Number((/\u00b7\s*([0-9]+)/.exec(t) || [0, 0])[1]); });
      var sw = await need("the sellers' week", function () { return document.getElementById("slWeek"); }); sums.weekSellers = column(sw, 1, usdIn);
      await nav("Agents"); var aw = await need("the agents' week", function () { return document.getElementById("agWeek"); }); sums.weekAgents = column(aw, 1, usdIn);
      await nav("Report"); await need("the report", function () { return document.getElementById("repWhy"); });
      sums.weekReport = usdIn(tile(/^Paid\s/i)); sums.weekStoppedReport = Number((/^Stopped\s+([0-9]+)/i.exec(tile(/^Stopped/i).replace(/\n/g, " ")) || [0, 0])[1]);
      sums.weekReportAgents = column(cardOf(/^By agent/i), 2, usdIn); sums.weekReportSellers = column(cardOf(/^By seller/i), 2, usdIn);
      sums.weekStoppedWhy = column(document.getElementById("repWhy"), 1, function (t) { return Number((/^\s*([0-9]+)/.exec(t) || [0, 0])[1]); });
      sums.weekStoppedAgents = column(cardOf(/^By agent/i), 3, function (t) { return Number((/([0-9]+)\s*$/.exec(t.replace(/\$[0-9.]+/g, "").trim()) || /^\s*([0-9]+)/.exec(t) || [0, 0])[1]); });
      return sums;
    };
    var sums = await readSums();
    for (var pass = 0; pass < 8; pass++) { var again = await readSums(), same = JSON.stringify(again) === JSON.stringify(sums); sums = again; out.sumReadings = pass + 2; if (same) break; }
    out.sums = sums;
    // 3. the report's three periods
    await nav("Report");
    var periods = [];
    for (var c = 0; c < 3; c++) {
      (await need("a period", function () { return document.querySelectorAll(".chips .chip")[c]; })).click();
      await sleep(200); await need("the report", function () { return document.getElementById("repWhy"); });
      look("Report, period " + (c + 1));
      // The same report read at each length: a longer period holds the shorter one, and each adds up by itself.
      var on = document.querySelector(".chips .chip.on");
      periods.push({ name: on ? on.innerText.trim() : "?", paid: usdIn(tile(/^Paid\s/i)), stopped: Number((/^Stopped\s+([0-9]+)/i.exec(tile(/^Stopped/i).replace(/\n/g, " ")) || [0, 0])[1]),
        byAgent: column(cardOf(/^By agent/i), 2, usdIn), bySeller: column(cardOf(/^By seller/i), 2, usdIn), sellerRows: cardOf(/^By seller/i).querySelectorAll("tbody tr").length,
        bySellerRequests: column(cardOf(/^By seller/i), 1, function (t) { return Number((/^\s*([0-9]+)/.exec(t) || [0, 0])[1]); }),
        why: column(document.getElementById("repWhy"), 1, function (t) { return Number((/^\s*([0-9]+)/.exec(t) || [0, 0])[1]); }),
        requests: column(cardOf(/^By agent/i), 1, function (t) { return Number((/^\s*([0-9]+)/.exec(t) || [0, 0])[1]); }) });
    }
    out.periods = periods;
    // 4. every agent's and every seller's page, and a watch
    var each = async function (tab, re) {
      await nav(tab);
      var links = await need("links on " + tab, function () { var l = [].slice.call(document.querySelectorAll("main a.lnk")).map(function (x) { return x.getAttribute("href"); }).filter(function (hh, k, all) { return re.test(hh) && all.indexOf(hh) === k; }); return l.length ? l : null; });
      for (var k = 0; k < links.length; k++) {
        await nav(tab);
        (await need(links[k], function () { return [].slice.call(document.querySelectorAll("main a.lnk")).filter(function (x) { return x.getAttribute("href") === links[k]; })[0]; })).click();
        await need("a crumb", function () { return document.querySelector("main .crumb"); });
        look(links[k]);
      }
      return links.length;
    };
    out.agents = await each("Agents", /^#agent\//);
    out.sellers = await each("Sellers", /^#seller\//);
    var bl = document.getElementById("busier"); out.busier = bl ? { text: bl.innerText.trim(), to: bl.getAttribute("href") } : null;
    // 4b. the Agents page: find one by name, put them in order
    await nav("Agents");
    var agNames = function () { return [].slice.call(cardOf(/^Your agents/i).querySelectorAll("tbody tr")).map(function (r) { return r.cells[0].innerText.trim(); }); };
    var allAgents = await need("the agents", function () { var l = cardOf(/^Your agents/i) ? agNames() : []; return l.length ? l : null; });
    var word = allAgents[0].slice(0, 4).toLowerCase();
    type(await need("the agent box", function () { return document.getElementById("agQ"); }), word);
    out.agSearch = { said: document.getElementById("agCount").innerText.trim(), rows: agNames().length, expected: allAgents.filter(function (x) { return x.toLowerCase().indexOf(word) >= 0; }).length, total: allAgents.length };
    look("agents, one found");
    type(document.getElementById("agQ"), "no-such-agent"); look("agents, none found");
    out.agNone = document.querySelector("main .empty") ? document.querySelector("main .empty").innerText.trim() : "";
    type(document.getElementById("agQ"), "");
    // Only those that cannot pay now: none at first; one after it is paused, with the reason under its name; all again when unticked.
    {
      var AC = window.__asfConsole, tick = function (v) { var b = document.getElementById("agStopOnly"); b.checked = v; b.dispatchEvent(new Event("change")); };
      // A pause would refuse what the agent has waiting for the owner, and the walk approves one of those later. Hours that
      // start two hours from now stop it just as well and touch nothing else.
      var hh = function (plus) { var d = new Date(Date.now() + plus * 3600000); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }, later = hh(2);
      var firstId = AC.S.state.agents.filter(function (a) { return !a.revoked && !a.paused; })[0].id, stoppedBefore = AC.S.state.agents.filter(function (a) { return a.paused && !a.revoked; }).length;
      tick(true);
      out.agStop = [stoppedBefore === 0 ? (document.querySelector("main .empty") || {}).innerText : "Every agent can pay right now."];
      await AC.api.updateAgent(firstId, { hours: { from: later, to: hh(3) } }); await AC.changed();
      var rowsNow = await need("the stopped agent alone in the list", function () { var c = cardOf(/^Your agents/i), r = c ? c.querySelectorAll("tbody tr") : []; return r.length === stoppedBefore + 1 && document.getElementById("agStopOnly").checked ? r : null; });
      var mine = [].filter.call(rowsNow, function (r) { return r.cells[0].innerText.indexOf(firstId) === 0; })[0];
      out.agStop.push(mine.querySelector(".agWhy").innerText.replace(later, "HH:MM"), document.getElementById("agCount").innerText.trim() === (stoppedBefore + 1) + " of " + allAgents.length + (allAgents.length === 1 ? " agent" : " agents"));
      look("agents, only those that cannot pay");
      await AC.api.updateAgent(firstId, { hours: null }); await AC.changed();
      await need("the tick still on and the list empty of that agent", function () { var c = cardOf(/^Your agents/i); return document.getElementById("agStopOnly").checked && (!c || c.innerText.indexOf(firstId) < 0); });
      tick(false);
      out.agStop.push(agNames().length === allAgents.length);
    }
    type(document.getElementById("agSort"), "name"); out.agByName = agNames(); look("agents, by name");
    // Whose time ends soonest: the last agent of the list is given an end and comes first; without the end the order is as before.
    if (allAgents.length > 1) {
      var SC = window.__asfConsole, lastId = allAgents[allAgents.length - 1];
      await SC.api.updateAgent(lastId, { ends_ms: Date.now() + 3 * 86400000 }); await SC.changed();
      await need("the agents list drawn again, the end in the state", function () { return document.getElementById("agSort") && SC.S.state.agents.filter(function (a) { return a.id === lastId; })[0].ends_ms; });
      type(document.getElementById("agSort"), "ends");
      // Read off the page: the ends go up down the list, and the agent given an end stands above every agent that has none.
      var endOf = function (id) { var a = SC.S.state.agents.filter(function (x) { return x.id === id; })[0]; return a.revoked ? Infinity : a.ends_ms || 8.64e15; }, shown = agNames(), ends = shown.map(endOf);
      var rising = ends.every(function (e, i) { return i === 0 || ends[i - 1] <= e; }), noEnd = ends.indexOf(8.64e15);
      out.agByEnd = [rising && (noEnd < 0 || shown.indexOf(lastId) < noEnd) && ends[shown.indexOf(lastId)] < 8.64e15, shown.length === allAgents.length];
      look("agents, time ends soonest first");
      await SC.api.updateAgent(lastId, { ends_ms: null }); await SC.changed();
      await need("the agents list drawn again, the end gone", function () { return document.getElementById("agSort") && !SC.S.state.agents.filter(function (a) { return a.id === lastId; })[0].ends_ms; });
      out.agByEnd.push(agNames().join("|") === allAgents.join("|"));
    } else out.agByEnd = "one agent";
    type(document.getElementById("agSort"), "near"); look("agents, nearest its budget first");
    type(document.getElementById("agSort"), "made");
    await nav("Agents"); await sleep(300);
    var watch = DEMO ? await need("a watch", function () { return document.querySelector("#watches tr.clk"); }) : document.querySelector("#watches tr.clk");
    // The row is opened the way someone without a mouse opens it: the focus on it, then Enter.
    if (watch) { watch.focus(); out.rowByKey = document.activeElement === watch; watch.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await need("a crumb", function () { return document.querySelector("main .crumb"); }); look("a watch"); }
    // 5. what the owner does
    await nav("Approvals"); await sleep(300);
    if (DEMO) (await btn(/^Approve$/)).click(); else out.approved = maybe(/^Approve$/, "main");
    await sleep(DEMO ? 200 : 1500); look("approved");
    await nav("Approvals"); await sleep(300);
    if (DEMO) (await btn(/^Deny$/)).click(); else maybe(/^Deny$/, "main");
    await sleep(200); look("denied");
    (await btn(/^Pause all payments$/)).click(); await btn(/^Resume payments$/); look("everything paused");
    (await btn(/^Resume payments$/)).click(); await btn(/^Pause all payments$/);
    await nav("Agents"); (await btn(/^Pause$/, "main")).click(); await btn(/^Resume$/, "main"); look("one agent paused");
    (await btn(/^Resume$/, "main")).click(); await sleep(200);
    await nav("Rules");
    type(await need("the first amount", function () { return document.querySelector("main .money input"); }), "abc");
    (await btn(/^Save rules$/)).click();
    out.refusedValue = (await need("the refusal", function () { return document.querySelector("main .err") && document.querySelector("main .err").innerText; }));
    look("a refused value");
    await nav("Sellers"); await nav("Rules");
    type(await need("the first amount", function () { return document.querySelector("main .money input"); }), "0.08");
    (await btn(/^Save rules$/)).click(); await need("saved", function () { return document.querySelector("main .okmsg"); }); look("a saved rule");
    // The real console would send its messages: they go to a closed port on this machine, never to a real channel.
    if (!DEMO) type(await need("the kind of channel", function () { return document.getElementById("alKind"); }), "webhook");
    await sleep(200);
    type(await need("the alert address", function () { return document.getElementById("alUrl"); }), DEMO ? "https://discord.com/api/webhooks/123456789/abcDEF_ghi" : "http://127.0.0.1:9/walk");
    (await btn(/^Turn on alerts$/)).click();
    (await need("the kinds of message", function () { return document.getElementById("ev-rules"); })).click(); await sleep(200);
    out.changes = (await need("the list of changes", function () { return document.getElementById("ruleChg"); })).querySelectorAll("tbody tr").length;
    look("alerts on, a kind switched off");
    await nav("Sellers");
    type(await need("the seller box", function () { return document.getElementById("ownHost"); }), "shady.example");
    (await btn(/^Block$/)).click(); await need("the blocked seller", function () { return document.querySelector("#slOwn tbody tr"); });
    // Two of them: a count that is right for one item and wrong for two is the slip this walk exists for.
    type(await need("the seller box", function () { return document.getElementById("ownHost"); }), "other.example");
    (await btn(/^Block$/)).click(); await need("two blocked sellers", function () { return document.querySelectorAll("#slOwn tbody tr").length >= 2; }); look("two sellers blocked");
    // An agent's limit is changed after it has paid: the report must still measure its busiest hour against the limit of that hour.
    await nav("Agents");
    (await need("an agent's page", function () { return [].slice.call(document.querySelectorAll("main a.lnk")).filter(function (x) { return /^#agent\//.test(x.getAttribute("href")); })[0]; })).click();
    type(await need("its hourly budget", function () { return document.getElementById("lmBudget"); }), "0.90");
    (await btn(/^Save limits$/)).click(); await need("saved", function () { var m = document.getElementById("lmMsg"); return m && /Saved/.test(m.innerText); });
    // Its own limit for a single payment, among the others: wrong, set, and taken away.
    {
      var cid = document.getElementById("agLike").getAttribute("data-of"), capNow = function () { return window.__asfConsole.S.state.agents.filter(function (a) { return a.id === cid; })[0].cap_usd; };
      var setCap = async function (v, re) {
        type(await need("its limit for a single payment", function () { return document.getElementById("lmCap"); }), v);
        (await btn(/^Save limits$/)).click();
        return (await need("the answer to " + (v || "an empty limit"), function () { var m = document.getElementById("lmMsg"); return m && re.test(m.innerText) ? m : null; })).innerText.trim();
      };
      out.agCap = [await setCap("abc", /single payment/i)];
      await setCap("0.02", /^Saved/); await need("the limit in the state", function () { return capNow() === "0.02"; });
      look("an agent with its own limit for a single payment");
      out.agCap.push(document.getElementById("lmCap").value, window.__asfConsole.whyOf({ code: "CAP", reason: "payment exceeds this agent's own per-payment cap" }), window.__asfConsole.whyOf({ code: "CAP", reason: "payment exceeds per-payment cap" }));
      await setCap("", /^Saved/); await need("the limit taken away", function () { return capNow() == null; });
    }
    // On the same page the agent is given an end, a week from now, and the end is taken away again.
    {
      var endIn = await need("the end of an agent", function () { return document.getElementById("agEndIn"); });
      var wk = new Date(Date.now() + 7 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      out.agentEnd = [document.getElementById("agEndSays").innerText.slice(0, 51)];
      type(endIn, wk); document.getElementById("agEndSet").click();
      await need("the end as the page says it", function () { return /^This agent may pay until /.test(document.getElementById("agEndSays").innerText) && document.getElementById("agEndNone"); });
      out.agentEnd.push(document.getElementById("agEndSays").innerText.replace(/until .*?\. After/, "until X. After").slice(0, 60), document.getElementById("agEndIn").value === wk ? "kept" : "the box shows " + document.getElementById("agEndIn").value);
      look("an agent with an end");
      document.getElementById("agEndNone").click();
      await need("the end taken away", function () { return !document.getElementById("agEndNone"); });
      // And hours of the day: set as offered (09:00 to 18:00), read, and taken away so that the rest of the walk can pay at any hour.
      out.agentHours = [document.getElementById("agHrSays").innerText.slice(0, 37)];
      document.getElementById("agHrSet").click();
      await need("the hours as the page says them", function () { return document.getElementById("agHrNone"); });
      out.agentHours.push(document.getElementById("agHrSays").innerText.replace(/ It is (inside|outside) those hours now.*$/, " It is $1 those hours now"));
      look("an agent with hours");
      // What the activity says of a refusal with the code PAUSED: a pause, a pause with an end, a time that ended and hours are told apart.
      {
        var wy = function (reason) { return window.__asfConsole.whyOf({ code: "PAUSED", reason: reason }).replace(/(until|at) (?!.*(until|at) ).+$/, "$1 WHEN"); };
        out.whyPaused = [wy("payments are paused by the owner"), wy("payments are paused by the owner until 2031-05-06T07:08:09.000Z"),
          wy("this agent is paused by the owner"), wy("this agent is paused by the owner until 2031-05-06T07:08:09.000Z"),
          wy("this agent was allowed to pay until 2021-05-06T07:08:09.000Z: ask the owner for more time"),
          window.__asfConsole.whyOf({ code: "PAUSED", reason: "this agent pays only between 09:00 and 18:00 on Mon Tue Wed Thu Fri; the firewall's clock says Sat 14:05" }),
          window.__asfConsole.whyOf({ code: "PAUSED", reason: "this agent pays only between 22:00 and 06:00; the firewall's clock says 14:05" }),
          /T07:08/.test(window.__asfConsole.whyOf({ code: "PAUSED", reason: "payments are paused by the owner until 2031-05-06T07:08:09.000Z" }))];
      }
      // The two usual hours, one press each; the page reads them back, and the boxes and the time fields follow.
      {
        var says = function () { return document.getElementById("agHrSays").innerText; };
        document.getElementById("agHrWork").click();
        await need("working days as the page says them", function () { return /between 09:00 and 18:00 on Mon Tue Wed Thu Fri,/.test(says()); });
        out.presets = [[1, 2, 3, 4, 5, 6, 0].map(function (d) { return document.getElementById("agHrD" + d).checked ? 1 : 0; }).join("")];
        document.getElementById("agHrNight").click();
        await need("nights as the page says them", function () { return /between 22:00 and 06:00, by the clock/.test(says()); });
        out.presets.push(document.getElementById("agHrFrom").value + "-" + document.getElementById("agHrTo").value, [1, 2, 3, 4, 5, 6, 0].map(function (d) { return document.getElementById("agHrD" + d).checked ? 1 : 0; }).join(""));
        look("an agent on nights");
        document.getElementById("agHrNone").click();
        await need("the hours taken away after the two presses", function () { return !document.getElementById("agHrNone"); });
      }
      // Another like it: with hours on the agent, a new one is made from its page and has the same budget and the same hours.
      {
        var LC = window.__asfConsole, src = document.getElementById("agLike").getAttribute("data-of");
        await LC.api.updateAgent(src, { hours: { from: "00:00", to: "23:59" } }); await LC.changed();
        await need("the card saying the hours are carried over", function () { var k = document.getElementById("agLike"); return k && /and its hours, under its own name/.test(k.innerText) ? k : null; });
        look("another agent like this one");
        type(document.getElementById("agLikeId"), "Not A Name"); document.getElementById("agLikeGo").click();
        var refusedName = (await need("why the name was refused", function () { var m = document.getElementById("agLikeMsg"); return m && m.innerText.trim() ? m : null; })).innerText.trim().length > 10;
        type(document.getElementById("agLikeId"), "like-it"); document.getElementById("agLikeGo").click();
        await need("the token of the agent made like this one", function () { return document.querySelector(".modal .tok"); });
        Array.prototype.filter.call(document.querySelectorAll(".modal button"), function (b) { return b.innerText.trim() === "Done"; })[0].click();
        var one = function (id) { return LC.S.state.agents.filter(function (a) { return a.id === id; })[0]; };
        await need("the new agent in the state", function () { return one("like-it"); });
        out.like = [refusedName, one("like-it").budget_usd === one(src).budget_usd, JSON.stringify(one("like-it").hours), one("like-it").paused === false || one("like-it").paused === undefined];
        await LC.api.updateAgent(src, { hours: null }); await LC.api.updateAgent("like-it", { hours: null }); await LC.changed();
        await need("no hours on either", function () { return !one(src).hours && !one("like-it").hours; });
        // Every limit is carried over, in the one request that makes the agent: nothing is set on it afterwards.
        var KEYS = ["cap_usd", "weekly_budget_usd", "monthly_budget_usd", "seller_daily_budget_usd", "hosts", "hours"], was = {}, realUpdate = LC.api.updateAgent, later = 0;
        KEYS.forEach(function (k) { was[k] = one(src)[k] == null ? null : one(src)[k]; });
        await LC.api.updateAgent(src, { cap_usd: "0.04", weekly_budget_usd: "40", monthly_budget_usd: "90", seller_daily_budget_usd: "0.10", hosts: ["data.example"], hours: { from: "00:00", to: "23:59" } }); await LC.changed();
        var press = async function (id) {
          await need("the card saying the sellers are carried over", function () { var k = document.getElementById("agLike"); return k && one(src).cap_usd === "0.04" && /the sellers it may pay and its hours/.test(k.innerText); });
          type(document.getElementById("agLikeId"), id); document.getElementById("agLikeGo").click();
          await need("the token of " + id, function () { return document.querySelector(".modal .tok"); });
          Array.prototype.filter.call(document.querySelectorAll(".modal button"), function (b) { return b.innerText.trim() === "Done"; })[0].click();
          await need(id + " in the state", function () { return one(id); });
        };
        LC.api.updateAgent = function (id) { if (id === "like-all") later++; return realUpdate.apply(LC.api, arguments); };
        await press("like-all");
        LC.api.updateAgent = realUpdate;
        out.likeAll = KEYS.map(function (k) { return JSON.stringify(one("like-all")[k]) === JSON.stringify(one(src)[k]) && one(src)[k] != null; }).concat(later === 0);
        await LC.api.revokeAgent("like-all"); await LC.api.updateAgent(src, was); await LC.changed();
        await need("the hours taken away from both", function () { return !one(src).hours && !one("like-it").hours && !document.getElementById("agHrNone"); });
      }
      // The firewall's clock is on the page (the real console), and the firewall's word about the hours wins over this browser's clock.
      var hc = document.getElementById("agHrClock");
      out.fwClock = [hc ? hc.innerText.replace(/\d\d:\d\d \(UTC[+\u2212][0-9:]+\)/, "HH:MM (ZONE)") : null,
        window.__asfConsole.offHours({ hours: { from: "00:00", to: "23:59" }, off_hours: true }), window.__asfConsole.offHours({ hours: { from: "00:00", to: "00:01" }, off_hours: false })];
      // The same hours on working days only: Saturday and Sunday unticked.
      document.getElementById("agHrD6").click(); document.getElementById("agHrD0").click();
      document.getElementById("agHrSet").click();
      await need("the days as the page says them", function () { return / on Mon Tue Wed Thu Fri,/.test(document.getElementById("agHrSays").innerText); });
      out.agentHours.push(document.getElementById("agHrSays").innerText.slice(0, 62), [1, 2, 3, 4, 5, 6, 0].map(function (d) { return document.getElementById("agHrD" + d).checked ? 1 : 0; }).join(""));
      look("an agent with hours on working days");
      document.getElementById("agHrNone").click();
      await need("the hours taken away", function () { return !document.getElementById("agHrNone"); });
    }
    // The same for sellers: a daily limit for every seller, set after they were paid, is not the one they were measured against.
    await nav("Rules");
    type(await need("the daily limit for one seller", function () { return document.getElementById("ruleHostDay"); }), "5.00");
    (await btn(/^Save rules$/)).click(); await need("saved", function () { return document.querySelector("main .okmsg"); });
    await nav("Report"); await need("the report", function () { return document.getElementById("repChg"); }); look("the report after the changes");
    out.limitsThen = (await need("the limits card", function () { return document.getElementById("repLim"); })).innerText;
    out.sellerLimitsThen = (await need("the sellers' limits card", function () { return document.getElementById("repSel"); })).innerText;
    // The same report as a file: what the page hands the browser to save is read here instead.
    var saved = null, make = URL.createObjectURL;
    URL.createObjectURL = function (b) { saved = b; return make.call(URL, b); };
    (await need("the CSV button", function () { var b = document.getElementById("repCsv"); return b && !b.disabled ? b : null; })).click();
    URL.createObjectURL = make;
    out.csv = saved ? await saved.text() : "";
    // The other theme, whichever this walk was not in.
    (await need("the theme button", function () { return document.getElementById("themeBtn"); })).click();
    out.theme = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    await nav("Overview"); look("Overview, the other theme");
    // Signing out (the real console only): the screen is put away and the browser no longer holds the token; pasted again, it opens.
    if (!out.demo) {
      var held = sessionStorage.getItem("asf-admin");
      var outB = await need("the Sign out button", function () { var b = document.getElementById("outBtn"); return b && !b.hidden ? b : null; });
      // A refresh is under way when the owner signs out: its answer is held back here and let go afterwards.
      var OC = window.__asfConsole, stateWas = OC.api.state, letGo, gate = new Promise(function (r) { letGo = r; }), heldBack = 0;
      OC.api.state = function () { return stateWas.call(OC.api).then(function (s) { heldBack++; return gate.then(function () { return s; }); }); };
      OC.changed();
      await need("an answer held back", function () { return heldBack; });
      outB.click(); OC.api.state = stateWas;
      var again = await need("the token box after signing out", function () { return document.getElementById("loginTok"); });
      out.signedOut = { said: document.querySelector(".login .sub").innerText.replace(/\s+/g, " ").trim().slice(0, 60), nav: !!document.querySelector("nav"), token: sessionStorage.getItem("asf-admin") === null ? "forgotten" : "kept", button: !document.getElementById("outBtn").hidden };
      look("signed out");
      letGo(); await sleep(2000); out.signedOut.stayed = !!document.getElementById("loginTok");      // no refresh brings the console back by itself
      again = document.getElementById("loginTok"); again.value = held; document.getElementById("loginGo").click();
      await need("the console again, after the token was pasted", function () { return document.querySelector("nav"); });
      out.signedIn = true;
      // Left open: the owner chooses 15 minutes on the Connect page; sixteen minutes without a touch later the page signs itself out and says why.
      document.querySelectorAll("nav button")[7].click();
      var idle = await need("the choice of when to sign out", function () { return document.getElementById("idleSel"); });
      idle.value = "15"; idle.dispatchEvent(new Event("change"));
      await need("what the choice means", function () { return document.getElementById("idleSays"); });
      out.idle = { says: document.getElementById("idleSays").innerText.slice(0, 16) };
      look("signing out when left open");
      await sleep(2500); out.idle.early = !document.querySelector("nav");                       // touched a moment ago: still in
      // The page's checker runs every two seconds, and at its first sight of a fresh sign-in it starts the time anew. On a slow
      // machine that can come after this line, so the old time is written again whenever the checker has put a new one there.
      // Here too a refresh is under way: its answer is held back until the page has signed itself out.
      var letGo2, gate2 = new Promise(function (r) { letGo2 = r; }), held2 = 0;
      OC.api.state = function () { return stateWas.call(OC.api).then(function (s) { held2++; return gate2.then(function () { return s; }); }); };
      OC.changed();
      await need("an answer held back while the page is left open", function () { return held2; });
      await need("the token box after being left open", function () {
        var box = document.getElementById("loginTok"); if (box) return box;
        if (Date.now() - Number(sessionStorage.getItem("asf-touched")) < 15 * 60000) sessionStorage.setItem("asf-touched", String(Date.now() - 16 * 60000));
        return null;
      });
      out.idle.said = document.querySelector(".login .sub").innerText.replace(/\s+/g, " ").trim().slice(0, 73);
      out.idle.token = sessionStorage.getItem("asf-admin") === null ? "forgotten" : "kept";
      OC.api.state = stateWas; letGo2(); await sleep(2000);
      out.idle.stayed = !!document.getElementById("loginTok") && !document.querySelector("nav");
      document.getElementById("loginTok").value = held; document.getElementById("loginGo").click();
      await need("the console again, after being left open", function () { return document.querySelector("nav"); });
      await sleep(4500); out.idle.back = !!document.querySelector("nav");                         // the old time does not sign the owner out again
      localStorage.removeItem("asf-idle");
      // Looking only: a view-only token is made, the owner signs out, and whoever pastes that token sees every page, is told
      // at the top that they are looking only, has no stop switch, and is told why when they press something that would change the firewall.
      await nav("Connect");
      (await need("Make a view-only token, to sign in with", function () { var b = document.getElementById("viewMake"); return b && /Make/.test(b.innerText) ? b : null; })).click();
      var viewTok = (await need("the view-only token to sign in with", function () { return document.querySelector(".modal .tok"); })).innerText.trim();
      Array.prototype.filter.call(document.querySelectorAll(".modal button"), function (b) { return b.innerText.trim() === "Done"; })[0].click();
      // An agent whose time ended a moment ago: the owner is offered One more day on the first page, the viewer is not.
      var va = window.__asfConsole.S.state.agents.filter(function (a) { return !a.revoked; })[0].id;
      await window.__asfConsole.api.updateAgent(va, { ends_ms: Date.now() + 1200 }); await sleep(1300); await window.__asfConsole.changed(); await nav("Overview");
      var ownerOffered = !!(await need("One more day, offered to the owner", function () { return document.getElementById("stDay-" + va); }));
      document.getElementById("outBtn").click();
      (await need("the token box, for the view-only token", function () { return document.getElementById("loginTok"); })).value = viewTok; document.getElementById("loginGo").click();
      var vb = await need("the bar that says looking only", function () { return document.getElementById("viewBar"); }), barSays = vb.innerText.replace(/\s+/g, " ").trim().slice(0, 68);
      var vcard = await need("the card of agents that cannot pay, as the viewer sees it", function () { return document.getElementById("stoppedCard"); });
      var offered = [ownerOffered, /Its time ended at /.test(vcard.innerText.replace(/\s+/g, " ")), vcard.querySelectorAll("button").length];
      // The same for an agent that still pays and has an hour left: the viewer sees until when, and no button. The end is set with the owner's token.
      var ownPut = await fetch("/admin/agents/" + encodeURIComponent(va), { method: "PUT", headers: { authorization: "Bearer " + held, "content-type": "application/json" }, body: JSON.stringify({ ends_ms: Date.now() + 3600000 }) });
      var scard = await need("the card of agents about to end, as the viewer sees it", function () { return document.getElementById("soonCard"); });
      offered.push(ownPut.status, /May pay until /.test(scard.innerText), scard.querySelectorAll("button").length);
      out.looking = { bar: barSays, stop: !document.getElementById("stopBtn").hidden, card: !!document.getElementById("viewCard"), offered: offered };
      look("looking only");
      var seenPages = 0;
      for (var vp of ["Overview", "Approvals", "Activity", "Agents", "Sellers", "Report", "Rules", "Connect"]) { await nav(vp); await sleep(300); if (document.getElementById("viewBar") && document.querySelector("main").innerText.length > 200) seenPages++; look("looking only: " + vp); }
      out.looking.pages = seenPages;
      await nav("Agents");
      (await need("a Pause button on the Agents page", function () { return document.querySelector("[id^=agPause-]"); })).click();
      out.looking.refused = (await need("why the press was refused", function () { var m = /can look and change nothing[^.\n]*/.exec(document.querySelector("main").innerText); return m ? m[0].trim() : null; }));
      out.looking.changed = Array.prototype.some.call(document.querySelectorAll("main .tag"), function (x) { return x.innerText === "PAUSED"; });
      look("a press refused while looking only");
      document.getElementById("outBtn").click();
      (await need("the token box, for the admin token again", function () { return document.getElementById("loginTok"); })).value = held; document.getElementById("loginGo").click();
      await need("the owner's console again", function () { return document.querySelector("nav") && !document.getElementById("viewBar"); });
      await window.__asfConsole.api.updateAgent(va, { ends_ms: null }); await window.__asfConsole.changed();
      await nav("Connect");
      (await need("Take it away", function () { return document.getElementById("viewGone"); })).click();
      await need("the view-only token taken away again", function () { return !document.getElementById("viewSays"); });
    }
    // The token for looking only, on the Connect page: made (shown once), said to be in use, replaced, taken away.
    {
      await nav("Connect");
      (await need("Make a view-only token", function () { var b = document.getElementById("viewMake"); return b && /Make/.test(b.innerText) ? b : null; })).click();
      var shown = await need("the view-only token, shown once", function () { return document.querySelector(".modal .tok"); });
      out.viewer = { shown: out.demo ? shown.innerText.slice(0, 20) : /^[0-9a-f]{64}$/.test(shown.innerText.trim()) ? "64 hex" : shown.innerText.slice(0, 20), heading: document.querySelector(".modal h2").innerText };
      look("the view-only token, shown once");
      Array.prototype.filter.call(document.querySelectorAll(".modal button"), function (b) { return b.innerText.trim() === "Done"; })[0].click();
      out.viewer.says = (await need("since when the view-only token is in use", function () { return document.getElementById("viewSays"); })).innerText.slice(0, 39);
      out.viewer.buttons = [document.getElementById("viewMake").innerText, document.getElementById("viewGone").innerText];
      look("a view-only token in use");
      document.getElementById("viewGone").click();
      await need("the view-only token taken away", function () { var b = document.getElementById("viewMake"); return b && /Make/.test(b.innerText) && !document.getElementById("viewSays"); });
    }
    // An agent paused for an hour is on the first page with the reason, and under its tag in the Agents list; resumed, it is on neither.
    {
      await nav("Agents");
      var pb = await need("a Pause button for the first page's list", function () { return [].slice.call(document.querySelectorAll("[id^=agPause-]")).filter(function (b) { return b.innerText.trim() === "Pause"; })[0]; });
      var who = pb.id.slice(8); pb.click();
      (await need("the paused agent's page link", function () { return [].slice.call(document.querySelectorAll("main a.lnk")).filter(function (x) { return x.getAttribute("href") === "#agent/" + encodeURIComponent(who) || x.innerText.trim() === who; })[0]; })).click();
      (await need("Resume in 1 hour, on the agent's page", function () { return document.getElementById("agResume60"); })).click();
      await need("when the agent resumes", function () { var n = document.getElementById("agPausedNote"); return n && /resumes by itself at /.test(n.innerText); });
      look("an agent paused for an hour");
      await nav("Overview");
      var sc = await need("the card of agents that cannot pay", function () { return document.getElementById("stoppedCard"); });
      out.stopped = { card: sc.innerText.replace(/\s+/g, " ").trim().replace(who, "WHO").replace(/resumes at .*? Nothing/, "resumes at X Nothing").slice(0, 64) };
      look("the first page with an agent that cannot pay");
      await nav("Agents");
      var row = await need("the paused agent's row", function () { return [].slice.call(document.querySelectorAll("main tbody tr")).filter(function (r) { return r.querySelector("#agPause-" + CSS.escape(who)); })[0]; });
      out.stopped.row = /PAUSED\s+paused, resumes at /.test(row.innerText);
      // Resumed from the first page, with the button next to its name.
      await nav("Overview");
      (await need("Resume, in the card of agents that cannot pay", function () { return document.getElementById("stRes-" + who); })).click();
      await need("the card gone once the agent is resumed", function () { return !document.getElementById("stoppedCard"); });
      out.stopped.gone = !window.__asfConsole.S.state.agents.filter(function (a) { return a.id === who; })[0].paused;
      // An agent whose time ended a moment ago is given one more day from the same card.
      await window.__asfConsole.api.updateAgent(who, { ends_ms: Date.now() + 1200 }); await sleep(1300); await window.__asfConsole.changed();
      var md = await need("One more day, in the card of agents that cannot pay", function () { return document.getElementById("stDay-" + who); });
      out.stopped.ended = document.getElementById("stoppedCard").innerText.replace(/\s+/g, " ").indexOf("Its time ended at ") > 0;
      // The demo's pretend firewall writes the end into the list of changes at once (the real one does at its half-minute tick).
      if (out.demo) out.demoEndTold = (await window.__asfConsole.api.changes()).changes.filter(function (c) { return c.key === "ended" && c.agent === who; }).length;
      look("the first page with an agent whose time ended");
      md.click();
      await need("the card gone once the agent has a day more", function () { return !document.getElementById("stoppedCard"); });
      var left = window.__asfConsole.S.state.agents.filter(function (a) { return a.id === who; })[0].ends_ms - Date.now();
      out.stopped.day = left > 86000000 && left <= 86400000;
      // With a day left it is named on the first page as ending within a day; one press there moves the end a day later, and the card goes.
      var soonC = await need("the card of agents whose time ends within a day", function () { return document.getElementById("soonCard"); });
      out.soon = [soonC.innerText.replace(/\s+/g, " ").trim().replace(who, "WHO").replace(/until .*? One more/, "until X One more").slice(0, 78)];
      look("the first page with an agent whose time ends within a day");
      var endWas = window.__asfConsole.S.state.agents.filter(function (a) { return a.id === who; })[0].ends_ms;
      document.getElementById("snDay-" + who).click();
      await need("the card gone once the end is two days away", function () { return !document.getElementById("soonCard"); });
      out.soon.push(window.__asfConsole.S.state.agents.filter(function (a) { return a.id === who; })[0].ends_ms - endWas);
      await window.__asfConsole.api.updateAgent(who, { ends_ms: null }); await window.__asfConsole.changed();
    }
    // The backup: an agent's hours and its own limit for a single payment are in the downloaded file, and Restore brings both back after they were taken away.
    {
      var C = window.__asfConsole, ag0 = C.S.state.agents.filter(function (a) { return !a.revoked; })[0].id;
      await C.api.updateAgent(ag0, { hours: { from: "00:00", to: "23:59" }, cap_usd: "0.03" }); await C.changed();
      await need("the hours in the state", function () { return C.S.state.agents.filter(function (a) { return a.id === ag0; })[0].hours; });
      var saved = JSON.stringify(C.rulesDoc());
      // A file saved by an earlier version does not name the limit, and then says nothing about it.
      var older = JSON.parse(saved); delete older.agents[ag0].cap_usd; var olderSays = C.rulesDiff(JSON.stringify(older)).changes.length;
      await C.api.updateAgent(ag0, { hours: null, cap_usd: null }); await C.changed();
      await need("the hours gone from the state", function () { return !C.S.state.agents.filter(function (a) { return a.id === ag0; })[0].hours; });
      await nav("Rules");
      var fi = await need("the file field of the backup card", function () { return document.getElementById("bkFile"); });
      var dt = new DataTransfer(); dt.items.add(new File([saved], "agent-spend-rules.json", { type: "application/json" })); fi.files = dt.files; fi.dispatchEvent(new Event("change", { bubbles: true }));
      var df = await need("what the file would change", function () { return document.getElementById("bkDiff"); });
      out.backup = { diff: df.innerText.replace(/\s+/g, " ").replace(ag0, "WHO").replace(/ \u00b7 saved \S+/i, "").replace(ag0, "WHO"), older: olderSays };
      look("a restore about to bring an agent's hours back");
      document.getElementById("bkApply").click();
      await need("the restore said done", function () { var m = document.getElementById("bkMsg"); return m && /^Restored\./.test(m.innerText); });
      out.backup.hours = C.S.state.agents.filter(function (a) { return a.id === ag0; })[0].hours;
      out.backup.cap = C.S.state.agents.filter(function (a) { return a.id === ag0; })[0].cap_usd;
      await C.api.updateAgent(ag0, { hours: null, cap_usd: null }); await C.changed();
    }
    // A new agent for one week: created with its end, which the Agents list says under its tag.
    {
      await nav("Agents");
      type(await need("the name of a new agent", function () { return document.getElementById("wzId"); }), "for-a-week");
      type(document.getElementById("wzFor"), "7");
      (await btn(/^Create agent$/)).click();
      await need("the new agent's token", function () { return document.querySelector(".modal .tok"); });
      Array.prototype.filter.call(document.querySelectorAll(".modal button"), function (b) { return b.innerText.trim() === "Done"; })[0].click();
      var nr = await need("the new agent's row", function () { return [].slice.call(document.querySelectorAll("main tbody tr")).filter(function (r) { return r.querySelector("#agPause-for-a-week"); })[0]; });
      out.forAWeek = /ACTIVE\s+until /.test(nr.innerText) ? "active, with an end" : nr.innerText.replace(/\s+/g, " ").slice(0, 120);
      look("a new agent for one week");
    }
    // The stop switch with an end: paused, told to resume in 15 minutes, told to stay paused, resumed by hand.
    {
      var haltSays = function () { var t = document.getElementById("haltText"); return t ? t.innerText.replace(/\s+/g, " ").trim().slice(0, 78) : ""; };
      (await need("the Pause all payments button", function () { var b = document.getElementById("stopBtn"); return b && !b.hidden ? b : null; })).click();
      (await need("Resume in 15 minutes", function () { return document.getElementById("resume15"); })).click();
      await need("the time payments resume at", function () { return /resume by themselves at /.test(haltSays()); });
      out.pauseEnd = [haltSays().replace(/ at .*$/, " at")];
      look("paused with an end");
      // What an agent is told when it asks to pay now: the reason, and the same moment the owner's page shows.
      {
        var PC = window.__asfConsole, pa = PC.S.state.agents.filter(function (a) { return !a.revoked; })[0].id;
        var told = (await PC.api.act(pa, "loopbuy")).text.replace(" \u00b7 ", ": "), iso = (/until (\S+Z)/.exec(told) || [])[1];
        out.pauseTold = [told.replace(iso, "T").slice(0, 60), iso === new Date(PC.S.state.paused_until_ms).toISOString()];
      }
      (await need("Stay paused until I resume", function () { return document.getElementById("resumeNever"); })).click();
      await need("the pause without an end", function () { return /until you resume/.test(haltSays()) && !document.getElementById("resumeNever"); });
      out.pauseEnd.push(haltSays().slice(0, 49));
      document.getElementById("resumeBtn").click();
      await need("payments resumed", function () { return !document.getElementById("halt"); });
    }
    // Last, because nothing comes after it: the firewall stops accepting the page's token (the real console only).
    // The numbers are put away, the token is forgotten, and the owner is asked for the new one and told why.
    if (!out.demo) {
      var ask2 = window.fetch; window.fetch = function () { return Promise.resolve(new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } })); };
      var box = await need("the box for the new token", function () { return document.getElementById("loginTok"); });
      out.shutOut = document.querySelector(".login .sub").innerText.replace(/\s+/g, " ").trim();
      out.shutOutLeft = { nav: !!document.querySelector("nav"), token: sessionStorage.getItem("asf-admin") === null ? "forgotten" : "kept", pause: !document.getElementById("stopBtn").hidden };
      look("the token no longer accepted"); window.fetch = ask2;
    }
  } catch (e) {
    // What was on the screen when it stopped, for whoever reads the failure.
    out.threw = String(e && e.message || e) + " | buttons: " + buttons(document.querySelector("main")).map(function (x) { return x.innerText.trim().slice(0, 24); }).slice(0, 30).join(", ") + " | " + ((document.querySelector("main .err") || {}).innerText || "");
  }
  out.rules = (document.querySelector("meta[http-equiv=Content-Security-Policy]") || { content: "" }).content;
  out.asked = performance.getEntriesByType("resource").length;
  // window.__stopped is kept by test/walk.test.ts from before the page's first line ran.
  (window.__stopped || []).slice(0, 10).forEach(function (x) { out.findings.push("the page's own rules stopped it: " + x); });
  performance.getEntriesByType("resource").forEach(function (e) { if (e.name.indexOf(location.origin + "/") !== 0 && !/^(data|blob):/.test(e.name)) out.findings.push("the console asked somewhere else for " + e.name.slice(0, 100)); });
  return JSON.stringify(out);
})()
