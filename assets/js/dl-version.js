// Downloads: the current KS_C version and date beside the buttons, read from /api/ks-c/version.json.
(function () {
  "use strict";
  var el = document.querySelector("[data-dl-version]");
  if (!el) return;
  fetch("/api/ks-c/version.json", { headers: { Accept: "application/json" } })
    .then(function (r) {
      return r.ok ? r.json() : null;
    })
    .then(function (d) {
      if (!d || !d.version) return;
      var date = d.pub_date ? " · " + String(d.pub_date).slice(0, 10) : "";
      el.textContent = "Version " + d.version + date + " · ";
      var a = document.createElement("a");
      a.href = "/products/ks-c/releases/";
      a.textContent = "checksums and notes";
      el.appendChild(a);
      el.hidden = false;
    })
    .catch(function () {});
})();
