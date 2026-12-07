// Runs in a page whose own scripts are switched off (test/walk.test.ts): what a visitor with JavaScript off,
// or one whose script failed to arrive, is left with.
(async function () {
  var out = { findings: [], errors: [] };
  var said = function (el) { return (el.innerText || "").replace(/\s+/g, " ").trim(); };
  var shown = function (el) { if (!el.getClientRects().length) return false; for (var p = el; p; p = p.parentElement) { var s = getComputedStyle(p); if (s.visibility === "hidden" || Number(s.opacity) < 0.05) return false; } return true; };
  try {
    out.words = said(document.body).split(" ").filter(Boolean).length;
    out.notes = [].slice.call(document.querySelectorAll("body noscript")).map(said).filter(Boolean);
    out.headings = [].slice.call(document.querySelectorAll("h1, h2")).filter(shown).length;
    // Text that is on the page and cannot be seen: something a script was going to bring into view.
    out.unseen = [].slice.call(document.querySelectorAll("h1, h2, h3, p, li, td, figcaption")).filter(function (el) { return said(el) && el.getClientRects().length && !shown(el); }).map(function (el) { return said(el).slice(0, 50); });
    // Buttons that only a script can make do anything, and no word near them that says so.
    out.dead = [].slice.call(document.querySelectorAll("button")).filter(function (b) { return shown(b) && getComputedStyle(b).pointerEvents !== "none"; }).map(function (b) { return said(b).slice(0, 40); });
    out.pictures = [].slice.call(document.images).filter(function (im) { return shown(im); }).map(function (im) { return im.getAttribute("src") + (im.complete && im.naturalWidth > 0 ? "" : " (not loaded)"); });
    out.empty = [].slice.call(document.querySelectorAll("main, section, .frame, .card, .term")).filter(function (el) { return shown(el) && el.getBoundingClientRect().height > 80 && !said(el) && !el.querySelector("img, svg, iframe"); }).map(function (el) { return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "." + el.className; });
    out.frames = [].slice.call(document.querySelectorAll("iframe")).filter(shown).map(function (f) { return f.getAttribute("src"); });
    window.__faint("with scripts off", out); window.__cut("with scripts off", out);
  } catch (e) { out.threw = String(e && e.message || e); }
  return JSON.stringify(out);
})()
