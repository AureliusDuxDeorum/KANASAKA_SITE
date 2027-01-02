# KS_Cloud rename — plan

Spec: `KS_C1/docs/superpowers/specs/2026-12-26-ks-cloud-design.md`, Part 1. The online service (repos, hub, the Code section, git and SSH
hosts, KS_Cloud's database cloud) is named KS_Cloud. The KS_Cloud desktop app keeps its name. Internal identifiers (Worker names, D1 tables,
`/api/code`, `/git`) stay.

1. **Routes.** The app shell moves from `code/index.html` to `cloud/index.html` (prerender writes it); `functions/cloud/[[path]].js` serves
   it for every `/cloud/` address (signed in only, as before); `functions/code/[[path]].js` answers 301 to the same path and query under
   `/cloud`; `_routes.json` includes `/cloud*`; `_redirects` sends `/repos` to `/cloud/repos`. The app's router `BASE` and every in-app
   path become `/cloud`. `/api/cloud/...` answers as an alias of `/api/code/...`.
   Test: `/code/x/y?z` 301s to `/cloud/x/y?z`; `/cloud/...` without a session goes to login with `next=/cloud/...`; the routes test uses
   `/cloud`.
2. **Visible text.** The header link, page titles (`… | KANASAKA`), the left menu, empty states, emails, the OAuth consent and connect pages,
   account settings: "Code" as the service, "KS_Cloud repos", "KS_Cloud cloud", "KS_Cloud hub" read KS_Cloud. A repo's own "Code" tab stays (it is the
   repo's source code).
3. **Legal.** Privacy Policy section 13 and the Terms read KS_Cloud; the three Terms copies stay in sync (`tests/terms*`). If the tests
   need a new version for a wording change, it becomes 17 with the effective date.
4. **Other apps.** KS_Cloud hub (user-facing strings, README), KS_Code (the plugin's cloud push and pull, the repo picker's Cloud), KS_Mesh and
   KS_AIM (only their mentions of KS_Cloud's cloud).
5. **Checks.** Site `npm test`, hub tests, the layout test on `/cloud`, KS_Code `npm test` and build.
