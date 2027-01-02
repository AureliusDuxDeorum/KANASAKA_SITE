/**
 * The runner (ADR 0008, step 3): one Durable Object and one throwaway Cloudflare container per job.
 *
 * The container starts with no internet. Two outbound hooks are the only ways out:
 *   - RepoGate: `http://hub.cloud/job/<id>/<token>/<repo>.git/...`, git to the job's own repo, checked against the job's token and limited to what
 *     the job may do (read; or push to its branch, within an agent's branch prefix). Nothing else of the account is reachable.
 *   - Egress: package registries on an allow-list, GET and HEAD only, so a job can download dependencies but cannot send anything out.
 * A job runs for at most RUNNER_MAX_SECONDS (default 840: an alarm handler's 15 minutes, less a margin). Its log and artifacts go to R2 and
 * are erased with the job record 30 days after it ends.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { runJob, collectArtifacts, TAIL } from "./core.js";
import { mask, open, repoKey } from "../secrets.js";

export const HUB_HOST = "hub.cloud";
const KEEP_MS = 30 * 24 * 3600 * 1000;
const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
export { DEFAULT_ALLOW, allowedHosts } from "./hosts.js";
import { allowedHosts } from "./hosts.js";
const FINAL = new Set(["done", "failed", "stopped", "timeout", "error"]);

function token(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function same(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

/** Downloads only, from the allow-list. */
export class Egress extends WorkerEntrypoint {
  fetch(request) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("A job may only download.\n", { status: 403 });
    if (!allowedHosts(this.env).includes(new URL(request.url).hostname)) return new Response("That host is not on the job's allow-list.\n", { status: 403 });
    return fetch(request);
  }
}

/** git from a job's container to the job's own repo, nothing else. */
export class RepoGate extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/job\/([a-f0-9]{32})\/([A-Za-z0-9_-]{43})\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/);
    if (!m) return new Response("Not found.\n", { status: 404 });
    const [, id, tok, repo, rest] = m;
    const who = await this.env.RUNNER.get(this.env.RUNNER.idFromName(id)).identity(tok, repo);
    if (!who) return new Response("This job may not use that repo.\n", { status: 403 });
    const headers = new Headers(request.headers);
    for (const k of [...headers.keys()]) if (k.startsWith("x-cloud-")) headers.delete(k);
    headers.set("x-cloud-access", who.access);
    if (who.prefix) headers.set("x-cloud-write-prefix", who.prefix);
    const target = `https://repo/${repo}.git/${rest}${url.search}`;
    const stub = this.env.REPO.get(this.env.REPO.idFromName(`${who.account}/${repo}`));
    return stub.fetch(new Request(target, { method: request.method, headers, body: request.method === "POST" ? request.body : undefined, duplex: "half" }));
  }
}

export class Runner extends DurableObject {
  view(job, tail) {
    if (!job) return null;
    const { token: _t, nonce: _n, account: _a, prefix: _p, author: _au, ...pub } = job;
    return { ...pub, ...(tail !== undefined ? { tail } : {}) };
  }

  /** Takes a job (already counted by the account) and starts it from an alarm, so the caller is answered at once. */
  async begin(job) {
    if (await this.ctx.storage.get("job")) return { error: "exists" };
    const j = { ...job, token: token(), nonce: token(12).replace(/[^A-Za-z0-9]/g, ""), status: "queued", created: Date.now() };
    await this.ctx.storage.put("job", j);
    await this.ctx.storage.setAlarm(Date.now() + 10);
    return this.view(j);
  }

  async status() {
    return this.view(await this.ctx.storage.get("job"), (await this.ctx.storage.get("tail")) || "");
  }

  /** Who a job's container is, for RepoGate: only while the job runs, with its token, for its own repo. */
  async identity(tok, repo) {
    const j = await this.ctx.storage.get("job");
    if (!j || j.status !== "running" || j.repo !== repo || !same(tok, j.token)) return null;
    return { account: j.account, access: j.push ? "write" : "read", prefix: j.prefix || null };
  }

  async kill() {
    const j = await this.ctx.storage.get("job");
    if (!j || FINAL.has(j.status)) return this.view(j);
    if (j.status === "queued") return this.view(await this.finish(j, { status: "stopped", error: "stopped before it started" }));
    await this.ctx.storage.put("kill", true);
    this.abort?.abort();
    return this.view(await this.ctx.storage.get("job"));
  }

  async alarm() {
    const j = await this.ctx.storage.get("job");
    if (!j) return;
    if (FINAL.has(j.status)) {
      // Kept 30 days after it ended, then erased with its log and artifacts.
      if (Date.now() >= j.finished + KEEP_MS) {
        const keys = [`job/${j.id}/log`, ...(j.artifacts || []).map((a) => `job/${j.id}/a/${a.name}`)];
        await this.env.REPOS.delete(keys);
        await this.ctx.storage.deleteAll();
      } else await this.ctx.storage.setAlarm(j.finished + KEEP_MS);
      return;
    }
    if (j.status === "queued") await this.run(j);
  }

  async run(job) {
    const c = this.ctx.container;
    if (!c) return this.finish(job, { status: "error", error: "No runner is available here." });
    const limit = Math.min(Number(job.timeout) || 600, Number(this.env.RUNNER_MAX_SECONDS || 840));
    job.status = "running";
    job.started_at = Date.now();
    await this.ctx.storage.put("job", job);
    this.abort = new AbortController();
    const timer = setTimeout(() => this.abort.abort(), limit * 1000);
    let result;
    try {
      // Hooks first: they apply only to a container started after them.
      await c.interceptOutboundHttp(HUB_HOST, this.ctx.exports.RepoGate);
      for (const host of allowedHosts(this.env)) {
        await c.interceptOutboundHttps(host, this.ctx.exports.Egress);
        await c.interceptOutboundHttp(host, this.ctx.exports.Egress);
      }
      if (!c.running) c.start({ image: c.images.base, entrypoint: ["sleep", "infinity"], enableInternet: false, instance: this.env.RUNNER_INSTANCE || "standard-1" });
      await this.ready(c);
      let last = 0;
      // Secrets are opened only now, for this run's environment, and blanked out of everything it logs.
      const opened = await openSealed(job.sealed, this.env.HUB_SECRETS_KEY).catch(() => ({}));
      const hide = Object.values(opened);
      result = await runJob(
        c,
        { ...job, sealed: undefined, vars: { ...(job.vars || {}), ...opened }, env: { NODE_EXTRA_CA_CERTS: CA, PIP_CERT: CA, CARGO_HTTP_CAINFO: CA, SSL_CERT_FILE: CA } },
        {
          remote: `http://${HUB_HOST}/job/${job.id}/${job.token}/${job.repo}.git`,
          signal: this.abort.signal,
          onLog: (log) => {
            if (Date.now() - last < 2000) return;
            last = Date.now();
            this.ctx.storage.put("tail", mask(log, hide).slice(-TAIL));
          },
        },
      );
      if (hide.length) result = { ...result, log: mask(result.log, hide) };
      const artifacts = [];
      if (!result.killed) {
        for (const a of await collectArtifacts(c).catch(() => [])) {
          await this.env.REPOS.put(`job/${job.id}/a/${a.name}`, a.data);
          artifacts.push({ name: a.name, size: a.data.length });
        }
      }
      await this.env.REPOS.put(`job/${job.id}/log`, result.log);
      await this.ctx.storage.put("tail", result.log.slice(-TAIL));
      const killedByPerson = Boolean(await this.ctx.storage.get("kill"));
      const status = result.killed ? (killedByPerson ? "stopped" : "timeout") : result.exit === 0 && !result.error ? "done" : "failed";
      await this.finish(job, { status, exit: result.exit, commit: result.commit, error: result.killed ? (killedByPerson ? "stopped" : `ran past ${limit} seconds`) : result.error, artifacts });
    } catch (e) {
      await this.finish(job, { status: "error", error: String(e?.message || e).slice(0, 500) });
    } finally {
      clearTimeout(timer);
      this.abort = null;
      await c.destroy().catch(() => {});
    }
  }

  async ready(c) {
    for (let i = 0; i < 60; i++) {
      try {
        const p = await c.exec(["true"], { stdout: "ignore", stderr: "ignore" });
        if ((await p.exitCode) === 0) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("The container did not start.");
  }

  async finish(job, fields) {
    const done = { ...job, ...fields, finished: Date.now() };
    done.seconds = job.started_at ? Math.round((done.finished - job.started_at) / 1000) : 0;
    await this.ctx.storage.put("job", done);
    await this.ctx.storage.delete("kill");
    await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(job.account)).finishJob(job.id, done.status, done.seconds);
    // A workflow run's repo hears it ended (its run list, and the inbox of whoever started it).
    await this.env.REPO.get(this.env.REPO.idFromName(`${job.account}/${job.repo}`)).runFinished(job.id, done.status, done.seconds).catch(() => undefined);
    await this.ctx.storage.setAlarm(done.finished + KEEP_MS);
    return done;
  }
}

/** A job's sealed secrets ({ scope, secrets: [{ name, alg, iv, ct }] }), opened: { NAME: value }. */
async function openSealed(sealed, master) {
  if (!sealed?.secrets?.length || !master) return {};
  const out = {};
  const keys = {};
  for (const r of sealed.secrets) {
    keys[r.alg] ||= await repoKey(master, sealed.scope, r.alg);
    out[r.name] = await open(keys[r.alg], r);
  }
  return out;
}
