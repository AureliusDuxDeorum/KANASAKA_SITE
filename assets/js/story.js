// Tour pages: one slide per screen. CSS scroll snap moves between slides; this marks the slide that is on screen (.is-active)
// so it can play its own short entrance, and the matching letter in the side index. No scroll maths, no per-frame work.
// With motion off the page stays plain stacked content.
(function () {
  "use strict";

  function init() {
    var root = document.querySelector("[data-story]");
    if (!root || document.documentElement.getAttribute("data-motion") === "off") return;
    if (!("IntersectionObserver" in window)) return;

    var scenes = Array.prototype.slice.call(root.querySelectorAll(".story-scene"));
    var links = Array.prototype.slice.call(document.querySelectorAll(".story-rail a"));
    if (!scenes.length) return;
    document.documentElement.classList.add("has-story");

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          entry.target.classList.toggle("is-active", entry.isIntersecting);
          if (entry.isIntersecting) {
            // One gesture moves exactly one slide: a wheel turn or an arrow or page key. (CSS scroll snap alone can leave a short wheel turn on the
    // same slide; touch swipes use the snap directly.) From the last slide, scrolling on reaches the footer normally.
    var slides = scenes.concat(Array.prototype.slice.call(root.querySelectorAll(".story-end")));
    var busy = false;

    function current() {
      var best = 0;
      var bestDist = Infinity;
      slides.forEach(function (el, i) {
        var d = Math.abs(el.getBoundingClientRect().top);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      return best;
    }

    function go(direction) {
      var i = current();
      var next = i + direction;
      if (next < 0 || next >= slides.length) return false; // past either end: normal scrolling
      if (busy) return true;
      busy = true;
      slides[next].scrollIntoView({ behavior: "smooth", block: "start" });
      window.setTimeout(function () {
        busy = false;
      }, 800);
      return true;
    }

    window.addEventListener(
      "wheel",
      function (event) {
        if (event.ctrlKey || Math.abs(event.deltaY) < 4) return;
        if (go(event.deltaY > 0 ? 1 : -1)) event.preventDefault();
      },
      { passive: false }
    );

    window.addEventListener("keydown", function (event) {
      var t = event.target;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      var direction = 0;
      if (event.key === "ArrowDown" || event.key === "PageDown" || (event.key === " " && !event.shiftKey)) direction = 1;
      else if (event.key === "ArrowUp" || event.key === "PageUp" || (event.key === " " && event.shiftKey)) direction = -1;
      if (direction && go(direction)) event.preventDefault();
    });

    links.forEach(function (a) {
              a.classList.toggle("is-active", a.getAttribute("href") === "#" + entry.target.id);
            });
          }
        });
      },
      { threshold: 0.6 }
    );
    scenes.forEach(function (scene) {
      io.observe(scene);
    });

    links.forEach(function (a) {
      a.addEventListener("click", function (event) {
        var target = document.querySelector(a.getAttribute("href"));
        if (!target) return;
        event.preventDefault();
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
