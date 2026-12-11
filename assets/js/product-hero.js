(function () {
  "use strict";

  // Product pages: the looping hero scene is plain SVG with SMIL timing. With motion off (the device
  // setting or the site's own) the scene is held on a representative still frame instead of playing.
  var root = document.documentElement;

  function motionOff() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches || root.getAttribute("data-motion") === "off";
  }

  function apply() {
    var off = motionOff();
    document.querySelectorAll("[data-product-hero] svg").forEach(function (svg) {
      if (!svg.pauseAnimations || !svg.unpauseAnimations) return;
      if (off) {
        svg.setCurrentTime(6);
        svg.pauseAnimations();
      } else {
        svg.unpauseAnimations();
      }
    });
  }

  apply();
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-motion"] });
})();
