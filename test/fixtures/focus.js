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
