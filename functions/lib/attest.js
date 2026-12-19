// A short-lived signed statement of who an app is signed in as, for KS_Mesh (and, later, other hubs): "account X, signed in on client Y, at time T".
//
// Why not hand Mesh the app's session token: that token is the app's whole sign-in and lasts weeks. A statement lasts two minutes, names its audience, carries
// a nonce Mesh chose, and can be checked offline against the site's public key, so it also works on an intranet that cannot reach kanasaka.com.
//
//   ksa1.<base64url payload JSON>.<base64url Ed25519 signature over "ksa1." + payload part>
//   payload: { v:1, iss:"kanasaka.com", aud, sub:accountId, email, client, iat, exp, nonce }
//
// The signing key is KS_ATTEST_KEY (PKCS#8, base64). Nothing is issued until it is set.
export const ATTEST_TTL_SECONDS = 120;
export const ATTEST_AUDIENCES = new Set(["ks-mesh"]);

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function signingKey(env) {
  const raw = String(env.KS_ATTEST_KEY || "").trim();
  if (!raw) return null;
  try {
    return await crypto.subtle.importKey("pkcs8", fromB64(raw), { name: "Ed25519" }, false, ["sign"]);
  } catch {
    return null;
  }
}

/** Returns the statement, or null while no key is configured (the endpoint then answers 404). */
export async function issueAttestation(env, { aud, accountId, email, client, nonce }, now = Math.floor(Date.now() / 1000)) {
  const key = await signingKey(env);
  if (!key) return null;
  const payload = b64url(enc.encode(JSON.stringify({ v: 1, iss: "kanasaka.com", aud, sub: accountId, email, client, iat: now, exp: now + ATTEST_TTL_SECONDS, nonce })));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, key, enc.encode(`ksa1.${payload}`));
  return `ksa1.${payload}.${b64url(sig)}`;
}
