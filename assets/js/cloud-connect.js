// The page where a person decides what an agent (Claude, KS_C1) may use of their KS_Cloud repos: it reads who is asking, takes one choice for all
// their repos (none, read, read and change, run commands), and sends the answer back to the agent's own address.
(function () {
  "use strict";
  var form = document.getElementById("cloud-connect");
  if (!form) return;
  var lead = document.getElementById("cloud-lead");
  var fail = document.getElementById("cloud-fail");
  var errorBox = document.getElementById("cloud-error");
  var q = new URLSearchParams(location.search);
  var request = {
    client_id: q.get("client_id") || "",
    redirect_uri: q.get("redirect_uri") || "",
    code_challenge: q.get("code_challenge") || "",
    state: q.get("state") || "",
  };

  var TIERS = [
    ["", "No access"],
    ["read", "Read only"],
    ["write", "Read and change"],
    ["admin", "Read, change and run commands"],
  ];

  function show(el, text) {
    el.textContent = text;
    el.hidden = false;
  }

  function post(path, body) {
    return fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.error || "That did not work.");
        return j;
      });
    });
  }

  fetch("/api/oauth/mcp/info?client_id=" + encodeURIComponent(request.client_id) + "&redirect_uri=" + encodeURIComponent(request.redirect_uri), { credentials: "same-origin" })
    .then(function (r) {
      if (r.status === 401) {
        location.replace("/login/?next=" + encodeURIComponent(location.pathname + location.search));
        return null;
      }
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.error || "That request is not valid.");
        return j;
      });
    })
    .then(function (info) {
      if (!info) return;
      lead.textContent = info.client.name + " wants to use your KS_Cloud repos.";
      document.getElementById("cloud-who").textContent = "Signed in as " + info.account.email + ".";
      var where = info.client.redirect || { host: "", loopback: false };
      document.getElementById("cloud-where").textContent = "After you answer, your browser goes to " + where.host + (where.loopback ? " (this computer)." : ". Only allow it if you just started this from an application you trust.");
      var box = document.getElementById("cloud-dbs");
      var selects = [];
      [["repo:*", "All my KS_Cloud repos"]].forEach(function (row) {
        var label = document.createElement("label");
        label.className = "cloud-db";
        var name = document.createElement("a");
        name.textContent = row[1];
        name.href = "/cloud/";
        name.target = "_blank";
        name.rel = "noopener";
        var select = document.createElement("select");
        select.dataset.db = row[0];
        select.setAttribute("aria-label", "Access to " + row[1].toLowerCase());
        TIERS.forEach(function (t) {
          var o = document.createElement("option");
          o.value = t[0];
          o.textContent = t[1];
          select.appendChild(o);
        });
        select.addEventListener("change", function () {
          document.getElementById("cloud-pw").hidden = !selects.some(function (s) {
            return s.value === "admin";
          });
        });
        selects.push(select);
        label.appendChild(name);
        label.appendChild(select);
        box.appendChild(label);
      });
      form.hidden = false;
    })
    .catch(function (e) {
      lead.textContent = "";
      show(fail, e.message);
    });

  function answer(decision) {
    var grants = {};
    form.querySelectorAll("select[data-db]").forEach(function (s) {
      if (s.value) grants[s.dataset.db] = s.value;
    });
    errorBox.hidden = true;
    if (decision === "allow" && Object.keys(grants).length === 0) {
      show(errorBox, "Choose a level of access, or deny.");
      return;
    }
    var password = document.getElementById("cloud-password").value;
    post("/api/oauth/mcp/decide", Object.assign({ decision: decision, grants: grants, password: password }, request))
      .then(function (r) {
        location.href = r.redirect;
      })
      .catch(function (e) {
        show(errorBox, e.message);
      });
  }

  // Signed in as the wrong account: end this browser's sign-in and come back to the same request, to sign in as another.
  document.getElementById("cloud-switch").addEventListener("click", function () {
    post("/api/auth/logout", {})
      .catch(function () {})
      .then(function () {
        location.href = "/login/?next=" + encodeURIComponent(location.pathname + location.search);
      });
  });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    answer("allow");
  });
  document.getElementById("cloud-deny").addEventListener("click", function () {
    answer("deny");
  });
})();
