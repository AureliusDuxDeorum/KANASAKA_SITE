/**
 * Running one job against a container, apart from any Durable Object, so it can be tested with a container stand-in.
 *
 * A container is anything with `exec(argv, { env, stderr, signal }) → { stdout: ReadableStream, exitCode: Promise<number> }` (the shape of
 * Cloudflare's `ctx.container.exec`). The job's script is in script.js.
 */
import { SCRIPT, readMarkers } from "./script.js";

export const LOG_MAX = 4 * 1024 * 1024;
export const TAIL = 64 * 1024;
export const ARTIFACTS_MAX = 20;
export const ARTIFACT_BYTES_MAX = 10 * 1024 * 1024;

/**
 * Runs the job. `onLog(text)` is called as output arrives (already capped at LOG_MAX); `signal` aborts it (time limit, or a kill).
 * Returns { exit, commit?, error?, log, killed }.
 */
export async function runJob(container, job, { remote, onLog = () => {}, signal }) {
  const env = {
    CLOUD_NONCE: job.nonce,
    CLOUD_REMOTE: remote,
    CLOUD_BRANCH: job.branch,
    CLOUD_FROM: job.from || "",
    CLOUD_SHA: job.sha || "",
    CLOUD_COMMAND: job.command,
    CLOUD_PUSH: job.push ? "1" : "0",
    CLOUD_MESSAGE: job.message || `Run: ${job.command.slice(0, 60)}`,
    CLOUD_AUTHOR_NAME: job.author?.name || "KS_Cloud runner",
    CLOUD_AUTHOR_EMAIL: job.author?.email || "noreply@kanasaka.com",
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    ...(job.vars || {}),
    ...(job.env || {}),
  };
  const proc = await container.exec(["bash", "-c", SCRIPT], { env, stderr: "combined", signal });
  const dec = new TextDecoder();
  let log = "";
  let dropped = 0;
  const reader = proc.stdout.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = dec.decode(value, { stream: true });
      if (log.length + text.length > LOG_MAX) {
        const room = Math.max(0, LOG_MAX - log.length);
        log += text.slice(0, room);
        dropped += text.length - room;
      } else log += text;
      onLog(log);
    }
  } catch (e) {
    if (!signal?.aborted) throw e;
  }
  let exit = null;
  try {
    exit = await proc.exitCode;
  } catch {}
  const { markers, log: clean } = readMarkers(log, job.nonce);
  const killed = Boolean(signal?.aborted);
  return {
    exit: markers.exit !== undefined ? Number(markers.exit) : exit,
    commit: markers.commit || null,
    error: killed ? "stopped" : markers.error || null,
    started: markers.start || null,
    log: dropped ? `${clean}\n[${dropped} more characters of output were not kept]` : clean,
    killed,
  };
}

/** The files a job left in `.cloud-artifacts/` (screenshots, reports), at most ARTIFACTS_MAX of at most ARTIFACT_BYTES_MAX each. */
export async function collectArtifacts(container, work = "/work") {
  const listing = await container.exec(["sh", "-c", `cd "${work}/repo/.cloud-artifacts" 2>/dev/null && find . -maxdepth 1 -type f -printf '%s %f\\n' | head -n 50`], { stderr: "ignore" });
  const out = await listing.output();
  const files = new TextDecoder()
    .decode(out.stdout)
    .split("\n")
    .filter(Boolean)
    .map((l) => ({ size: Number(l.slice(0, l.indexOf(" "))), name: l.slice(l.indexOf(" ") + 1) }))
    .filter((f) => /^[A-Za-z0-9._-]{1,100}$/.test(f.name) && f.size <= ARTIFACT_BYTES_MAX)
    .slice(0, ARTIFACTS_MAX);
  const got = [];
  for (const f of files) {
    const p = await container.exec(["cat", `${work}/repo/.cloud-artifacts/${f.name}`], { stderr: "ignore" });
    const o = await p.output();
    got.push({ name: f.name, data: new Uint8Array(o.stdout) });
  }
  return got;
}
