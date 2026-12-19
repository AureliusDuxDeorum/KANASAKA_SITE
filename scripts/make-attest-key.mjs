// Makes the Ed25519 key that signs /api/app/attest statements and prints it as the one line KS_ATTEST_KEY wants. Run it yourself and set the secret directly:
//   node scripts/make-attest-key.mjs | npx wrangler pages secret put KS_ATTEST_KEY --project-name kanasaka-site
// Nothing is written to disk. The line is a secret: it goes into the pipe and nowhere else.
import { generateKeyPairSync } from "node:crypto";
const { privateKey } = generateKeyPairSync("ed25519");
process.stdout.write(privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
