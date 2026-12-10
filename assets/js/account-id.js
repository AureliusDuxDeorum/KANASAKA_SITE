(function () {
  "use strict";

  // Account Settings: the account ID set in the headline face on the left, fitted to the column.
  // Long IDs break anywhere (they have no spaces) and the type shrinks until the block fits.
  //
  //   KanasakaAccountId.set("dev_ks")   called by auth-settings.js once the profile is loaded,
  //                                     and again after the ID is changed

  var MAX = 72;
  var MIN = 22;

  var pending = "";

  function fit(node, host) {
    var size = MAX;
    node.style.setProperty("font-size", size + "px");
    while (size > MIN && (node.scrollWidth > host.clientWidth || node.scrollHeight > host.clientHeight)) {
      size -= 2;
      node.style.setProperty("font-size", size + "px");
    }
  }

  function render(id) {
    var node = document.getElementById("settings-id");
    var host = document.getElementById("settings-identity");
    if (!node || !host) {
      pending = id;
      return;
    }
    node.textContent = id || "";
    host.classList.toggle("has-id", !!id);
    if (id) fit(node, host);
  }

  function set(id) {
    render(typeof id === "string" ? id : "");
  }

  function init() {
    if (pending) render(pending);
    window.addEventListener("resize", function () {
      var node = document.getElementById("settings-id");
      if (node && node.textContent) set(node.textContent);
    });
  }

  window.KanasakaAccountId = { set: set, init: init };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
