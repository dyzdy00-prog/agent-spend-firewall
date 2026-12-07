// Runs inside the console in a headless browser (test/walk.test.ts): the demo console (docs/console/index.html?still),
// and the real console of a practice firewall started for the test.
// Presses every practice button as each agent, opens every screen, performs the owner's actions,
// and collects any text that is plainly a programming slip shown to the owner.
(async function () {
  var out = { screens: [], findings: [], errors: [] };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message).slice(0, 200)); });
  window.addEventListener("unhandledrejection", function (e) { out.errors.push("rejection: " + String((e.reason && e.reason.message) || e.reason).slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { for (var i = 0; i < 600; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
  // Any letter case: a card's small heading is drawn in capitals, and innerText gives "2 UNDEFINED".
  var SLIP = /[^\n]*(\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b|\bInfinity\b)[^\n]*/gi;
  var look = function (name) {
    var t = document.body.innerText, m = t.match(SLIP);
    out.screens.push(name);
    if (m) m.slice(0, 5).forEach(function (line) { out.findings.push(name + ": " + line.trim().slice(0, 160)); });
    if (window.__PHONE) { out.width = window.innerWidth; wide(name); }
    faint(name);
  };
  // Text must stand out from what is behind it, in either theme: a colour written for the light theme and left in the dark one
  // is the slip this is for. 4.5 to 1 is what ordinary text is asked to have (WCAG AA). A disabled button is left out.
  var rgba = function (s) { var m = /^rgba?\(([^)]+)\)$/.exec(s); if (!m) return null; var p = m[1].split(/[,\s\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  var over = function (top, under) { var a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; };
  var lum = function (c) { var f = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  // The colour behind an element's text and how see-through the element is; null where a picture or a gradient is behind it.
  var behind = function (el) {
    var layers = [], op = 1;
    for (var p = el; p; p = p.parentElement) {
      var cs = getComputedStyle(p); op *= Number(cs.opacity);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return null;
      var c = rgba(cs.backgroundColor); if (!c) return null;
      if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    var bg = layers.length && layers[layers.length - 1][3] >= 1 ? layers.pop() : [255, 255, 255, 1];
    while (layers.length) bg = over(layers.pop(), bg);
    return { bg: bg, op: op };
  };
  var faintSeen = {};
  var faint = function (name) {
    out.textsMeasured = out.textsMeasured || 0;
    [].slice.call(document.body.querySelectorAll("*")).forEach(function (el) {
      if (el instanceof SVGElement || el.closest("svg") || el.closest("[disabled]") || /^(SCRIPT|STYLE|OPTION)$/.test(el.tagName)) return;
      var own = [].slice.call(el.childNodes).filter(function (n) { return n.nodeType === 3 && n.nodeValue.trim(); }).map(function (n) { return n.nodeValue.trim(); }).join(" ");
      if (!own || !el.getClientRects().length) return;
      var cs = getComputedStyle(el); if (cs.visibility === "hidden") return;
      var fg = rgba(cs.color), b = behind(el); if (!fg || !b) return;
      fg = over([fg[0], fg[1], fg[2], fg[3] * b.op], b.bg);
      var l1 = lum(fg), l2 = lum(b.bg), ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      out.textsMeasured++;
      if (out.leastContrast === undefined || ratio < out.leastContrast) out.leastContrast = Math.round(ratio * 100) / 100;
      if (ratio >= 4.5) return;
      var key = el.tagName + "." + el.className + "|" + cs.color + "|" + b.bg.map(Math.round).join(",");
      if (faintSeen[key] || Object.keys(faintSeen).length >= 12) return;
      faintSeen[key] = true;
      out.findings.push(name + ": hard to read: “" + own.slice(0, 40) + "” in <" + el.tagName.toLowerCase() + (typeof el.className === "string" && el.className ? "." + el.className.split(" ").join(".") : "") + ">, " + cs.color + " on rgb(" + b.bg.slice(0, 3).map(Math.round).join(", ") + "), " + (Math.round(ratio * 10) / 10) + " to 1");
    });
  };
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
    // 2. every page
    var pages = ["Overview", "Approvals", "Activity", "Agents", "Sellers", "Report", "Rules", "Connect"];
    for (var p = 0; p < pages.length; p++) {
      await nav(pages[p]);
      if (pages[p] === "Report") await need("the report", function () { return document.getElementById("repWhy"); });
      await need("the heading of " + pages[p], function () { return document.querySelector("main h1"); });
      look(pages[p]);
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
    await nav("Agents"); await sleep(300);
    var watch = DEMO ? await need("a watch", function () { return document.querySelector("#watches tr.clk"); }) : document.querySelector("#watches tr.clk");
    if (watch) { watch.click(); await need("a crumb", function () { return document.querySelector("main .crumb"); }); look("a watch"); }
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
    // The same for sellers: a daily limit for every seller, set after they were paid, is not the one they were measured against.
    await nav("Rules");
    type(await need("the daily limit for one seller", function () { return document.getElementById("ruleHostDay"); }), "5.00");
    (await btn(/^Save rules$/)).click(); await need("saved", function () { return document.querySelector("main .okmsg"); });
    await nav("Report"); await need("the report", function () { return document.getElementById("repChg"); }); look("the report after the changes");
    out.limitsThen = (await need("the limits card", function () { return document.getElementById("repLim"); })).innerText;
    out.sellerLimitsThen = (await need("the sellers' limits card", function () { return document.getElementById("repSel"); })).innerText;
    // The other theme, whichever this walk was not in.
    (await need("the theme button", function () { return document.getElementById("themeBtn"); })).click();
    out.theme = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    await nav("Overview"); look("Overview, the other theme");
  } catch (e) {
    // What was on the screen when it stopped, for whoever reads the failure.
    out.threw = String(e && e.message || e) + " | buttons: " + buttons(document.querySelector("main")).map(function (x) { return x.innerText.trim().slice(0, 24); }).slice(0, 30).join(", ") + " | " + ((document.querySelector("main .err") || {}).innerText || "");
  }
  return JSON.stringify(out);
})()
