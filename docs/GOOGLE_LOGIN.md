# Sign in with Google

OpenID Connect authorization-code flow with PKCE, done on the server (`functions/lib/google.js`, `functions/api/auth/google/`).

## Setup (once)

1. Google Cloud Console → APIs & Services → Credentials → **Create OAuth client ID** → *Web application*.
   - Authorised redirect URI: `https://kanasaka.com/api/auth/google/callback`
   - Consent screen scopes: `openid`, `email`, `profile` (nothing sensitive, so no Google verification review is needed beyond the basic brand check).
2. Cloudflare Pages → Settings → Variables and Secrets (production): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (secret).
3. Apply the migration: `npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/023_google_login.sql`
4. Without the two variables the buttons stay on the page, and pressing one returns to `/login/` with "Sign in with Google is not available right now."

## Flow

| Step | What happens |
| --- | --- |
| `GET /api/auth/google/start` | state, nonce and a PKCE verifier go into an httpOnly `__Host-ks_gstate` cookie (10 min); redirect to Google |
| `GET /api/auth/google/callback` | state checked, code exchanged (secret + verifier), ID token claims checked (issuer, audience, expiry, nonce, `email_verified`) |
| known Google subject | signed in (the two-factor step first if the account has one) |
| verified site account with the same email | Google is linked to it, then as above. An *unverified* account with that email is taken over: its password is replaced by an unusable one and it is marked verified, so whoever registered it cannot get in |
| new | the profile is parked in `google_pending` (20 min, httpOnly `__Host-ks_gpending`), redirect to `/login/google/` |
| `POST /api/auth/google/complete` | the visitor chose an account ID and accepted the Terms; the account is created with email (verified), display name and picture from Google, linked to the Google subject, and signed in |

What is imported: email, display name (cleaned to the characters the site allows) and the profile picture (only from `*.googleusercontent.com`, size and signature checked, same rules as an uploaded avatar). The Google subject ID is the link; nothing else from Google is stored.

Accounts made this way have no usable password. They can set one through *Forgot password* whenever they like.

Tables: `user_identities (provider, subject, user_id)` and `google_pending`. Events in `auth_events`: `google_start`, `google_failed`, `google_linked`, `login_success` / `register_success` with `method: google`.

## KS Stocks desktop app

KS Stocks signs in the same way KS_Link does (a request the app opens, the person signs in with Google in their own browser, the app collects the result with a PKCE verifier), with one difference at the end: KS Stocks has no relay and no client secret, so instead of a code it gets an ordinary website session cookie.

| Step | What happens |
| --- | --- |
| `POST /api/auth/google/app-begin` | `{ code_challenge, remember? }`; returns `{ request, url }`. The request id is prefixed `st_` |
| browser | the person opens `url` (the normal `/api/auth/google/start?app=...`), signs in with Google, gives a two-factor code or chooses an account ID if the account needs it, and lands on `/stocks/connected/` |
| `POST /api/auth/google/app-poll` | `{ request, code_verifier, remember? }`; `pending`, `expired`, or `approved` with the session payload and a `Set-Cookie` for the session (one live session per account, as after a password sign-in) |

The `st_` prefix keeps the two apps apart: `/api/ks-link/google-poll` refuses a KS Stocks request and `app-poll` refuses a KS_Link one, and each lands on its own "connected" page. Needs only `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, not the KS_Link client variables. Events: `stocks_google_begin`, `login_success` with `method: stocks-app-google`.

## Closed desktop app

The desktop database app is no longer a sign-in client. New Google and password sign-ins for any client outside `APP_CLIENTS` are refused. A leftover `kd_` Google request is treated as expired and cannot create a session.

## Not covered

The KS_Link app sign-in (`/api/ks-link/login`) is still email + password, so a Google-only account has to set a password first. The privacy policy does not yet name Google as a sign-in provider.

## KS_Mesh hub

KS_Mesh signs in as an app with its own client name, so its device shows in the account's device list as "KS_Mesh (<host>)" and the person can remove it there. `POST /api/app/google/begin` takes `{ code_challenge, client: "ks-mesh" }`; the request id is prefixed `km_` and is collected at the same `/api/app/google/poll`, which creates the session for the client the prefix names (a `km_` request a `ks-mesh` one). The browser lands on `/products/ks-mesh/connected/`. `begin` without a `client` is refused. Events: `ksmesh_google_begin` (its own per-address allowance of 15 in 15 minutes), `login_success` with `method: app:ks-mesh-google`. `/api/ks-link/google-poll` refuses `km_` requests as it refuses `kd_` and `st_` ones.

