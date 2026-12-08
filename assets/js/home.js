// Home page: the thesis sentence brightens word by word as it scrolls into view, and the figures marked
// data-live are filled from the site's own API (so they are the real current values, never typed in here).
(function () {
  "use strict";

  function motionOff() {
    return document.documentElement.getAttribute("data-motion") === "off";
  }

  function initThesis() {
    var el = document.querySelector("[data-thesis]");
    if (!el || motionOff()) return;

    var words = el.textContent.trim().split(/\s+/);
    el.textContent = "";
    var spans = words.map(function (word, i) {
      var span = document.createElement("span");
      span.className = "thesis-word";
      span.textContent = word;
      el.appendChild(span);
      if (i < words.length - 1) el.appendChild(document.createTextNode(" "));
      return span;
    });
    document.documentElement.classList.add("has-thesis");

    var ticking = false;
    function update() {
      ticking = false;
      var rect = el.getBoundingClientRect();
      var vh = window.innerHeight || 800;
      // 0 when the sentence enters the bottom of the screen, 1 when it is a third of the way up
      var progress = (vh - rect.top) / (vh * 0.67 + rect.height);
      var lit = Math.round(Math.min(Math.max(progress, 0), 1) * spans.length);
      spans.forEach(function (span, i) {
        span.classList.toggle("is-lit", i < lit);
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

  function fill(name, text) {
    var fact = document.querySelector('[data-live="' + name + '"]');
    if (!fact || !text) return;
    fact.querySelector(".fact-value").textContent = text;
    fact.hidden = false;
  }

  function getJson(url) {
    return fetch(url, { headers: { Accept: "application/json" } }).then(function (res) {
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    });
  }

  function initFacts() {
    getJson("/api/ks-c/version.json")
      .then(function (data) {
        if (data.version) fill("ks-c-version", "v" + data.version);
        if (data.downloads) fill("ks-c-installers", String(Object.keys(data.downloads).length));
      })
      .catch(function () {});
    getJson("/assets/site-meta.json")
      .then(function (data) {
        if (data.tests) fill("tests", String(data.tests));
        if (data.pages) fill("pages", String(data.pages));
      })
      .catch(function () {});
    getJson("/api/ks-link-updater/version.json")
      .then(function (data) {
        if (data.version) fill("ks-link-version", "v" + data.version);
      })
      .catch(function () {});
  }

  // A film that autoplays is motion: with motion off (the OS or the account setting) or data saver on, it stays a still.
  function initFilm() {
    var film = document.querySelector(".hero-film");
    if (!film) return;
    var saver = navigator.connection && navigator.connection.saveData;
    if (motionOff() || saver) {
      film.removeAttribute("autoplay");
      film.pause();
      return;
    }
    var play = film.play();
    if (play && play.catch) play.catch(function () {});
  }

  function init() {
    initFilm();
    initThesis();
    initFacts();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
