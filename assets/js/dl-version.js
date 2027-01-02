// Downloads: the version of each file the site holds, as a small tag on its section ([data-dl-tag]), and KS_Code's release line
// ([data-dl-version]). A tag names its source: "ks-c" (the KS_Code release), "ks-c/<platform>" (that file, from /api/ks-c/version.json's
// versions), or "ks-link" (/api/ks-link-updater/version.json). A tag stays hidden when its version is not known.
(function () {
  "use strict";
  var SOURCES = { "ks-c": "/api/ks-c/version.json", "ks-link": "/api/ks-link-updater/version.json" };
  var tags = Array.prototype.slice.call(document.querySelectorAll("[data-dl-tag]"));
  var line = document.querySelector("[data-dl-version]");
  var wanted = {};
  tags.forEach(function (t) {
    wanted[t.getAttribute("data-dl-tag").split("/")[0]] = true;
  });
  if (line) wanted["ks-c"] = true;
  var plain = /^\d+\.\d+\.\d+$/;
  Object.keys(wanted).forEach(function (product) {
    if (!SOURCES[product]) return;
    fetch(SOURCES[product], { headers: { Accept: "application/json" } })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (!d) return;
        tags.forEach(function (t) {
          var parts = t.getAttribute("data-dl-tag").split("/");
          if (parts[0] !== product) return;
          var v = parts[1] ? d.versions && d.versions[parts[1]] : d.version;
          if (!plain.test(String(v || ""))) return;
          t.textContent = "v" + v;
          t.title = "The version this site holds";
          t.hidden = false;
        });
        if (product === "ks-c" && line && d.version) {
          var date = d.pub_date ? " · " + String(d.pub_date).slice(0, 10) : "";
          line.textContent = "Version " + d.version + date + " · ";
          var a = document.createElement("a");
          a.href = "/products/ks-c/releases/";
          a.textContent = "checksums and notes";
          line.appendChild(a);
          line.hidden = false;
        }
      })
      .catch(function () {});
  });
})();
