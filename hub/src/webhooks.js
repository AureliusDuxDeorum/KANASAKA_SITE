/**
 * Webhooks (redesign R8): a repo tells an address of its choosing what happened (push, issues, pull requests, releases, runs). Because the
 * hub makes those requests, where they may go is narrow: https only, a public address, never a KANASAKA or hub address, no user:password,
 * no redirects followed (a redirect counts as a failure), a short timeout and a small cap on what is read back. Each delivery is signed
 * (HMAC-SHA256 of the body with the hook's secret, shown once when the hook is made); ten failures in a row turn a hook off.
 */
import { IssueError } from "./issues.js";

export const WEBHOOK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS webhooks (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, secret TEXT NOT NULL, events TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_at INTEGER, last_status TEXT);
  CREATE TABLE IF NOT EXISTS webhook_deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, hook INTEGER NOT NULL, event TEXT NOT NULL, status TEXT NOT NULL,
    code INTEGER NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0, request TEXT NOT NULL DEFAULT '', response TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS webhook_deliveries_hook ON webhook_deliveries (hook, id);
`;

export const EVENTS = ["push", "issues", "pull_request", "release", "workflow_run"];
export const MAX_HOOKS = 20;
export const MAX_FAILURES = 10;
export const TIMEOUT_MS = 10_000;
export const RESPONSE_MAX = 2048;
const KEEP_DELIVERIES = 50;
/** Names the hub may never call: ours, and the names private networks use. */
const OUR_DOMAINS = ["kanasaka.com", "workers.dev", "pages.dev"];
const PRIVATE_SUFFIXES = [".local", ".localhost", ".internal", ".intranet", ".lan", ".home", ".corp", ".private"];

const fail = (s, m) => {
  throw new IssueError(s, m);
};
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;

/** Whether an IPv4 or IPv6 address (as text) is loopback, private, link-local, shared, reserved or a mapped one of those. */
export function privateAddress(ip) {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (!v6.includes(":")) return false;
  if (v6 === "::" || v6 === "::1") return true;
  const mapped = v6.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return privateAddress(mapped[1]);
  if (/^::ffff:/.test(v6)) return true;
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v6);
}

/**
 * Whether a webhook may point at `url`: { ok, url } or { ok: false, error }. Numeric hosts that are not dotted quads (2130706433, 0x7f.1)
 * are refused outright, since resolvers read them as addresses.
 */
export function checkUrl(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return { ok: false, error: "That is not an address." };
  }
  if (u.protocol !== "https:") return { ok: false, error: "Webhooks use https." };
  if (u.username || u.password) return { ok: false, error: "No user name or password in the address." };
  if (u.port && !(u.port === "443" || Number(u.port) >= 1024)) return { ok: false, error: "Use port 443 or one from 1024 up." };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost") return { ok: false, error: "That address is not public." };
  if (host.startsWith("[")) {
    if (privateAddress(host)) return { ok: false, error: "That address is not public." };
  } else if (/^[\d.]+$/.test(host) || /^0x/i.test(host) || /^[0-9a-fx.]+$/i.test(host.split(".")[0]) && !/[g-wyz]/i.test(host) && /\d/.test(host.split(".").at(-1))) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || privateAddress(host)) return { ok: false, error: "That address is not public." };
  } else {
    if (!host.includes(".")) return { ok: false, error: "That address is not public." };
    if (PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, error: "That address is not public." };
    if (OUR_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return { ok: false, error: "Webhooks cannot call KANASAKA's own addresses." };
  }
  return { ok: true, url: u.toString() };
}

/** The signature header's value for a body. */
export async function sign(secret, body) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return "sha256=" + [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const cleanEvents = (events) => [...new Set((Array.isArray(events) ? events : []).filter((e) => EVENTS.includes(e)))];
const shape = (h, withSecret = false) => ({
  id: h.id,
  url: h.url,
  events: JSON.parse(h.events),
  active: !!h.active,
  failures: h.failures,
  created_at: h.created_at,
  last_at: h.last_at,
  last_status: h.last_status,
  ...(withSecret ? { secret: h.secret } : {}),
});

function hookRow(sql, id) {
  const h = one(sql, "SELECT * FROM webhooks WHERE id = ?", Number(id));
  if (!h) fail(404, "There is no such webhook.");
  return h;
}

export const getHook = (sql, id) => shape(hookRow(sql, id));
export const listHooks = (sql) => ({ hooks: rows(sql, "SELECT * FROM webhooks ORDER BY id").map((h) => shape(h)), events: EVENTS });
/** The active hooks that want an event (with their secrets, for signing). */
export const hooksFor = (sql, event) => rows(sql, "SELECT * FROM webhooks WHERE active = 1 ORDER BY id").map((h) => shape(h, true)).filter((h) => h.events.includes(event));

export function createHook(sql, { url, events }) {
  const c = checkUrl(url);
  if (!c.ok) fail(400, c.error);
  const ev = cleanEvents(events);
  if (!ev.length) fail(400, "Choose at least one event.");
  if (one(sql, "SELECT COUNT(*) AS n FROM webhooks").n >= MAX_HOOKS) fail(409, `A repo has at most ${MAX_HOOKS} webhooks.`);
  const secret = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  sql.exec("INSERT INTO webhooks (url, secret, events, created_at) VALUES (?, ?, ?, ?)", c.url, secret, JSON.stringify(ev), Date.now());
  return shape(one(sql, "SELECT * FROM webhooks WHERE id = (SELECT MAX(id) FROM webhooks)"), true);
}

/** Address, events, on or off (turning one on starts its failure count again). */
export function updateHook(sql, id, { url, events, active }) {
  const h = hookRow(sql, id);
  if (url !== undefined) {
    const c = checkUrl(url);
    if (!c.ok) fail(400, c.error);
    sql.exec("UPDATE webhooks SET url = ? WHERE id = ?", c.url, h.id);
  }
  if (events !== undefined) {
    const ev = cleanEvents(events);
    if (!ev.length) fail(400, "Choose at least one event.");
    sql.exec("UPDATE webhooks SET events = ? WHERE id = ?", JSON.stringify(ev), h.id);
  }
  if (active !== undefined) sql.exec("UPDATE webhooks SET active = ?, failures = CASE WHEN ? THEN 0 ELSE failures END WHERE id = ?", active ? 1 : 0, active ? 1 : 0, h.id);
  return getHook(sql, h.id);
}

export function deleteHook(sql, id) {
  const h = hookRow(sql, id);
  sql.exec("DELETE FROM webhook_deliveries WHERE hook = ?", h.id);
  sql.exec("DELETE FROM webhooks WHERE id = ?", h.id);
  return { deleted: h.id };
}

/** Keeps one delivery (the last 50 per hook) and counts failures in a row; the tenth turns the hook off. */
export function recordDelivery(sql, hookId, { event, status, code = 0, ms = 0, request = "", response = "" }) {
  const now = Date.now();
  sql.exec("INSERT INTO webhook_deliveries (hook, event, status, code, ms, request, response, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", hookId, event, status, code, ms, String(request).slice(0, 16384), String(response).slice(0, RESPONSE_MAX), now);
  sql.exec(`DELETE FROM webhook_deliveries WHERE hook = ? AND id NOT IN (SELECT id FROM webhook_deliveries WHERE hook = ? ORDER BY id DESC LIMIT ${KEEP_DELIVERIES})`, hookId, hookId);
  if (status === "ok") sql.exec("UPDATE webhooks SET failures = 0, last_at = ?, last_status = ? WHERE id = ?", now, status, hookId);
  else if (status === "skipped") sql.exec("UPDATE webhooks SET last_at = ?, last_status = ? WHERE id = ?", now, status, hookId);
  else sql.exec(`UPDATE webhooks SET failures = failures + 1, last_at = ?, last_status = ?, active = CASE WHEN failures + 1 >= ${MAX_FAILURES} THEN 0 ELSE active END WHERE id = ?`, now, status, hookId);
}

export const listDeliveries = (sql, hookId) => ({
  deliveries: rows(sql, "SELECT * FROM webhook_deliveries WHERE hook = ? ORDER BY id DESC", Number(hookId)).map((d) => ({ id: d.id, event: d.event, status: d.status, code: d.code, ms: d.ms, request: d.request, response: d.response, at: d.at })),
});

/**
 * Sends one delivery: a POST with the event's JSON, signed, not following redirects, cut off after TIMEOUT_MS, reading at most RESPONSE_MAX
 * bytes back. Returns what recordDelivery keeps. `fetchImpl` is for tests.
 */
/** Whether every address a name resolves to (A and AAAA, by DNS over HTTPS) is public. A name that does not resolve is refused. */
export async function resolvesPublic(host, fetchImpl = fetch) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return !privateAddress(host);
  const found = [];
  for (const type of ["A", "AAAA"]) {
    const r = await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(3000) }).catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    for (const a of j?.Answer || []) if (a.type === 1 || a.type === 28) found.push(a.data);
  }
  return found.length > 0 && !found.some(privateAddress);
}

export async function deliver(hook, event, payload, { fetchImpl = fetch, id = crypto.randomUUID() } = {}) {
  const body = JSON.stringify(payload);
  const started = Date.now();
  const c = checkUrl(hook.url);
  if (!c.ok) return { event, status: "refused", code: 0, ms: 0, request: body, response: c.error };
  // The name is looked up first: one that leads into a private network is refused, whatever it is called.
  if (!(await resolvesPublic(new URL(c.url).hostname, fetchImpl))) return { event, status: "refused", code: 0, ms: Date.now() - started, request: body, response: "That address does not lead to a public server." };
  try {
    const res = await fetchImpl(c.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "content-type": "application/json", "user-agent": "KANASAKA-Code-Webhooks/1", "x-ks-event": event, "x-cloudelivery": id, "x-ks-signature": await sign(hook.secret, body) },
      body,
    });
    let text = "";
    if (res.body) {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      while (text.length < RESPONSE_MAX) {
        const { done, value } = await reader.read();
        if (done) break;
        text += dec.decode(value, { stream: true });
      }
      reader.cancel().catch(() => undefined);
    }
    const ok = res.status >= 200 && res.status < 300;
    return { event, status: ok ? "ok" : "failed", code: res.status, ms: Date.now() - started, request: body, response: res.status >= 300 && res.status < 400 ? "Redirects are not followed." : text.slice(0, RESPONSE_MAX) };
  } catch (e) {
    return { event, status: "failed", code: 0, ms: Date.now() - started, request: body, response: e?.name === "TimeoutError" ? "No answer within 10 seconds." : "Could not connect." };
  }
}

/** Deliveries in the last hour across a repo's hooks (at most HOURLY are sent; the rest are kept as skipped). */
export const HOURLY = 100;
export const deliveredLastHour = (sql) => one(sql, "SELECT COUNT(*) AS n FROM webhook_deliveries WHERE at > ? AND status != 'skipped'", Date.now() - 3600_000).n;
