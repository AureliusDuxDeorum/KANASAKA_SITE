// The Repos page: the signed-in person's KS_D repos (KS_D ADR 0008). /repos/ lists them, their trash and the git tokens; /repos/?r=<name> shows one repo:
// its files at a branch, its branches (an agent's branch is merged into main here, by the person), its history. Everything is built with text nodes.
(function () {
  "use strict";
  var app = document.getElementById("kr-app");
  if (!app) return;
  var q = new URLSearchParams(location.search);
  var repo = q.get("r");
  var errorBox = document.getElementById("kr-error");

  function $(id) {
    return document.getElementById(id);
  }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") e.textContent = attrs[k];
      else if (k === "onclick") e.addEventListener("click", attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (k) {
      if (k) e.appendChild(k);
    });
    return e;
  }
  function fail(e) {
    errorBox.textContent = e && e.message ? e.message : String(e);
    errorBox.hidden = false;
  }
  function call(method, path, body) {
    errorBox.hidden = true;
    return fetch(path, { method: method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }).then(function (r) {
      if (r.status === 401) {
        location.replace("/login/?next=" + encodeURIComponent(location.pathname + location.search));
        throw new Error("Log in to see your repos.");
      }
      return r.json().then(function (j) {
        if (!r.ok) {
          var err = new Error((j && j.error) || "That did not work.");
          if (j && j.conflicts) err.message += " Files changed on both branches: " + j.conflicts.join(", ");
          throw err;
        }
        return j;
      });
    });
  }
  function when(ms) {
    return ms ? new Date(ms).toLocaleString() : "";
  }
  function size(n) {
    if (n == null) return "";
    return n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";
  }
  function copy(input) {
    input.select();
    if (navigator.clipboard) navigator.clipboard.writeText(input.value);
  }
  function api(sub) {
    return "/api/repos/" + encodeURIComponent(repo) + sub;
  }

  // ---- The list: repos, trash, git tokens.

  function showList() {
    $("kr-list").hidden = false;
    call("GET", "/api/repos").then(function (d) {
      var list = $("kr-repos");
      list.textContent = "";
      d.repos.forEach(function (r) {
        list.appendChild(el("li", {}, [el("a", { href: "/repos/?r=" + encodeURIComponent(r.name), text: r.name }), el("span", { class: "muted", text: when(r.created_at) })]));
      });
      $("kr-empty").hidden = d.repos.length > 0;
      var trash = $("kr-trash");
      trash.textContent = "";
      (d.trash || []).forEach(function (r) {
        trash.appendChild(
          el("li", {}, [
            el("span", { text: r.name }),
            el("span", { class: "muted", text: "Erased " + when(r.purge_at) }),
            el("button", {
              type: "button",
              class: "button secondary",
              text: "Restore",
              onclick: function () {
                call("POST", "/api/repos/" + encodeURIComponent(r.name) + "/restore", {}).then(showList, fail);
              },
            }),
          ])
        );
      });
      $("kr-trash-box").hidden = !(d.trash && d.trash.length);
    }, fail);
    loadTokens();
  }

  $("kr-new").addEventListener("submit", function (e) {
    e.preventDefault();
    var name = $("kr-name").value.trim();
    call("POST", "/api/repos", { name: name }).then(function () {
      location.href = "/repos/?r=" + encodeURIComponent(name);
    }, fail);
  });

  function loadTokens() {
    call("GET", "/api/account/git-tokens").then(function (d) {
      var list = $("kr-tokens");
      list.textContent = "";
      d.tokens.forEach(function (t) {
        list.appendChild(
          el("li", {}, [
            el("span", { text: t.label }),
            el("span", { class: "muted", text: (t.access === "write" ? "Read and push" : "Read only") + (t.last_used_at ? " · used " + t.last_used_at : " · never used") }),
            el("button", {
              type: "button",
              class: "button secondary",
              text: "Revoke",
              onclick: function () {
                call("DELETE", "/api/account/git-tokens", { id: t.id }).then(loadTokens, fail);
              },
            }),
          ])
        );
      });
    }, fail);
  }

  $("kr-token-new").addEventListener("submit", function (e) {
    e.preventDefault();
    call("POST", "/api/account/git-tokens", { label: $("kr-token-label").value, access: $("kr-token-access").value }).then(function (d) {
      $("kr-token-value").value = d.token;
      $("kr-token-made").hidden = false;
      $("kr-token-label").value = "";
      loadTokens();
    }, fail);
  });
  $("kr-token-copy").addEventListener("click", function () {
    copy($("kr-token-value"));
  });

  // ---- One repo.

  var state = { branch: null, path: "" };

  function showRepo() {
    $("kr-repo").hidden = false;
    $("kr-title").textContent = repo;
    document.title = repo + " | KANASAKA";
    $("kr-lead").textContent = "Clone it with git, using a git token as the password.";
    $("kr-clone").value = location.origin + "/git/" + repo + ".git";
    call("GET", api("")).then(function (info) {
      state.branch = state.branch || info.head;
      var sel = $("kr-branch");
      sel.textContent = "";
      (info.branches.length ? info.branches : [{ name: info.head }]).forEach(function (b) {
        var o = el("option", { value: b.name, text: b.name });
        if (b.name === state.branch) o.selected = true;
        sel.appendChild(o);
      });
      renderBranches(info);
      openPath(state.path);
      loadLog();
      loadJobs();
    }, fail);
  }

  function renderBranches(info) {
    var list = $("kr-branches");
    list.textContent = "";
    info.branches.forEach(function (b) {
      var row = el("li", {}, [el("span", { text: b.name + (b.head ? " (main)" : "") }), el("span", { class: "muted", text: b.message + " · " + when(b.at) })]);
      if (!b.head) {
        row.appendChild(
          el("button", {
            type: "button",
            class: "button",
            text: "Merge into " + info.head,
            onclick: function () {
              call("POST", api("/merge"), { from: b.name, into: info.head }).then(function (r) {
                showRepo(r);
              }, fail);
            },
          })
        );
        row.appendChild(
          el("button", {
            type: "button",
            class: "button secondary",
            text: "Delete",
            onclick: function () {
              if (!confirm("Delete the branch " + b.name + "?")) return;
              call("DELETE", api("/branches?branch=" + encodeURIComponent(b.name))).then(showRepo, fail);
            },
          })
        );
      }
      list.appendChild(row);
    });
  }

  function crumbs() {
    var box = $("kr-path");
    box.textContent = "";
    var parts = state.path ? state.path.split("/") : [];
    box.appendChild(el("a", { href: "#", text: repo, onclick: go("") }));
    parts.forEach(function (p, i) {
      box.appendChild(document.createTextNode(" / "));
      box.appendChild(el("a", { href: "#", text: p, onclick: go(parts.slice(0, i + 1).join("/")) }));
    });
  }
  function go(path) {
    return function (e) {
      e.preventDefault();
      openPath(path);
    };
  }

  function openPath(path) {
    state.path = path;
    crumbs();
    $("kr-file").hidden = true;
    var ref = "&ref=" + encodeURIComponent(state.branch || "");
    call("GET", api("/tree?path=" + encodeURIComponent(path) + ref)).then(
      function (t) {
        var list = $("kr-tree");
        list.textContent = "";
        list.hidden = false;
        if (!t.entries.length) list.appendChild(el("li", { class: "muted", text: "Empty. Push to it with git." }));
        t.entries.forEach(function (e) {
          list.appendChild(el("li", {}, [el("a", { href: "#", text: e.name + (e.kind === "folder" ? "/" : ""), onclick: e.kind === "folder" ? go(e.path) : openFile(e.path) }), el("span", { class: "muted", text: size(e.size) })]));
        });
      },
      function (err) {
        // A path that is a file on this branch: show it.
        if (path) openFile(path)({ preventDefault: function () {} });
        else fail(err);
      }
    );
  }

  function openFile(path) {
    return function (e) {
      e.preventDefault();
      call("GET", api("/blob?path=" + encodeURIComponent(path) + "&ref=" + encodeURIComponent(state.branch || ""))).then(function (f) {
        state.path = path;
        crumbs();
        $("kr-tree").hidden = true;
        $("kr-file").hidden = false;
        $("kr-file-meta").textContent = size(f.size) + " · " + f.oid.slice(0, 12);
        $("kr-file-text").textContent = f.encoding === "utf8" ? f.content : "Not text. Clone the repo to get this file.";
      }, fail);
    };
  }

  function loadLog() {
    call("GET", api("/log?limit=30&ref=" + encodeURIComponent(state.branch || ""))).then(function (d) {
      var list = $("kr-log");
      list.textContent = "";
      d.commits.forEach(function (c) {
        list.appendChild(el("li", {}, [el("code", { text: c.oid.slice(0, 8) }), el("span", { text: c.message.split("\n")[0] }), el("span", { class: "muted", text: c.author + " · " + when(c.at) })]));
      });
    }, fail);
  }

  // ---- Runs: a command in a fresh container on the chosen branch; the list refreshes while any is running.

  var poll = null;
  function loadJobs() {
    call("GET", "/api/jobs?limit=20").then(function (d) {
      var list = $("kr-jobs");
      list.textContent = "";
      var live = false;
      d.jobs
        .filter(function (j) {
          return j.repo === repo;
        })
        .forEach(function (j) {
          if (j.status === "queued" || j.status === "running") live = true;
          var row = el("li", {}, [
            el("code", { text: j.command }),
            el("span", { class: "muted", text: j.status + " · " + j.branch + " · " + (j.seconds ? j.seconds + " s · " : "") + when(j.created_at) }),
            el("a", { href: "/api/jobs/" + j.id + "/log", target: "_blank", rel: "noopener", text: "Log" }),
          ]);
          if (j.status === "queued" || j.status === "running")
            row.appendChild(
              el("button", {
                type: "button",
                class: "button secondary",
                text: "Stop",
                onclick: function () {
                  call("POST", "/api/jobs/" + j.id + "/kill", {}).then(loadJobs, fail);
                },
              })
            );
          else
            call("GET", "/api/jobs/" + j.id).then(function (full) {
              if (full.error) row.appendChild(el("span", { class: "form-error", text: full.error }));
              (full.artifacts || []).forEach(function (a) {
                row.appendChild(el("a", { href: "/api/jobs/" + j.id + "/artifacts/" + encodeURIComponent(a.name), text: a.name }));
              });
            }, function () {});
          list.appendChild(row);
        });
      clearTimeout(poll);
      if (live) poll = setTimeout(loadJobs, 3000);
    }, fail);
  }

  $("kr-run").addEventListener("submit", function (e) {
    e.preventDefault();
    call("POST", api("/exec"), { command: $("kr-command").value, branch: state.branch, push: $("kr-push").checked }).then(function () {
      $("kr-command").value = "";
      loadJobs();
    }, fail);
  });

  $("kr-branch").addEventListener("change", function () {
    state.branch = this.value;
    state.path = "";
    openPath("");
    loadLog();
  });
  $("kr-clone-copy").addEventListener("click", function () {
    copy($("kr-clone"));
  });
  $("kr-delete").addEventListener("click", function () {
    if (!confirm("Delete " + repo + "? It stays in the trash for 14 days, then it is erased.")) return;
    call("DELETE", api("")).then(function () {
      location.href = "/repos/";
    }, fail);
  });

  if (repo) showRepo();
  else showList();
})();
