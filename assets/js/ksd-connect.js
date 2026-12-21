// The page where a person decides what an agent (Claude, KS_C1) may use of their KS_D: it reads who is asking and which databases the person's KS_D has published,
// takes one choice per database (none, read, read and change, run commands), and sends the answer back to the agent's own address.
(function () {
  "use strict";
  var form = document.getElementById("ksd-connect");
  if (!form) return;
  var lead = document.getElementById("ksd-lead");
  var fail = document.getElementById("ksd-fail");
  var errorBox = document.getElementById("ksd-error");
  var q = new URLSearchParams(location.search);
  var request = {
    client_id: q.get("client_id") || "",
    redirect_uri: q.get("redirect_uri") || "",
    code_challenge: q.get("code_challenge") || "",
    state: q.get("state") || "",
  };

  var TIERS = [
    ["", "No access"],
    ["read", "Read"],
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
      lead.textContent = info.client.name + " wants to use your KS_D databases.";
      document.getElementById("ksd-who").textContent = "Signed in as " + info.account.email + ".";
      document.getElementById("ksd-offline").hidden = info.online;
      var box = document.getElementById("ksd-dbs");
      info.databases.forEach(function (db) {
        var row = document.createElement("label");
        row.className = "ksd-db";
        var name = document.createElement("span");
        name.textContent = db.name;
        var select = document.createElement("select");
        select.dataset.db = db.id;
        select.setAttribute("aria-label", "Access to " + db.name);
        TIERS.forEach(function (t) {
          var o = document.createElement("option");
          o.value = t[0];
          o.textContent = t[1];
          select.appendChild(o);
        });
        row.appendChild(name);
        row.appendChild(select);
        box.appendChild(row);
      });
      if (info.databases.length === 0) document.getElementById("ksd-allow").disabled = true;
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
      show(errorBox, "Choose some access for at least one database, or deny.");
      return;
    }
    post("/api/oauth/mcp/decide", Object.assign({ decision: decision, grants: grants }, request))
      .then(function (r) {
        location.href = r.redirect;
      })
      .catch(function (e) {
        show(errorBox, e.message);
      });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    answer("allow");
  });
  document.getElementById("ksd-deny").addEventListener("click", function () {
    answer("deny");
  });
})();
