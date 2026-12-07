// Shared by the walks (test/walk.test.ts puts it in front of them): window.__named(name, out)
// looks at every button, link, box and menu on the screen and adds to out.findings each one a screen reader
// would have no name for. A grey hint inside a box is not a name: it goes away when something is typed.
(function () {
  var seen = {};
  var text = function (el) { return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim(); };
  var byIds = function (ids) { return (ids || "").split(/\s+/).map(function (id) { var e = id && document.getElementById(id); return e ? text(e) : ""; }).join(" ").trim(); };
  var nameOf = function (el) {
    var n = (el.getAttribute("aria-label") || "").trim() || byIds(el.getAttribute("aria-labelledby"));
    if (n) return n;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      if (el.id) { var l = document.querySelector('label[for="' + el.id.replace(/"/g, '\\"') + '"]'); if (l && text(l)) return text(l); }
      var wrap = el.closest("label"); if (wrap && text(wrap)) return text(wrap);
      if (el.type === "submit" || el.type === "button") return (el.value || "").trim();
      return (el.getAttribute("title") || "").trim();
    }
    var img = el.querySelector("img[alt]"), svgTitle = el.querySelector("svg title");
    return text(el) || (el.getAttribute("title") || "").trim() || (img ? img.getAttribute("alt").trim() : "") || (svgTitle ? svgTitle.textContent.trim() : "");
  };
  window.__named = function (name, out) {
    out.controls = out.controls || 0;
    [].slice.call(document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [tabindex]:not([tabindex='-1'])")).forEach(function (el) {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden") return;
      out.controls++;
      if (nameOf(el)) return;
      var what = "<" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.split(" ").join(".") : "") + (el.getAttribute("placeholder") ? " placeholder=“" + el.getAttribute("placeholder").slice(0, 30) + "”" : "") + ">";
      if (seen[what] || Object.keys(seen).length >= 40) return;
      seen[what] = true;
      out.findings.push(name + ": no name for a screen reader: " + what);
    });
  };
})();
