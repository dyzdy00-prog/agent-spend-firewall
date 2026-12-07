// Shared by the walks (test/walk.test.ts puts it in front of walk.js and landing.js): window.__faint(name, out)
// measures every text on the screen against what is behind it and adds what cannot be read to out.findings.
(function () {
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
  window.__colour = { rgba: rgba, over: over, lum: lum, behind: behind };   // focus.js measures rings with the same rule
  var faintSeen = {};
  window.__faint = function (name, out) {
    window.__at = "whatever follows the checks of “" + name + "”";      // for a walk that stands still: test/walk.test.ts asks where
    out.textsMeasured = out.textsMeasured || 0;
    [].slice.call(document.body.querySelectorAll("*")).forEach(function (el) {
      if (el instanceof SVGElement || el.closest("svg") || el.closest("[disabled]") || /^(SCRIPT|STYLE|OPTION)$/.test(el.tagName)) return;
      var own = [].slice.call(el.childNodes).filter(function (n) { return n.nodeType === 3 && n.nodeValue.trim(); }).map(function (n) { return n.nodeValue.trim(); }).join(" ");
      if (!own || !el.getClientRects().length) return;
      var cs = getComputedStyle(el); if (cs.visibility === "hidden") return;
      var fg = rgba(cs.color), b = behind(el); if (!fg || !b) return;
      if (b.op < 0.05) return;                                             // not on show at all: a part that has not faded in yet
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
})();
