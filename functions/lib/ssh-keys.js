// SSH keys for git over SSH (KS_Cloud/ssh-gateway): reading a public key line, its fingerprint (as `ssh-keygen -l -E sha256` prints it), and
// looking up whose a key is. A person's key reaches what the person reaches; a deploy key reaches one repo, reading unless allowed to push.

const TYPES = new Set(["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", "ssh-rsa", "sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com"]);
export const MIN_RSA_BITS = 3072;
export const MAX_KEYS = 50;

const b64 = (u8) => btoa(String.fromCharCode(...u8));

/** The pieces of an SSH wire blob: length-prefixed strings. */
function fields(blob) {
  const out = [];
  let at = 0;
  while (at + 4 <= blob.length && out.length < 8) {
    const len = (blob[at] << 24) | (blob[at + 1] << 16) | (blob[at + 2] << 8) | blob[at + 3];
    if (len < 0 || at + 4 + len > blob.length) return null;
    out.push(blob.subarray(at + 4, at + 4 + len));
    at += 4 + len;
  }
  return at === blob.length ? out : null;
}

/** One public key line ("type base64 [comment]") → { type, blob, key, fingerprint, comment } or { error }. */
export async function parsePublicKey(text) {
  const parts = String(text || "").trim().split(/\s+/);
  if (parts.length < 2 || !TYPES.has(parts[0])) return { error: "Paste a public key (the .pub file): ssh-ed25519, ecdsa or ssh-rsa." };
  let blob;
  try {
    blob = Uint8Array.from(atob(parts[1]), (c) => c.charCodeAt(0));
  } catch {
    return { error: "That key is not readable." };
  }
  const f = fields(blob);
  if (!f || !f.length || new TextDecoder().decode(f[0]) !== parts[0]) return { error: "That key is not readable." };
  if (parts[0] === "ssh-rsa") {
    const n = f[2];
    if (!n) return { error: "That key is not readable." };
    let i = 0;
    while (i < n.length && n[i] === 0) i++;
    const bits = (n.length - i) * 8 - (i < n.length ? Math.clz32(n[i]) - 24 : 0);
    if (bits < MIN_RSA_BITS) return { error: `RSA keys need at least ${MIN_RSA_BITS} bits; an ed25519 key is better.` };
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", blob));
  return { type: parts[0], blob, key: `${parts[0]} ${parts[1]}`, fingerprint: "SHA256:" + b64(digest).replace(/=+$/, ""), comment: parts.slice(2).join(" ") };
}

/** Whose key a fingerprint is: { kind: "user", user } or { kind: "deploy", deploy } or null. */
export async function keyOwner(env, fingerprint) {
  const fp = String(fingerprint || "");
  const own = await env.DB.prepare("SELECT k.id, u.id AS user_id, u.account_id FROM code_ssh_keys k JOIN users u ON u.id = k.user_id WHERE k.fingerprint = ?").bind(fp).first();
  if (own) return { kind: "user", keyId: own.id, user: { id: own.user_id, account_id: own.account_id } };
  const d = await env.DB.prepare("SELECT * FROM code_deploy_keys WHERE fingerprint = ?").bind(fp).first();
  return d ? { kind: "deploy", keyId: d.id, deploy: d } : null;
}

/** Whether a fingerprint is already used, by any key. */
export async function fingerprintTaken(env, fp) {
  return Boolean((await env.DB.prepare("SELECT 1 FROM code_ssh_keys WHERE fingerprint = ?").bind(fp).first()) || (await env.DB.prepare("SELECT 1 FROM code_deploy_keys WHERE fingerprint = ?").bind(fp).first()));
}

/** The gateway's secret, compared in constant time. */
export function gatewayOk(request, env) {
  const got = request.headers.get("x-cloud-gateway") || "";
  const want = env.SSH_GATEWAY_KEY || "";
  if (!want || want.length < 32 || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}
