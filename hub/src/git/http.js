/**
 * git's smart HTTP protocol (version 0/1, stateless), served over a repo store. The same door for the app, a person's `git`, agents and the runner.
 *
 * A store is: getObject(oid) → {type,data}|null, putObjects([{oid,type,data}]), listRefs() → Map(name → oid), head() → ref name,
 * updateRefs([{name, old, new}]) → [{name, ok, reason?}] where each update applies only if the ref still holds `old` (one writer per repo makes that atomic).
 *
 * What is left out on purpose: side-band (errors are reported in report-status), multi_ack (a client without ACKs simply sends every have),
 * and deltas in what we send (whole objects; every git reads them). Each can be added without changing the store.
 */
import { SHA1, concat, dec, oidOk, zeroOf } from "./bytes.js";
import { FLUSH, pkt, readPkts } from "./pkt.js";
import { reachable } from "./objects.js";
import { readPack, writePack } from "./pack.js";

const AGENT = "agent=cloud-hub/0.1";

async function body(request) {
  const raw = request.body ? (request.headers.get("content-encoding") === "gzip" ? request.body.pipeThrough(new DecompressionStream("gzip")) : request.body) : null;
  return raw ? new Uint8Array(await new Response(raw).arrayBuffer()) : new Uint8Array();
}

const reply = (type, bytes, status = 200) => new Response(bytes, { status, headers: { "content-type": type, "cache-control": "no-cache" } });

/** The refs this caller may see: all of them, or those `visible` allows. */
async function seenRefs(store, visible) {
  const refs = await store.listRefs();
  return visible ? new Map([...refs].filter(([name]) => visible(name))) : refs;
}

async function advertise(store, service, visible) {
  const fmt = store.format || SHA1;
  const refs = await seenRefs(store, visible);
  const head = await store.head();
  const caps =
    service === "git-upload-pack"
      ? [AGENT, `object-format=${fmt.name}`, ...(refs.has(head) ? [`symref=HEAD:${head}`] : [])]
      : [AGENT, `object-format=${fmt.name}`, "report-status", "delete-refs", "atomic"];
  const lines = [];
  const entries = [...refs.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  if (service === "git-upload-pack" && refs.has(head)) entries.unshift(["HEAD", refs.get(head)]);
  if (entries.length === 0) lines.push(pkt(`${zeroOf(fmt)} capabilities^{}\0${caps.join(" ")}\n`));
  entries.forEach(([name, oid], i) => lines.push(pkt(i === 0 ? `${oid} ${name}\0${caps.join(" ")}\n` : `${oid} ${name}\n`)));
  return concat([pkt(`# service=${service}\n`), FLUSH, ...lines, FLUSH]);
}

async function uploadPack(store, input, visible) {
  const fmt = store.format || SHA1;
  const isOid = (x) => oidOk(fmt, x);
  const { lines } = readPkts(input);
  const wants = [];
  const haves = [];
  let done = false;
  for (const l of lines) {
    if (!l.data) continue;
    const s = dec.decode(l.data).trim();
    if (s.startsWith("want ")) wants.push(s.slice(5, 5 + fmt.hexLen));
    else if (s.startsWith("have ")) haves.push(s.slice(5, 5 + fmt.hexLen));
    else if (s === "done") done = true;
  }
  if (!wants.length || !wants.every(isOid)) return reply("application/x-git-upload-pack-result", concat([pkt("ERR no wants\n")]), 400);
  const advertised = new Set((await seenRefs(store, visible)).values());
  if (!wants.every((w) => advertised.has(w))) return reply("application/x-git-upload-pack-result", pkt("ERR want is not a ref tip\n"), 400);
  const get = (oid) => store.getObject(oid);
  const known = [];
  for (const h of haves) if (isOid(h) && (await store.getObject(h))) known.push(h);
  // Without multi_ack the client is told the first commit both sides have ("ACK"), which ends its search; "NAK" when there is none yet.
  const ack = pkt(known.length ? `ACK ${known[0]}\n` : "NAK\n");
  if (!done) return reply("application/x-git-upload-pack-result", ack);
  const stop = known.length ? new Set((await reachable(get, known, new Set(), fmt)).keys()) : new Set();
  const objects = await reachable(get, wants, stop, fmt);
  return reply("application/x-git-upload-pack-result", concat([ack, await writePack([...objects.values()], fmt)]));
}

async function receivePack(store, input, { canUpdate }) {
  const fmt = store.format || SHA1;
  const isOid = (x) => oidOk(fmt, x);
  const ZERO = zeroOf(fmt);
  const { lines, rest } = readPkts(input, { untilFlush: true });
  const commands = [];
  let caps = [];
  for (const l of lines) {
    if (!l.data) continue;
    let s = dec.decode(l.data);
    const nul = s.indexOf("\0");
    if (nul >= 0) {
      caps = s.slice(nul + 1).trim().split(" ");
      s = s.slice(0, nul);
    }
    const [old, neu, name] = s.trim().split(" ");
    if (!isOid(old) || !isOid(neu) || !name?.startsWith("refs/")) return reply("application/x-git-receive-pack-result", pkt("ERR bad command\n"), 400);
    commands.push({ name, old, new: neu });
  }
  const out = [];
  let unpack = "ok";
  try {
    if (rest < input.length) {
      const objects = await readPack(input.subarray(rest), (oid) => store.getObject(oid), { fmt });
      await store.putObjects(objects);
    }
  } catch (e) {
    unpack = String(e.message || e).replace(/\n/g, " ");
  }
  const results = [];
  if (unpack !== "ok") for (const c of commands) results.push({ name: c.name, ok: false, reason: "unpacker error" });
  else {
    const allowed = [];
    for (const c of commands) {
      const why = (c.new !== ZERO && !(await store.getObject(c.new)) && "missing object") || (await canUpdate(c));
      if (why) results.push({ name: c.name, ok: false, reason: why });
      else allowed.push(c);
    }
    // With `atomic`, one refusal refuses them all, as git promises the client.
    if (caps.includes("atomic") && results.length) for (const c of allowed) results.push({ name: c.name, ok: false, reason: "atomic push failed" });
    else results.push(...(await store.updateRefs(allowed)));
  }
  out.push(pkt(`unpack ${unpack}\n`));
  for (const r of results) out.push(pkt(r.ok ? `ok ${r.name}\n` : `ng ${r.name} ${r.reason}\n`));
  out.push(FLUSH);
  return reply("application/x-git-receive-pack-result", concat(out));
}

/**
 * Serves one repo. `path` is what follows the repo in the URL (`info/refs`, `git-upload-pack`, `git-receive-pack`).
 * `access` is `"read"` or `"write"`; `canUpdate({name, old, new})` returns (or resolves to) a reason to refuse a ref change, or null;
 * `visible(name)`, when given, says which refs this caller may see and fetch.
 */
export async function serveGit(request, path, store, { access, canUpdate = () => null, visible }) {
  const url = new URL(request.url);
  if (request.method === "GET" && path === "info/refs") {
    const service = url.searchParams.get("service");
    if (service !== "git-upload-pack" && service !== "git-receive-pack") return new Response("Only smart HTTP is served.\n", { status: 403 });
    if (service === "git-receive-pack" && access !== "write") return new Response("This access does not allow pushing.\n", { status: 403 });
    return reply(`application/x-${service}-advertisement`, await advertise(store, service, visible));
  }
  if (request.method === "POST" && path === "git-upload-pack") return uploadPack(store, await body(request), visible);
  if (request.method === "POST" && path === "git-receive-pack") {
    if (access !== "write") return new Response("This access does not allow pushing.\n", { status: 403 });
    return receivePack(store, await body(request), { canUpdate });
  }
  return new Response("Not found.\n", { status: 404 });
}
