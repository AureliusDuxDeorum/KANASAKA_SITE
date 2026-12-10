// Tour pages: one slide per screen. CSS scroll snap moves between slides; this marks the slide that is on screen (.is-active)
// so it can play its own short entrance, the matching letter in the side index, and the stack of plates (--slide).
// No scroll maths, no per-frame work. With motion off the page stays plain stacked content.
(function () {
  "use strict";

  function initAbc(root) {
    // A, B, C: each diagram steps through its three parts. It plays through once when its slide arrives, and a click on a node
    // or a letter takes over (and stops the automatic stepping).
    Array.prototype.slice.call(root.querySelectorAll("[data-abc]")).forEach(function (abc) {
      var nodes = Array.prototype.slice.call(abc.querySelectorAll(".abc-node"));
      var steps = Array.prototype.slice.call(abc.querySelectorAll(".abc-step"));
      var slide = abc.closest(".story-scene");
      var timer = null;
      var played = false;

      function show(i) {
        nodes.forEach(function (n, k) {
          n.classList.toggle("is-on", k === i);
        });
        steps.forEach(function (s, k) {
          s.classList.toggle("is-on", k === i);
        });
      }
      function stop() {
        if (timer) window.clearInterval(timer);
        timer = null;
      }
      abc.addEventListener("click", function (event) {
        var target = event.target.closest("[data-i]");
        if (!target || !abc.contains(target)) return;
        stop();
        show(Number(target.getAttribute("data-i")));
      });
      new MutationObserver(function () {
        if (!slide.classList.contains("is-active") || played) return;
        played = true;
        var i = 0;
        show(0);
        timer = window.setInterval(function () {
          i += 1;
          show(i);
          if (i >= steps.length - 1) stop();
        }, 3500);
      }).observe(slide, { attributes: true, attributeFilter: ["class"] });
    });
  }

  // The background logo. On the first slide, and again at the end, the whole logo is shown, centred, so you can tell which one it is.
  // On the slides between, it is scaled up past the screen and moved so that, slide by slide, a different horizontal line of it runs
  // under the text (72 percent down) and a different vertical line stands at the left margin.
  var bgIndex = 0;
  var bgFit = true;
  function placeBg(index, fit) {
    var bg = document.querySelector(".story-bg");
    if (!bg) return;
    if (typeof index === "number") {
      bgIndex = index;
      bgFit = Boolean(fit);
    }
    var g = bg.querySelector("g");
    var width = Number(bg.getAttribute("data-w"));
    var height = Number(bg.getAttribute("data-height"));
    var minx = Number(bg.getAttribute("data-minx"));
    var miny = Number(bg.getAttribute("data-miny"));
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 800;
    var scale;
    var x;
    var y;
    if (bgFit) {
      scale = Math.min((vw * 0.8) / width, (vh * 0.55) / height);
      x = (vw - width * scale) / 2 - minx * scale;
      y = vh * 0.5 - (miny + height / 2) * scale;
    } else {
      var h = bg.getAttribute("data-h").split(",").map(Number);
      var v = bg.getAttribute("data-v").split(",").map(Number);
      scale = (1.7 * Math.max(vw, vh * 1.1)) / width;
      var fy = h[(bgIndex * 2) % h.length];
      var fx = v[bgIndex % v.length];
      x = Math.max(24, vw * 0.045) - fx * scale;
      y = vh * 0.72 - fy * scale;
    }
    g.style.setProperty("transform", "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px) scale(" + scale.toFixed(4) + ")");
  }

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
            var at = scenes.indexOf(entry.target);
            placeBg(at, at <= 0 || at === -1);
            links.forEach(function (a) {
              a.classList.toggle("is-active", a.getAttribute("href") === "#" + entry.target.id);
            });
          }
        });
      },
      { threshold: 0.35 }
    );
    scenes.forEach(function (scene) {
      io.observe(scene);
    });
    // the closing slide shows the whole logo again
    Array.prototype.slice.call(root.querySelectorAll(".story-end")).forEach(function (end) {
      io.observe(end);
    });
    placeBg(0, true);
    window.addEventListener("resize", function () {
      placeBg(bgIndex, bgFit);
    });

    // One gesture moves exactly one slide: a wheel turn or an arrow, page or space key. (CSS scroll snap alone can leave a short
    // wheel turn on the same slide; touch swipes use the snap directly.) From the last slide, scrolling on reaches the footer normally.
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
      var next = current() + direction;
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
      if (t && (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(t.tagName) || t.isContentEditable)) return;
      var direction = 0;
      if (event.key === "ArrowDown" || event.key === "PageDown" || (event.key === " " && !event.shiftKey)) direction = 1;
      else if (event.key === "ArrowUp" || event.key === "PageUp" || (event.key === " " && event.shiftKey)) direction = -1;
      if (direction && go(direction)) event.preventDefault();
    });

    links.forEach(function (a) {
      a.addEventListener("click", function (event) {
        var target = document.querySelector(a.getAttribute("href"));
        if (!target) return;
        event.preventDefault();
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    initAbc(root);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
