// Tour pages: sets --p (0 to 1) on each .story-scene as you scroll through it, and marks the side-index letter you are in.
// All the visual change is CSS reading --p (story.css). With motion off the page stays the plain stacked content.
(function () {
  "use strict";

  function init() {
    var root = document.querySelector("[data-story]");
    if (!root || document.documentElement.getAttribute("data-motion") === "off") return;

    var scenes = Array.prototype.slice.call(root.querySelectorAll(".story-scene"));
    var links = Array.prototype.slice.call(document.querySelectorAll(".story-rail a"));
    if (!scenes.length) return;
    document.documentElement.classList.add("has-story");

    var ticking = false;
    function update() {
      ticking = false;
      var vh = window.innerHeight || 800;
      var active = null;
      scenes.forEach(function (scene) {
        var rect = scene.getBoundingClientRect();
        var span = Math.max(1, rect.height - vh);
        var p = Math.min(1, Math.max(0, -rect.top / span));
        scene.style.setProperty("--p", p.toFixed(4));
        if (rect.top <= vh * 0.5 && rect.bottom > vh * 0.5) active = scene.id;
      });
      links.forEach(function (a) {
        a.classList.toggle("is-active", a.getAttribute("href") === "#" + active);
      });
    }
    function schedule() {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    }
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    update();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
