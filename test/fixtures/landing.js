// Runs inside the landing page (docs/index.html) in a headless browser: test/walk.test.ts.
// Presses what a visitor would press and collects what is broken: a link that leads nowhere, a picture that did not load,
// a script error, a programming slip in the text and, on a phone-sized screen, anything that reaches past the edge.
(async function () {
  var out = { findings: [], errors: [], repoPaths: [], pressed: 0, pictures: 0, links: 0 };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.addEventListener("error", function (e) { out.errors.push(String(e.message || (e.target && (e.target.src || e.target.href)) || "error").slice(0, 200)); }, true);
  window.addEventListener("unhandledrejection", function (e) { out.errors.push("rejection: " + String((e.reason && e.reason.message) || e.reason).slice(0, 200)); });
  // Waits for something to be there. The limit is a guard against hanging, not a statement about speed.
  var need = async function (what, get) { window.__at = what; for (var i = 0; i < 600; i++) { var v = get(); if (v) return v; await sleep(50); } throw new Error("never appeared: " + what); };
  var SLIP = /[^\n]*(\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b|\bInfinity\b)[^\n]*/gi;
  // The page quotes such words where it describes what its own tests look for: those boxes say so and are left out.
  var readable = function () { var t = document.body.innerText; [].slice.call(document.querySelectorAll("[data-quotes-slips]")).forEach(function (el) { t = t.split(el.innerText).join(""); }); return t; };
  var slips = function (where) { var m = readable().match(SLIP); if (m) m.slice(0, 5).forEach(function (line) { out.findings.push(where + ": " + line.trim().slice(0, 160)); }); };
  var wide = function (where) {
    if (!window.__PHONE) return;
    var w = window.innerWidth, page = document.documentElement.scrollWidth;
    out.width = w;
    if (page > w + 1) out.findings.push(where + ": the page scrolls sideways (" + page + " wide on a " + w + " screen)");
  };
  try {
    slips("as loaded"); wide("as loaded");
    // What a visitor's browser has fetched before they scroll or press anything: the page, its scripts, and whatever
    // picture or frame the browser thought near enough to start on.
    await sleep(1500);
    var nav0 = performance.getEntriesByType("navigation")[0], got = performance.getEntriesByType("resource").map(function (e) { return { name: e.name.replace(location.origin, "").split("?")[0], bytes: e.encodedBodySize || e.decodedBodySize || 0 }; });
    got.unshift({ name: "the page itself", bytes: nav0 ? nav0.encodedBodySize || nav0.decodedBodySize : 0 });
    got.sort(function (a, b) { return b.bytes - a.bytes; });
    out.weight = { total: got.reduce(function (t, e) { return t + e.bytes; }, 0), files: got.length, heaviest: got.slice(0, 4).map(function (e) { return e.name + " " + Math.round(e.bytes / 1024) + " KB"; }) };
    // A picture says how large it is before it arrives (so the page does not jump), and one further down waits to be scrolled to.
    [].slice.call(document.images).forEach(function (im) {
      var src = im.getAttribute("src");
      if (!im.getAttribute("width") || !im.getAttribute("height")) out.findings.push("the picture " + src + " does not say how large it is");
      if (im.getBoundingClientRect().top > window.innerHeight && im.getAttribute("loading") !== "lazy") out.findings.push("the picture " + src + " is below the first screen and is fetched at once");
    });
    // 0. what a link to this page is shown with when it is passed on, and the mark in the browser's tab
    var meta = function (sel) { var m = document.head.querySelector(sel); return m ? (m.getAttribute("content") || m.getAttribute("href") || "").trim() : ""; };
    var head = out.head = { title: document.title, description: meta('meta[name="description"]'), ogTitle: meta('meta[property="og:title"]'), ogDescription: meta('meta[property="og:description"]'), image: meta('meta[property="og:image"]'), alt: meta('meta[property="og:image:alt"]'), card: meta('meta[name="twitter:card"]'), icon: meta('link[rel="icon"]'), lang: document.documentElement.lang };
    var miss = function (what, bad) { if (bad) out.findings.push("the page's head: " + what); };
    miss("the title is " + head.title.length + " letters long (10 to 70 fit a preview)", head.title.length < 10 || head.title.length > 70);
    miss("the description is " + head.description.length + " letters long (50 to 160 fit a search result)", head.description.length < 50 || head.description.length > 160);
    miss("no title, description or large card for a preview", !head.ogTitle || !head.ogDescription || head.card !== "summary_large_image");
    miss("no words for the preview's picture", head.alt.length < 20);
    miss("no mark for the browser's tab", !head.icon);
    miss("the language of the page is not said", !head.lang);
    if (!head.image) miss("no picture for a preview", true);
    else { var pic = new Image(); pic.src = head.image.replace("https://dyzdy00-prog.github.io/agent-spend-firewall/", ""); /* the tag needs its full public address; the file is the one here */ await new Promise(function (r) { pic.onload = r; pic.onerror = r; }); head.imageSize = pic.naturalWidth + "x" + pic.naturalHeight; miss("the preview's picture " + head.image + " is " + head.imageSize + ", not the 1200x630 its tags say", head.imageSize !== meta('meta[property="og:image:width"]') + "x" + meta('meta[property="og:image:height"]') || head.imageSize !== "1200x630"); }
    // 1. links: a part of this page must exist, a page of this site must answer, a file in the repository is checked by the test
    var links = [].slice.call(document.querySelectorAll("a[href]"));
    out.links = links.length;
    var sample = document.getElementById("samplePdf"); out.sample = sample ? { text: sample.innerText.trim(), to: sample.getAttribute("href") } : null;
    var busier = document.querySelector('a[href="console/index.html?many"]'); out.busier = busier ? busier.innerText.trim() : "";
    for (var i = 0; i < links.length; i++) {
      var raw = links[i].getAttribute("href"), text = links[i].innerText.trim().slice(0, 40) || raw;
      if (raw === "#") continue;                                           // the name in the corner: back to the top
      if (raw.charAt(0) === "#") { if (!document.getElementById(raw.slice(1))) out.findings.push("link “" + text + "”: no part of the page is called " + raw); continue; }
      var repo = /^https:\/\/github\.com\/dyzdy00-prog\/agent-spend-firewall\/(?:blob|tree)\/main\/([^?#]+)/.exec(raw);
      if (repo) { out.repoPaths.push(repo[1]); continue; }
      if (/^https?:/.test(raw)) continue;                                  // other sites are not asked from a test
      var r = await fetch(raw.split("#")[0], { method: "GET" });
      if (!r.ok) out.findings.push("link “" + text + "”: " + raw + " answered " + r.status);
    }
    // 2. pictures
    var check = function (where) { [].slice.call(document.images).forEach(function (im) { if (im.complete && im.naturalWidth === 0) out.findings.push(where + ": the picture " + im.getAttribute("src") + " did not load"); }); };
    // A picture further down is fetched when it is scrolled to: each is brought into view, then waited for.
    for (var pi = 0; pi < document.images.length; pi++) { document.images[pi].scrollIntoView({ block: "center" }); await sleep(150); }
    await need("the pictures", function () { return [].slice.call(document.images).every(function (im) { return im.complete && im.naturalWidth > 0 || im.complete; }); });
    out.pictures = document.images.length; check("as loaded");
    // 3. the scene at the top: every button, then a new hour
    var acts = [].slice.call(document.querySelectorAll("button.act[data-a]"));
    for (var a = 0; a < acts.length; a++) { acts[a].scrollIntoView({ block: "center" }); acts[a].click(); out.pressed++; await sleep(acts[a].getAttribute("data-a") === "loop" ? 2500 : 900); }
    slips("after the scene's buttons"); wide("after the scene's buttons"); window.__still("while the scene plays", out);
    var reset = document.getElementById("reset"); if (reset) { reset.click(); out.pressed++; await sleep(300); }
    // 4. the tour: every picture
    var tour = [].slice.call(document.querySelectorAll(".tnav button"));
    for (var t = 0; t < tour.length; t++) {
      tour[t].scrollIntoView({ block: "center" }); tour[t].click(); out.pressed++;
      var want = "shots/" + tour[t].getAttribute("data-shot") + ".jpg";
      await need("the tour picture " + want, function () { var im = document.getElementById("timg"); return im && im.getAttribute("src") === want && im.complete; });
      var tim = document.getElementById("timg");
      if (tim.naturalWidth === 0) out.findings.push("tour: the picture " + want + " did not load");
      // Nobody is sent a picture far bigger than their screen can show: at most 2.2 times as many dots across as it fills.
      var dots = Math.round(tim.getBoundingClientRect().width * window.devicePixelRatio);
      // (With two sizes on offer naturalWidth is in the page's own pixels, so the file's width is read off its name.)
      var sent = (tim.currentSrc || want).split("/").slice(-2).join("/"), across = tim.srcset ? (/small\//.test(sent) ? 1180 : 2360) : tim.naturalWidth;
      out.tourPicture = sent + ", " + across + " wide for " + dots + " dots";
      if (across > dots * 2.2 && !out.tooBig) { out.tooBig = true; out.findings.push("tour: the picture " + sent + " is " + across + " wide and fills " + dots + " dots of this screen"); }
    }
    // 5. the recording of the live run
    var play = document.getElementById("recPlay"); if (play) { play.scrollIntoView({ block: "center" }); play.click(); out.pressed++; await sleep(1500); }
    // 5b. "Check these transactions on chain now", when the test stands in for the testnet node: once with receipts that
    // match the recording, and once more with one receipt that names another seller and one question left unanswered.
    var cb = document.getElementById("chainBtn");
    if (window.__OUTSIDE && cb) {
      var lines = function () { return [].slice.call(document.querySelectorAll("#chain .cr .st")).map(function (x) { return x.textContent.trim(); }); };
      out.chainBefore = lines();
      for (var round = 0; round < 2; round++) {
        cb.scrollIntoView({ block: "center" }); cb.click(); out.pressed++;
        await need("the answer from the chain, round " + (round + 1), function () { return !cb.disabled && /confirmed on chain|Check again/.test(cb.textContent); });
        out["chain" + (round + 1)] = { button: cb.textContent.trim(), lines: lines() };
        slips("after the chain was asked, round " + (round + 1)); wide("after the chain was asked, round " + (round + 1));
      }
    }
    // 6. every part of the page, top to bottom
    var parts = [].slice.call(document.querySelectorAll("section[id]"));
    out.parts = parts.length;
    for (var p = 0; p < parts.length; p++) { parts[p].scrollIntoView(); await sleep(120); }
    check("at the end"); slips("at the end"); wide("at the end");
    out.tourBytes = performance.getEntriesByType("resource").filter(function (e) { return /\/shots\//.test(e.name); }).reduce(function (t, e) { return t + (e.encodedBodySize || e.transferSize || 0); }, 0);
    // Every text against what is behind it, once everything that fades in as the page is scrolled has done so.
    [].slice.call(document.querySelectorAll(".rv")).forEach(function (el) { el.classList.add("in"); });
    await sleep(2400);
    window.__faint("once everything is shown", out);
    // The page keeps to itself: what its own rules had to stop (kept by test/walk.test.ts from before its first line), and
    // anything it fetched from an address that is neither its own nor the one testnet node it names.
    out.rules = (document.querySelector("meta[http-equiv=Content-Security-Policy]") || { content: "" }).content;
    (window.__stopped || []).slice(0, 10).forEach(function (x) { out.findings.push("the page's own rules stopped it: " + x); });
    performance.getEntriesByType("resource").forEach(function (e) { if (e.name.indexOf(location.origin + "/") !== 0 && e.name.indexOf("https://sepolia.base.org") !== 0 && !/^(data|blob):/.test(e.name)) out.findings.push("the page asked somewhere else for " + e.name.slice(0, 100)); });
    window.__named("once everything is shown", out);
    window.__cut("once everything is shown", out);
    window.__focused("once everything is shown", out);
    window.__touch("once everything is shown", out);
    window.__order("once everything is shown", out);
    window.__still("once everything is shown", out);
    if (window.__PHONE) {
      [].slice.call(document.querySelectorAll("section *")).some(function (el) {
        var r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.right <= (window.__PHONE === true ? window.innerWidth : window.__PHONE) + 2) return false;
        for (var q = el.parentElement; q && q !== document.body; q = q.parentElement) { var o = getComputedStyle(q).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return false; }
        out.findings.push("reaches past the screen: <" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.split(" ")[0] : "") + "> to " + Math.round(r.right) + " of " + (window.__PHONE === true ? window.innerWidth : window.__PHONE) + ", in #" + ((el.closest("section[id]") || {}).id || "?"));
        return out.findings.length > 8;
      });
    }
  } catch (e) { out.threw = String(e && e.message || e); }
  return JSON.stringify(out);
})()
