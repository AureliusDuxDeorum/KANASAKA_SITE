// GET /api/app/attest-key -- the public half of the key that signs /api/app/attest statements, so a hub (KS_Mesh) can check them offline.
//   200  { alg: "Ed25519", spki: <base64 SubjectPublicKeyInfo> }      404 until KS_ATTEST_KEY is set
// The public key is derived from the private one on every call, so there is no second secret to keep in step with it.
import { jsonResponse } from "../../lib/auth.js";

export async function onRequestGet({ env }) {
  const raw = String(env.KS_ATTEST_KEY || "").trim();
  if (!raw) return jsonResponse({ error: "Not available." }, 404, { "Cache-Control": "no-store" });
  try {
    const pkcs8 = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
    const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", priv);
    const pub = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, { name: "Ed25519" }, true, ["verify"]);
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pub));
    return jsonResponse({ alg: "Ed25519", spki: btoa(String.fromCharCode(...spki)) }, 200, { "Cache-Control": "public, max-age=3600" });
  } catch {
    return jsonResponse({ error: "Not available." }, 404, { "Cache-Control": "no-store" });
  }
}
