/**
 * Actions secrets (redesign R8): values a workflow needs while it runs (tokens, passwords, keys) that must not be in the code. Each is sealed
 * with the algorithm the repo picked (AES-256-GCM preset; AES-128-GCM; XChaCha20-Poly1305) under a key derived for this repo alone (HKDF
 * from the hub's HUB_SECRETS_KEY and the repo's id), stored only sealed, never read back, opened only to hand a run its environment, and
 * replaced by *** wherever it appears in that run's log.
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { IssueError } from "./issues.js";

export const SECRETS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, alg TEXT NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL, updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS secrets_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

/** What a repo may pick; the first is the preset. */
export const ALGORITHMS = {
  "aes-256-gcm": { label: "AES-256-GCM", keyBytes: 32, ivBytes: 12 },
  "xchacha20-poly1305": { label: "XChaCha20-Poly1305", keyBytes: 32, ivBytes: 24 },
  "aes-128-gcm": { label: "AES-128-GCM", keyBytes: 16, ivBytes: 12 },
};
export const DEFAULT_ALGORITHM = "aes-256-gcm";
export const MAX_SECRETS = 100;
const MAX_VALUE = 48 * 1024;
const NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Names the runner sets itself, or that would change how the job runs. */
const TAKEN = /^(CLOUD_|KS_|GIT_)|^(PATH|HOME|USER|SHELL|PWD|LANG|TERM|HOSTNAME|NODE_EXTRA_CA_CERTS|PIP_CERT|CARGO_HTTP_CAINFO|SSL_CERT_FILE|LD_PRELOAD|LD_LIBRARY_PATH)$/;

const fail = (s, m) => {
  throw new IssueError(s, m);
};
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;

/** This repo's key for an algorithm: HKDF-SHA256 of the hub's master secret, salted with the repo's id. */
export async function repoKey(master, scope, alg) {
  if (!master || String(master).length < 32) throw new Error("HUB_SECRETS_KEY is not set.");
  const base = await crypto.subtle.importKey("raw", enc.encode(String(master)), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.encode(`cloud repo ${scope}`), info: enc.encode(`cloud secrets ${alg}`) }, base, ALGORITHMS[alg].keyBytes * 8);
  return new Uint8Array(bits);
}

export async function seal(key, alg, plaintext) {
  const a = ALGORITHMS[alg];
  if (!a) throw new Error("No such algorithm.");
  const iv = crypto.getRandomValues(new Uint8Array(a.ivBytes));
  let ct;
  if (alg === "xchacha20-poly1305") ct = xchacha20poly1305(key, iv).encrypt(enc.encode(plaintext));
  else ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]), enc.encode(plaintext)));
  return { alg, iv: b64(iv), ct: b64(ct) };
}

/** Opens a sealed value; a wrong key or a changed byte throws. */
export async function open(key, { alg, iv, ct }) {
  if (alg === "xchacha20-poly1305") return dec.decode(xchacha20poly1305(key, unb64(iv)).decrypt(unb64(ct)));
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]), unb64(ct)));
}

export const algorithmOf = (sql) => one(sql, "SELECT v FROM secrets_meta WHERE k = 'alg'")?.v || DEFAULT_ALGORITHM;

/** Names, when each was changed and by whom, and the algorithm; never values. */
export function listSecrets(sql) {
  return {
    algorithm: algorithmOf(sql),
    algorithms: Object.entries(ALGORITHMS).map(([id, a]) => ({ id, label: a.label })),
    secrets: rows(sql, "SELECT name, alg, updated_at, updated_by FROM secrets ORDER BY name").map((r) => ({ name: r.name, alg: r.alg, updated_at: r.updated_at, updated_by: r.updated_by })),
  };
}

/** A secret's name and value checked (repo and environment secrets alike); returns the name. */
export function checkSecret(name, value) {
  const n = String(name || "");
  if (!NAME.test(n) || TAKEN.test(n)) fail(400, "A secret's name is capital letters, digits and _, not starting with a digit, and not one the runner sets.");
  if (typeof value !== "string" || !value) fail(400, "Give the secret a value.");
  if (enc.encode(value).length > MAX_VALUE) fail(400, "A secret is at most 48 KB.");
  return n;
}

/** Adds or replaces a secret (`env`: { master, scope }). */
export async function saveSecret(sql, env, who, { name, value }) {
  const n = checkSecret(name, value);
  if (!one(sql, "SELECT 1 AS x FROM secrets WHERE name = ?", n) && one(sql, "SELECT COUNT(*) AS c FROM secrets").c >= MAX_SECRETS) fail(409, `A repo has at most ${MAX_SECRETS} secrets.`);
  const alg = algorithmOf(sql);
  const s = await seal(await repoKey(env.master, env.scope, alg), alg, value);
  sql.exec(
    "INSERT INTO secrets (name, alg, iv, ct, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET alg = excluded.alg, iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    n, alg, s.iv, s.ct, Date.now(), who?.name || "",
  );
  return listSecrets(sql);
}

export function deleteSecret(sql, name) {
  if (!one(sql, "SELECT 1 AS x FROM secrets WHERE name = ?", String(name || ""))) fail(404, "There is no such secret.");
  sql.exec("DELETE FROM secrets WHERE name = ?", String(name));
  return listSecrets(sql);
}

/** Every secret, opened: { NAME: value }. Only for handing a run its environment. */
export async function openAll(sql, env) {
  const out = {};
  const keys = {};
  for (const r of rows(sql, "SELECT name, alg, iv, ct FROM secrets ORDER BY name")) {
    keys[r.alg] ||= await repoKey(env.master, env.scope, r.alg);
    out[r.name] = await open(keys[r.alg], r);
  }
  return out;
}

/** Changes the algorithm and seals every secret again with it. */
export async function setAlgorithm(sql, env, alg) {
  if (!ALGORITHMS[alg]) fail(400, "Pick one of the listed algorithms.");
  const all = await openAll(sql, env);
  const key = await repoKey(env.master, env.scope, alg);
  const resealed = [];
  for (const [name, value] of Object.entries(all)) resealed.push({ name, ...(await seal(key, alg, value)) });
  for (const r of resealed) sql.exec("UPDATE secrets SET alg = ?, iv = ?, ct = ? WHERE name = ?", r.alg, r.iv, r.ct, r.name);
  sql.exec("INSERT INTO secrets_meta (k, v) VALUES ('alg', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", alg);
  return listSecrets(sql);
}

/** A log with every secret value of 3 characters or more replaced by ***. Longest first, so one inside another is not half shown. */
export function mask(text, values) {
  let out = String(text);
  for (const v of [...new Set(values)].filter((x) => typeof x === "string" && x.length >= 3).sort((a, b) => b.length - a.length)) out = out.split(v).join("***");
  return out;
}
