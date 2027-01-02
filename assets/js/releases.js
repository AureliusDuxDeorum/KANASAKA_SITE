// KS_Code releases page: the version, notes and SHA-256 of every installer, read live from /api/ks-c/version.json.
(function () {
  "use strict";

  var LABELS = {
    "windows-setup": "Windows Setup (KS_C1 Setup.exe)",
    "windows-exe": "Windows offline installer (.exe)",
    "windows-msi": "Windows (.msi)",
    "linux-deb": "Linux .deb",
    "linux-rpm": "Linux .rpm",
    "linux-appimage": "Linux AppImage",
    "android-remote": "KS_Code Remote for Android (.apk)",
  };

  function set(name, text) {
    var el = document.querySelector('[data-release="' + name + '"]');
    if (el) el.textContent = text;
  }

  function render(data) {
    set("version", data.version ? "v" + data.version : "—");
    set("date", data.pub_date ? String(data.pub_date).slice(0, 10) : "—");
    set("notes", data.notes || "—");

    var body = document.querySelector("[data-release-files]");
    if (!body) return;
    body.textContent = "";
    Object.keys(data.downloads || {}).forEach(function (id) {
      var row = document.createElement("tr");
      var name = document.createElement("th");
      name.scope = "row";
      var link = document.createElement("a");
      link.href = "/api/ks-c/download/" + id;
      link.textContent = LABELS[id] || id;
      name.appendChild(link);
      var hash = document.createElement("td");
      var code = document.createElement("code");
      code.textContent = (data.sha256 && data.sha256[id]) || "not published";
      hash.appendChild(code);
      row.appendChild(name);
      row.appendChild(hash);
      body.appendChild(row);
    });
  }

  function fail() {
    set("version", "Could not load the release record.");
    var body = document.querySelector("[data-release-files]");
    if (body) body.textContent = "";
  }

  function init() {
    fetch("/api/ks-c/version.json", { headers: { Accept: "application/json" } })
      .then(function (res) {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then(render)
      .catch(fail);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
