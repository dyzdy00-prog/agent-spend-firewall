// Shared by the walks (test/walk.test.ts puts it in front of them, after contrast.js): window.__focused(name, out)
// puts the keyboard's focus on every kind of button, link, box and menu on the screen and adds to out.findings each one
// that shows no ring around itself, or a ring too faint to see (3 to 1 against what is behind it, WCAG's measure for
// marks that are not text), and everything a mouse can press that the Tab key cannot reach.
(function () {
  var K = window.__colour, said = {};
  var SEL = "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex='-1'])";
  var whatOf = function (el) { return "<" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.split(" ").join(".") : "") + ">"; };
  var kindOf = function (el) { return el.tagName + "." + (typeof el.className === "string" ? el.className : "") + "." + (el.getAttribute("type") || "") + "." + (el.parentElement ? el.parentElement.className : ""); };
  var shown = function (el) { return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"; };
  // The ring an element or one of the two boxes around it draws: its colour, and the element that draws it.
  var rings = function (el) {
    var r = [];
    for (var p = el, d = 0; p && d < 3; p = p.parentElement, d++) {
      var s = getComputedStyle(p);
      r.push(s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2 ? s.outlineColor : s.boxShadow !== "none" ? s.boxShadow : "");
    }
    return r;
  };
  var say = function (out, key, text) { if (said[key] || Object.keys(said).length >= 30) return; said[key] = true; out.findings.push(text); };
  // window.__touch(name, out), on a phone-sized screen: everything a finger presses is at least 24 by 24 (WCAG 2.2's
  // smallest target). A link in the middle of a sentence is as tall as its line and is left out; a tick box counts with its label.
  window.__touch = function (name, out) {
    if (!window.__PHONE) return;
    out.targets = out.targets || 0; out.smallestTarget = out.smallestTarget || 999;
    [].slice.call(document.querySelectorAll(SEL)).forEach(function (el) {
      if (!shown(el) || el.disabled) return;
      var box = (el.type === "checkbox" || el.type === "radio") && el.closest("label") ? el.closest("label") : el;
      if (el.tagName === "A" && getComputedStyle(el).display === "inline" && [].slice.call(el.parentElement.childNodes).some(function (n) { return n.nodeType === 3 && n.nodeValue.trim(); })) return;
      var r = box.getBoundingClientRect(), least = Math.round(Math.min(r.width, r.height));
      out.targets++; out.smallestTarget = Math.min(out.smallestTarget, least);
      if (least < 24) say(out, "touch " + kindOf(el), name + ": too small for a finger: " + whatOf(el) + " “" + (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 30) + "” is " + Math.round(r.width) + " by " + Math.round(r.height));
    });
  };
  // window.__order(name, out): the Tab key goes through the page the way it is read. No control is given a place of its
  // own in the order (a tabindex above 0), none that takes the focus is out of sight, and within the page's main part
  // the next one is never higher up the screen than the one before.
  window.__order = function (name, out) {
    out.tabStops = out.tabStops || 0;
    var stops = [].slice.call(document.querySelectorAll(SEL)).filter(function (el) { return !el.disabled && el.getClientRects().length > 0; });
    // The first stop is a way past the menu, and it leads somewhere.
    var first = stops[0];
    if (!first || !/\bskip\b/.test(first.className)) say(out, "skip", name + ": the first thing the Tab key meets is not a way past the menu: " + (first ? whatOf(first) : "nothing"));
    else { var to = first.getAttribute("href"); if (to !== "#" && !document.getElementById(to.slice(1))) say(out, "skipto", name + ": the way past the menu leads to " + to + ", which is not on the page"); out.skip = first.innerText.trim(); }
    var prev = null;
    stops.forEach(function (el) {
      out.tabStops++;
      if (el.tabIndex > 0) say(out, "place " + kindOf(el), name + ": has a place of its own in the Tab order (tabindex " + el.tabIndex + "): " + whatOf(el));
      var s = getComputedStyle(el), r = el.getBoundingClientRect(), op = 1;
      for (var p = el; p; p = p.parentElement) op *= Number(getComputedStyle(p).opacity);
      if (s.visibility === "hidden" || op < 0.05 || r.width < 1 || r.height < 1) { say(out, "unseen " + kindOf(el), name + ": takes the keyboard's focus and cannot be seen: " + whatOf(el)); return; }
      var main = document.querySelector("main");
      if (!main || !main.contains(el)) { prev = null; return; }
      if (prev && r.bottom < prev.r.top - 2) say(out, "back " + kindOf(el), name + ": the Tab key goes back up the page, from " + whatOf(prev.el) + " to " + whatOf(el) + " (" + Math.round(prev.r.top - r.bottom) + " higher)");
      prev = { el: el, r: r };
    });
  };
  // window.__still(name, out), for someone who asked their computer for less motion: nothing on the page goes on moving
  // by itself (an animation that repeats for ever), and nothing takes longer than a second to settle.
  window.__still = function (name, out) {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    out.calm = true; out.motionsSeen = out.motionsSeen || 0;
    (document.getAnimations ? document.getAnimations() : []).forEach(function (a) {
      var t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : {}, el = a.effect && a.effect.target;
      out.motionsSeen++;
      if (a.playState !== "running" || !el) return;
      var long = t.iterations === Infinity ? "goes on for ever" : Number(t.duration) * Number(t.iterations || 1) > 1000 ? "takes " + Math.round(Number(t.duration) * Number(t.iterations || 1)) + " ms" : "";
      if (long) say(out, "moving " + kindOf(el) + (a.animationName || ""), name + ": moves although less motion was asked for (" + long + (a.animationName ? ", “" + a.animationName + "”" : "") + "): " + whatOf(el));
    });
  };
  window.__focused = function (name, out) {
    out.focused = out.focused || 0; out.faintestRing = out.faintestRing || 99;
    var had = document.activeElement, kinds = {};
    [].slice.call(document.querySelectorAll(SEL)).forEach(function (el) {
      if (!shown(el) || el.disabled || kinds[kindOf(el)]) return;
      kinds[kindOf(el)] = true;
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      var before = rings(el);
      el.focus({ preventScroll: true });
      if (document.activeElement !== el) { say(out, "take " + kindOf(el), name + ": cannot take the keyboard's focus: " + whatOf(el)); return; }
      out.focused++;
      // Off the screen is fine where the browser can bring it into view (a table that scrolls sideways on a phone);
      // what stays outside even then is out of reach of the eye.
      var at0 = el.getBoundingClientRect();
      if (at0.right <= 0 || at0.left >= window.innerWidth) { el.scrollIntoView({ block: "nearest", inline: "nearest" }); at0 = el.getBoundingClientRect(); }
      if (at0.right <= 0 || at0.left >= window.innerWidth) { say(out, "off " + kindOf(el), name + ": has the keyboard's focus and is off the screen: " + whatOf(el)); return; }
      var after = rings(el), at = -1;
      for (var i = 0; i < after.length; i++) if (after[i] && after[i] !== before[i]) { at = i; break; }
      if (at < 0) { say(out, "ring " + kindOf(el), name + ": no ring shows where the keyboard is: " + whatOf(el)); return; }
      var owner = el; for (var k = 0; k < at; k++) owner = owner.parentElement;
      var c = K.rgba((/rgba?\([^)]+\)/.exec(after[at]) || [""])[0]), under = owner.parentElement ? K.behind(owner.parentElement) : null;
      if (!c || !under) return;
      var a = K.lum(K.over(c, under.bg)), b = K.lum(under.bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      out.faintestRing = Math.min(out.faintestRing, Math.round(ratio * 100) / 100);
      if (ratio < 3) say(out, "faint " + kindOf(el), name + ": the ring around " + whatOf(el) + " is " + ratio.toFixed(2) + " to 1 against what is behind it");
    });
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (had && had !== document.body && had.isConnected) had.focus({ preventScroll: true });
    // What a mouse can press and the Tab key cannot reach: a hand for a cursor, and no button, link or box in it or around it.
    [].slice.call(document.querySelectorAll("body *")).forEach(function (el) {
      if (!shown(el) || getComputedStyle(el).cursor !== "pointer") return;
      if (el.parentElement && getComputedStyle(el.parentElement).cursor === "pointer") return;      // the outermost one speaks for what is in it
      if (el.matches(SEL) || el.closest(SEL) || el.querySelector(SEL) || el.tagName === "LABEL" || el.closest("label")) return;
      say(out, "reach " + kindOf(el), name + ": a mouse can press it and the Tab key cannot reach it: " + whatOf(el) + " “" + (el.innerText || "").trim().slice(0, 40) + "”");
    });
  };
})();
