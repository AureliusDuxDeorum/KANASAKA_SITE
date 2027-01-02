/**
 * The CloudTask Durable Object (one per cloud task, with a container) and CloudGate, the container's only way into the hub. The task's
 * logic is TaskCore (cloud-tasks.js); this file is the platform around it: storage, the container, alarms, the pull request at the end
 * and the runner time. Plan: KS_C1 docs/superpowers/plans/2026-12-26-cloud-tasks.md.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { TaskCore, gateEvents, modelTarget, originComment, pullBody, withKey } from "./cloud-tasks.js";
import { withPluginKeys } from "./plugin-catalog.js";

/** How often a running task's alarm checks its container (alive, under the cap). Never waits on the container itself. */
const CHECK_MS = 2 * 60 * 1000;

const json = (v, status = 200) => Response.json(v, { status });
/** A task with no container (cloud-tasks.js, ENDED). */
const ENDED = ["done", "blocked", "failed", "stopped", "paused"];

export class CloudTask extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new TaskCore({ sql: ctx.storage.sql, container: ctx.container, env, exports: ctx.exports });
  }

  async create(brief) {
    const v = this.core.create(brief);
    if (!v.error) await this.ctx.storage.setAlarm(Date.now() + 10);
    if (!v.error) await this.told(null);
    return v;
  }

  /** The starter's feed hears when the task's status changed since `before` (task.<status>). */
  async told(before) {
    const r = this.core.record();
    if (!r || before?.status === r.status) return;
    await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(r.who.id))
      .recordEvent({ type: `task.${r.status}`, account: r.account, repo: r.repo, task: r.id, detail: r.reason ? { reason: r.reason } : {} })
      .catch(() => undefined);
  }

  async alarm() {
    if (await this.core.expireIfDue((account, name) => this.env.REPO.get(this.env.REPO.idFromName(`${account}/${name}`)))) return this.ctx.storage.deleteAll();
    const before = this.core.record();
    const r = await this.core.tick();
    if (!r) return;
    await this.told(before);
    if (ENDED.includes(r.status)) return this.afterEnd(before, r);
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
  }

  /** Once per run, when it ends: its seconds go to the owner's runner time, and the workspace's erasure is set (unless it is kept). */
  async afterEnd(before, r) {
    if (before && ENDED.includes(before.status)) return;
    await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(r.account)).finishJob(r.job, r.status, r.runSeconds || 0).catch(() => undefined);
    const at = this.core.eraseAt();
    if (at) await this.ctx.storage.setAlarm(at);
    else await this.ctx.storage.deleteAlarm();
  }

  /** The task's branch becomes a pull request into the branch it started from, once. */
  async openPull() {
    const r = this.core.record();
    if (!r || r.pull) return;
    const repo = this.env.REPO.get(this.env.REPO.idFromName(`${r.account}/${r.repo}`));
    const title = r.prompt.trim().split("\n")[0].slice(0, 200) || "KS_C cloud task";
    const pr = await repo
      .pullOp("create", { who: r.who, manage: true, author: { name: r.who.name, email: "" }, writePrefix: null, body: { title, body: pullBody(r), base: r.from, head: r.branch } })
      .catch((e) => ({ error: { message: String(e?.message || e) } }));
    if (!pr || pr.error || !pr.number) return;
    this.core.setPull(pr.number);
    await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(r.who.id)).recordEvent({ type: "pull.opened", account: r.account, repo: r.repo, task: r.id, detail: { number: pr.number } }).catch(() => undefined);
    // The issue or pull request it came from hears about it.
    const c = originComment(r, pr.number);
    if (c) {
      const args = { who: r.who, manage: true, number: c.number, body: { body: c.text } };
      await (c.kind === "issue" ? repo.issueOp("comment", args) : repo.pullOp("comment", args)).catch(() => undefined);
    }
  }

  view() {
    return this.core.view();
  }
  keep() {
    return this.core.keep();
  }
  /** Delete an ended task: everything this object holds goes. */
  async remove() {
    const r = this.core.remove();
    if (r.ok) {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    }
    return r;
  }
  events(since, limit) {
    return this.core.events(since, limit);
  }
  /** A follow-up; one to an ended or paused task starts it again, as the run `job` the caller counted. */
  async followUp(text, who, job = null) {
    const before = this.core.record();
    const r = this.core.followUp(text, who);
    if (r.resumed) await this.resumed(job);
    await this.told(before);
    return r;
  }
  async stop(who) {
    const before = this.core.record();
    const v = await this.core.stop(who);
    const after = this.core.record();
    if (after && ENDED.includes(after.status)) await this.afterEnd(before, after);
    await this.told(before);
    return v;
  }
  pause(who) {
    return this.core.pause(who);
  }
  async handOff(who, device) {
    const before = this.core.record();
    const r = this.core.handOff(who, device);
    await this.told(before);
    return r;
  }
  /** Resume from the workspace, as the run `job` the caller counted. */
  async resume(who, opts, job) {
    const before = this.core.record();
    const r = this.core.resume(who, opts);
    if (r.ok) await this.resumed(job);
    await this.told(before);
    return r;
  }
  async resumed(job) {
    if (job) this.core.save({ ...this.core.record(), job });
    await this.ctx.storage.setAlarm(Date.now() + 10);
  }

  // ── For CloudGate, with the container's token ──

  brief(tok) {
    return this.core.brief(tok);
  }
  identity(tok, repo) {
    return this.core.identity(tok, repo);
  }
  provider(tok, providerId) {
    return this.core.provider(tok, providerId);
  }
  pluginFor(host) {
    return this.core.pluginFor(host);
  }
  async appendEvents(tok, events, opts) {
    const before = this.core.record();
    const r = this.core.appendEvents(tok, events, opts);
    await this.told(before);
    if (r?.openPull) await this.openPull();
    // A refused batch says why, which event and its limit (the gate answers 413): the container sees it, nothing is dropped unsaid.
    return r?.error ? r : r && { ok: true };
  }
  control(tok) {
    return this.core.control(tok);
  }
  async finished(tok, body) {
    const before = this.core.record();
    const end = await this.core.finished(tok, body);
    if (!end) return null;
    await this.told(before);
    await this.afterEnd(before, this.core.record());
    if (end.openPull) await this.openPull();
    return { ok: true };
  }
}

/** The container's side of the hub: `http://hub.cloud/task/<id>/<token>/...`. Everything else is refused. */
export class CloudGate extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/task\/([a-f0-9]{32})\/([A-Za-z0-9_-]{43})\/(.+)$/);
    if (!m) return new Response("Not found.\n", { status: 404 });
    const [, id, tok, rest] = m;
    const task = this.env.CLOUD_TASK.get(this.env.CLOUD_TASK.idFromName(id));
    // Events first: their body is read within its cap, before anything parses it.
    if (rest === "events" && request.method === "POST") return gateEvents(task, tok, request);
    const body = request.method === "POST" && !rest.includes(".git/") && !rest.startsWith("model/") ? await request.json().catch(() => ({})) : null;
    if (rest === "brief" && request.method === "GET") return this.answer(await task.brief(tok));
    if (rest === "control" && request.method === "GET") return this.answer(await task.control(tok));
    if (rest === "finished" && request.method === "POST") return this.answer(await task.finished(tok, body || {}));

    // git to the task's repo, pushing only its own branch.
    const g = rest.match(/^([A-Za-z0-9][A-Za-z0-9._-]{0,99})\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/);
    if (g) {
      const who = await task.identity(tok, g[1]);
      if (!who) return new Response("This task may not use that repo.\n", { status: 403 });
      const headers = new Headers(request.headers);
      for (const k of [...headers.keys()]) if (k.startsWith("x-cloud-")) headers.delete(k);
      headers.set("x-cloud-access", who.access);
      headers.set("x-cloud-write-prefix", who.prefix);
      const stub = this.env.REPO.get(this.env.REPO.idFromName(`${who.account}/${g[1]}`));
      return stub.fetch(new Request(`https://repo/${g[1]}.git/${g[2]}${url.search}`, { method: request.method, headers, body: request.method === "POST" ? request.body : undefined, duplex: "half" }));
    }

    // The model hook: the provider's own host, with the person's key in place of the placeholder.
    const mh = rest.match(/^model\/([A-Za-z0-9_-]{1,64})(\/.*)$/);
    if (mh && request.method === "POST") {
      const p = await task.provider(tok, mh[1]);
      if (!p) return new Response("This task may not use that provider.\n", { status: 403 });
      let target;
      try {
        target = modelTarget(p.provider, mh[2], url.search);
      } catch (e) {
        return new Response(`${e.message}\n`, { status: 403 });
      }
      const key = await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(p.who.id)).openModelKey(p.provider.id);
      if (!key) return new Response(`No ${p.provider.id} key is saved for cloud tasks. Add one in KS_Cloud settings.\n`, { status: 412 });
      const headers = new Headers();
      for (const [k, v] of request.headers) if (!k.startsWith("x-cloud-") && !["host", "content-length", "cf-connecting-ip"].includes(k)) headers.set(k, v);
      const sent = withKey(headers, target, key);
      const res = await fetch(sent.url, { method: "POST", headers: sent.headers, body: request.body, duplex: "half" });
      return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") || "application/octet-stream" } });
    }
    return new Response("Not found.\n", { status: 404 });
  }

  answer(v) {
    return v ? json(v) : new Response("This task's container may not do that.\n", { status: 403 });
  }
}

/**
 * A cloud task's plugin traffic (its plugins' own hosts, hooked for this task by props): the person's key replaces the placeholder in
 * the headers, the address and a text body, over https to that host only. Any other host, or a task that no longer runs, is refused.
 */
export class PluginGate extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    const task = String(this.ctx.props?.task || "");
    if (!/^[a-f0-9]{32}$/.test(task)) return new Response("No task.\n", { status: 403 });
    const p = await this.env.CLOUD_TASK.get(this.env.CLOUD_TASK.idFromName(task)).pluginFor(url.hostname);
    if (!p) return new Response("This task's plugins do not call that host.\n", { status: 403 });
    const keys = await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(p.who.id)).openPluginKeys(p.plugin);
    const text = /json|text|x-www-form-urlencoded/.test(request.headers.get("content-type") || "");
    const body = request.method === "GET" || request.method === "HEAD" ? null : text ? await request.text() : request.body;
    const headers = new Headers();
    for (const [k, v] of request.headers) if (!k.startsWith("x-cloud-") && !["host", "content-length", "cf-connecting-ip"].includes(k)) headers.set(k, v);
    const sent = withPluginKeys({ headers, url: `https://${url.host}${url.pathname}${url.search}`, body }, p.plugin, keys);
    const res = await fetch(sent.url, { method: request.method, headers: sent.headers, body: sent.body, duplex: body && typeof body !== "string" ? "half" : undefined });
    return new Response(res.body, { status: res.status, headers: res.headers });
  }
}
