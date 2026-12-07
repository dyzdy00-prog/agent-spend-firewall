(function () {
  "use strict";
  var tour = document.getElementById("tour"), img = document.getElementById("timg");
  if (!tour || !img) return;
  var btns = Array.prototype.slice.call(tour.querySelectorAll(".tnav button")), i = 0, touched = false;
  function show(n) {
    i = n;
    btns.forEach(function (b, k) { b.classList.toggle("on", k === n); b.setAttribute("aria-pressed", k === n ? "true" : "false"); });
    put(img, btns[n].dataset.shot); img.alt = btns[n].dataset.alt;
  }
  // Two sizes of every picture: the browser takes the half-size one wherever the full one would only be shrunk
  // (a phone, an ordinary desktop screen), and the full one on a screen fine enough to show it.
  function put(el, name) { el.sizes = img.sizes; el.srcset = "shots/small/" + name + ".jpg 1180w, shots/" + name + ".jpg 2360w"; el.src = "shots/" + name + ".jpg"; }
  // The other pictures (2 MB together) are fetched when the tour comes near the screen or is pressed, not with the page;
  // and the tour turns its own pages only while someone can see it.
  var warmed = false, seen = !("IntersectionObserver" in window);
  function warm() { if (warmed) return; warmed = true; btns.forEach(function (b) { put(new Image(), b.dataset.shot); }); }
  btns.forEach(function (b, k) { b.addEventListener("click", function () { touched = true; warm(); show(k); }); });
  if (seen) warm(); else new IntersectionObserver(function (es) { seen = es[es.length - 1].isIntersecting; if (seen) warm(); }, { rootMargin: "400px 0px" }).observe(tour);
  if (!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches))
    setInterval(function () { if (!touched && !document.hidden && seen) show((i + 1) % btns.length); }, 4500);
  window.__asfTour = { show: show };

  // Sections rise into place as they are scrolled to; big numbers count up once.
  var still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || !("IntersectionObserver" in window)) return;
  var targets = Array.prototype.slice.call(document.querySelectorAll("section .thead, section .frame, section .tour, .tl, .num, .plan, .claim, .step, section table"));
  var vh = window.innerHeight;
  targets.forEach(function (el) { if (el.getBoundingClientRect().top > vh * 0.9) el.classList.add("rv"); });
  function count(el) {
    var m = /^(\D*)(\d[\d,]*)(.*)$/.exec(el.textContent); if (!m) return;
    var to = Number(m[2].replace(/,/g, "")), t0 = null; if (!(to > 0)) return;
    requestAnimationFrame(function f(ts) {
      if (t0 == null) t0 = ts; var k = Math.min(1, (ts - t0) / 900), e = 1 - Math.pow(1 - k, 3);
      el.textContent = m[1] + Math.round(to * e).toLocaleString("en-US") + m[3]; if (k < 1) requestAnimationFrame(f);
    });
  }
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add("in"); io.unobserve(e.target);
      if (e.target.classList.contains("num")) { var b = e.target.querySelector("b"); if (b) count(b); }
    });
  }, { rootMargin: "0px 0px -8% 0px" });
  targets.forEach(function (el) { io.observe(el); });
  // Belt and braces: content must never stay hidden if the observer does not fire.
  function sweep() {
    var hgt = window.innerHeight;
    targets.forEach(function (el) { if (el.classList.contains("rv") && !el.classList.contains("in") && el.getBoundingClientRect().top < hgt * 0.95) { el.classList.add("in"); if (el.classList.contains("num")) { var b = el.querySelector("b"); if (b) count(b); } } });
  }
  window.addEventListener("scroll", sweep, { passive: true }); window.addEventListener("resize", sweep);
})();
