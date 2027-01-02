# KS_Cloud repos on kanasaka.com: the plan

Date: 2026-12-23. Status: built (phases 1–8); see Release state at the end.
The owner's eight-phase plan, fitted to kanasaka.com's design system (`docs/DESIGN.md`), the KS_Cloud app, and what already runs (KS_Cloud ADR 0008: hub Worker, repo and account Durable Objects, runner, git over HTTPS, the `/repos/` page).

## Decided

1. **Two kinds of owner, and the only way people share is an organization.**
   - **Personal repos** belong to one account and are never shared: no collaborators, no invitations, ever. Single-developer use works exactly as today.
   - **Organization repos** belong to an organization. Its admins add other accounts as members and control their access, their space and what their agents may do; every repo of the organization sits under the organization, never under a member.
   - There is no other path between two accounts. Example: Max creates the organization `studio`, is its admin, adds Lena and Louisa as members, gives Lena write access to `studio/site` and Louisa read access, and caps each one's runner time. Lena's personal repos stay hers alone and Max never sees them.
   - The **Owner** drop-down on New repo decides it: choose yourself and it is a personal repo; choose an organization (one you admin, or one where you may create repos) and it is that organization's repo, managed in the organization's settings with its admins in charge.
   - **User-ready:** every store is keyed by its owner (account or organization) from the start, every route checks the caller's account and, for an organization, the caller's membership and access; the tests prove that no account reaches another account's personal repos or an organization it does not belong to.
2. **Organizations now**, with members, roles, per-member access and limits (Phase 2).
3. **Signed in only.** "Code" is in the site nav for everyone; any `/code/` URL (and the Code nav link) sends a signed-out visitor to `/login/?next=<that URL>` and back after sign-in. No public Code page, nothing under `/code/` is indexed.

## What is already there (and is reused, not rebuilt)

| Exists | Where | Used for |
|---|---|---|
| Site shell: pre-rendered header and footer, full-screen menu, slide-away header on phones | `assets/js/shell.js`, `main.js`, `scripts/prerender.mjs` | the global frame of every repo page |
| Tokens: type scale, 4 px spacing, `--container` 1280, `--radius` 2 px, status colours, themes (device, light, dark, accent), motion setting | `assets/css/tokens.css`, `motion-boot.js` | all repo UI; no new colours or sizes |
| Faces: Chakra Petch (body, UI), Tektur (headings, nav, labels, buttons), Share Tech Mono (ids, hashes, counts) | `assets/fonts/` | as on the rest of the site |
| Components: `.button`, `.badge`, `.callout`, `.data-table`, `.breadcrumb`, `.page-header`, `.prose`, auth form styles, `.index-row` hover inversion | `components.css`, `style.css` | buttons, status, tables, Markdown, forms, list rows |
| The working layout: black void column with `//01` sections beside hairline content | `account/settings/`, `settings.css` | repo sidebar and every settings page |
| Search console, Ctrl+K and `/` | `console.js` | global search (extended, not replaced) |
| Sign-in, session cookie, app sessions, OAuth agent grants | `functions/lib/auth.js`, `app-sessions.js`, `oauth-mcp.js` | one identity for site, repo area, KS_Cloud app and agents |
| Repos API, jobs API, git door, git tokens | `functions/api/repos`, `api/jobs`, `git/`, `lib/cloud-hub.js` | the data behind every page |
| Hub: repos, branches, commits, path-level merge, trash, runner jobs and artifacts | `KS_Cloud/hub` | Overview, Code, Actions |
| KS_Cloud app: icon set (0/45/90°), page states, Repos page | `KS_Cloud/src/lib/icons.ts`, `components/States.tsx`, `pages/Repos.tsx` | the shared icon set and state vocabulary |

Design rules that hold everywhere (DESIGN.md and the owner's UI rules): hairlines instead of boxes, no shadows or glows, one primary action per view, no explainer text, sentence-case, angular geometry; working surfaces follow the site theme, **machine output (code, diffs, logs, terminals) is black in every theme**.

---

## Phase 1: Overall architecture and design system

### Application layout

```
┌ site header (existing: logo · menu · Search · account) ───────────────┐
├ Code bar (new): //CODE  owner / repo ▾   [⌕] [+] [issues] [PRs] [repos] [inbox•] ┤
├────────────┬──────────────────────────────────────────────────────────┤
│ repo       │ content                                    │ side column │
│ sidebar    │ (list → detail)                            │ (meta)      │
│ (black     │                                            │             │
│  void      │                                            │             │
│  column)   │                                            │             │
└────────────┴──────────────────────────────────────────────────────────┘
```

- **Global navigation:** the site header stays (identity, avatar, account menu, site menu); the Code bar under it carries the repo platform's own navigation (Phase 5).
- **Repository workspace:** left sidebar in the Account Settings style (black void column, repo name set in type, sections numbered `//01 Overview … //10 Settings`), content beside it, optional right side column.
- **Global inbox, search, repository creation:** global pages without the sidebar; same content frame.
- **User/account interface:** the site's existing account menu and Account Settings; repo-specific account choices (git tokens, notifications, defaults, organizations) in **Code settings** `/code/settings`, laid out like Account Settings and linked from it.
- **Tenancy:** every request is resolved to one account first, then to the owner it acts in: the account itself (personal repos), or an organization it belongs to, with that membership's role and per-repo access. The site resolves this from D1 and passes the owner and the access level to the hub, which names every object from the owner and refuses any other. No route lists or reads across owners.
- **Address:** everything under `kanasaka.com/code/` (same origin as the login cookie). Repo URLs: `/code/<owner>/<repo>/<section>/...`. `/repos/` redirects to `/code/`.

### Design system for the repo area

| Element | Decision |
|---|---|
| Typography | Site faces and scale only. Page titles Tektur `--text-xl`; section labels Tektur uppercase `--text-xs` with `--tracking-label`; body Chakra Petch `--text-sm`/`--text-md`; every id, sha, branch, count, time in Share Tech Mono. The static-policy test (type scale) applies to the new CSS. |
| Colours | Site neutrals per theme; status only through `--color-ok / warn / danger`; `--color-focus` for the active nav bar and focus ring; black (`#000`) with light text for machine output. No new colour variables. |
| Icons | The KS_Cloud app's icon set (`icons.ts`), exported once as an SVG sprite for the site, so the app and the web show the same marks. Status marks by shape: open (hollow square), closed (filled), merged (two joined squares), draft (dashed), running (45° tick turning), passed (check), failed (cross). Shape carries meaning; colour adds. |
| Buttons | `.button` primary and secondary; icon buttons with labels in tooltips and `aria-label`; one primary per view; destructive actions as secondary + confirm. |
| Cards | **No cards** (DESIGN.md: hairlines, no boxes). "Cards" in this plan are hairline-separated sections; board cards in Projects are the one bordered element (1 px hairline, 2 px radius), the repo mark the one chamfered element. |
| Navigation | Code bar (global), void sidebar (repo), breadcrumbs (`.breadcrumb`, mono separators) only where there is depth. |
| Tables | `.data-table` for tabular data (branches, tokens, insights); list rows for everything people scan and click (repos, issues, PRs, runs, inbox). |
| Lists | One list-row component: state mark, title, mono meta, right-aligned counts and time; inverts on hover like `.index-row`; two lines on phones. One filter bar: query field, state toggle, sort; a sheet on phones. |
| Dialogs | Confirm dialog (destructive: type the name), form dialog (small edits); full-screen on phones; Esc closes, focus is trapped and returned. |
| Breakpoints | Aligned with the site's existing 560 and 1024 px: **phone ≤ 560**, **tablet 561–1023**, **desktop 1024–1439**, **wide ≥ 1440** (reading content capped at `--container` 1280; code, diffs, boards may use the full width). |
| States | Loading: skeleton rows (no spinners); empty: one line + one action; error: what failed + Retry, typed text kept; signed out: to `/login/?next=`; no access: 404 (never "forbidden", names do not leak); offline: a line in the Code bar. The same names as the KS_Cloud app's `States.tsx`. |

### Technical structure

- **Separate module, shared foundations.** The repo platform is its own front-end module: `assets/code/` (bundle) and `assets/css/code.css`, loaded only by `/code/` pages. The site never imports from it. Shared: `tokens.css`, fonts, `shell.js` header, `auth.js`, the session cookie, the icon sprite.
- **Rendering.** One Pages Function serves the pre-rendered `/code/` app shell for every `/code/*` path (real site header on first paint, deep links, back/forward); the module routes on the client. Preact + esbuild bundle, committed and `?v=`-stamped by the existing prerender script (Cloudflare still needs no build command).
- **Data.** Pages call `/api/code/...` on the site (the existing `/api/repos` and `/api/jobs` become part of it), which signs the caller in and calls the hub over its binding, as today.
- **Deliverables:** `docs/DESIGN.md` gains a "Code" section (layout, components, states, breakpoints); a living component page at `/code/design` (like the KS_Cloud app's Design page) showing every component in every state and theme.

---

## Phase 2: Repository management

### Repository landing page `/code/`
- **Recently accessed repositories:** repo marks with name, last activity and open counts; pinned repos first.
- **Repository activity:** a timeline of pushes, PRs, issues, runs and agent work across repos (list rows, grouped by day).
- **Repository statistics:** repos, open issues, open PRs, runs this month, runner time used of the month's budget (mono figures, the site's `.fact` style).
- **Quick actions:** New repo (primary), Import from git URL (later), Connect an agent (the consent flow at `/connect/cloud/`).
- **Repository search:** the filter field over all repos (name, description, language), plus the full repo directory below (with the trash at the end, as today).
- **Responsive:** desktop two columns (recent + statistics | activity); tablet and phone one column in the order statistics, recent (horizontal scroll), activity.

### Organizations

**Model**
- An organization is an owner with **members**. Roles: **Admin** (full control: members, access, limits, settings, delete; the creator is the first, there can be several) and **Member** (what the admins grant). An organization always has at least one admin.
- **Per-member controls**, set by admins:
  - *Repo access:* per repo, none / read / write / maintain (maintain = merge into protected branches, manage issues and labels, run workflows by hand); plus a default for new repos.
  - *May create repos* in the organization (yes/no).
  - *Space:* a share of the organization's storage and runner time (caps per member; the organization's totals come from its own budget, not from any member's personal budget).
  - *Agents:* whether the member's connected agents may work in the organization's repos, and up to which tier (read, change files, run commands); an agent never gets more than its member's own access.
- **Membership is by invitation**: an admin invites an account by its account id; the invitation appears in that person's Code inbox; nothing is shared until they accept. Leaving, or being removed, cuts access at once (their agent grants to the organization's repos end with it); their commits, issues and comments stay.
- **Personal stays personal:** membership gives access to organization repos only; it never exposes a member's personal repos, inbox or tokens to the organization or its admins.
- **Names:** account ids and organization names share one namespace, so `/code/<owner>` is never ambiguous: D1 `code_owners (name PRIMARY KEY, kind, user_id|org_id)`, with the same rules and reserved words as account ids (`account-id.js`).
- **Data (site D1, read on every request):** `code_orgs`, `code_org_members (org_id, user_id, role, may_create, storage_cap, runner_cap, agent_tier)`, `code_org_invites`, `code_repo_access (org_id, repo, user_id, level)`, `code_org_audit` (who changed what). The hub stores repos under the organization's owner key and its own budget in an organization object.

**Pages**
- *Organization page* `/code/<org>`: name, description, mark; its repos (shared list and filter, only those the viewer may see); open issues and PRs counts; members (names only, for members).
- *New organization* `/code/organizations/new`: name (live availability), description; the creator becomes admin; opens the organization's settings at Members.
- *Organization settings* `/code/<org>/settings` (admins only), the void layout:
  `//01 General` (name, description, mark) · `//02 Members` (invite, role, remove; pending invitations) · `//03 Repos & access` (a matrix of repos × members on desktop, a per-member list on phones; defaults for new repos) · `//04 Limits` (organization budget, per-member space and runner caps, current use) · `//05 Agents` (allowed or not, highest tier, which members' agents are active) · `//06 Audit` (membership, access and settings changes) · `//07 Danger zone` (rename, delete: repos first go to the trash).
- *Member's view:* members see the organization page and their access; admins see the settings.

**Everywhere else**
- **Owner drop-down** (New repo, transfer): yourself, then organizations where you are admin or may create repos.
- **Code bar switcher, inbox, issues, PRs, repos:** grouped and filterable by owner (you, each organization).
- **Assignees and reviewers** in an organization repo: members with access to it and their agents; in a personal repo: you and your agents.
- **Inbox pointers are per person:** an event in an organization repo writes a pointer for each member it concerns (mentioned, assigned, review requested, watching), never a copy of the data.
- **Transfer:** a personal repo can move into an organization you may create repos in (it then follows the organization's rules); an organization repo moves out only by an admin, and only to that admin's own account. Old URLs redirect.
- **Account deletion:** deleting an account removes its memberships; an account that is the last admin of an organization must hand admin to another member or delete the organization first.

### Repository creation `/code/new`

One form column (max 720 px), sections separated by hairlines, a live summary of what will be created, one primary button.

| Field | Function | Notes |
|---|---|---|
| Owner | Repository owner | a drop-down: yourself (a personal repo, never shared) or an organization you admin or may create repos in (the repo is the organization's; access follows its settings). Accounts without an id choose it once; the site allows a change every 180 days, and old URLs redirect |
| Name | Repository name | letters, digits, `.`, `-`, `_`; live check for format and duplicates (`GET /api/code/repos/<name>` → 404 means free); the resulting URL shown in mono |
| Description | Optional description | 350 characters |
| README | Initialize README | seeded with name and description |
| .ksignore | Initialize ignore file | templates: Node, Python, Rust, Go, Tauri, Java, C/C++, Unity, none (see below) |
| License | Select a license | MIT, Apache-2.0, GPL-3.0, AGPL-3.0, LGPL-3.0, MPL-2.0, BSD-2-Clause, BSD-3-Clause, Unlicense, none; one-line "permits / requires" summary, full text one click away, year and holder filled in and editable; texts from the SPDX list, stored in the site |
| Hash algorithm | SHA-1 / SHA-256 | fixed at creation (see below) |
| Visibility | — | always **Private** (ADR 0008: no public repos); shown as a fixed line, not a choice |
| Default branch | — | `main`, editable here and later in Settings |

- **Initialization:** one request creates the repo and, if any of README / .ksignore / LICENSE was chosen, the first commit with those files on the default branch. With none chosen the repo starts empty and its landing shows the clone and push commands.
- **Validation:** on blur and on submit; errors under the field; the button stays enabled and says what is missing.
- **Duplicate names:** checked live and again atomically in the account object (the hub already refuses duplicates and names in the trash).
- **Confirmation:** after create, the new repo's Overview opens with a toast ("Created") and the clone URL in view; no extra confirmation step.

**.ksignore.** git reads only `.gitignore`. The repo keeps the file as `.ksignore` and the platform makes it work: the KS_Cloud app's clones and the runner set `core.excludesFile` to the repo's `.ksignore`, the web editor and secret scanning honour it, and the clone box shows the one-line command for a plain git clone (`git config core.excludesFile .ksignore`). Same syntax as `.gitignore`, so templates are shared.

**SHA-1 vs SHA-256.** Not cosmetic; decided per repo at creation and stored in its metadata:
- *Object ids:* 40 hex (20 bytes) vs 64 hex (32 bytes) in every object id, tree entry, ref and pack index.
- *Hub:* the git code takes the format from the repo: hashing (`crypto.subtle` SHA-1 or SHA-256), id length in tree parsing and writing, delta base ids, pack trailers, the zero id, and the `object-format=sha256` capability in the advertisement; a push in the other format is refused.
- *Storage:* unchanged layout (objects by id in the repo's SQLite and R2); the id length is the only difference.
- *Compatibility:* git 2.29+ clones SHA-256 repos (they then work normally); older git and some tools (and mirroring to GitHub) do not. The form says "SHA-1: works with every git tool" and "SHA-256: newer git only, cannot be changed later".
- *Initialization:* the first commit is written in the chosen format; the KS_Cloud app and runner check `git --version` before cloning a SHA-256 repo.
- *Tests:* every hub test runs in both formats.

---

## Phase 3: Repository workspace

The sidebar sections, each with its own working function. Build order: **Overview, Code, Issues, Pull requests**, then Agents, Actions, Projects, Security & Quality, Insights, Settings.

| Section | Contents | Function | Built on |
|---|---|---|---|
| Overview | Repository dashboard | README, about (description, license, languages, hash format, size), clone box, open work, last runs, agent activity, health (protected main, checks, findings) | hub info, tree, blob, log |
| Code | Files, folders, branches, commits | folder list, black file view, edit and commit (with stale check), history, commit diff, branches, compare, find file | hub tree/blob/commit/log/branches; new: compare, file history |
| Issues | Repository issues | list with filters; issue thread with comments, labels, assignees (you, organization members with access, and agents), references, close from commits | new in hub: issues, comments, labels |
| Pull Requests | PR management | list; PR with Conversation, Commits, Checks, Files (diff with line comments), reviews, merge / squash / rebase; agent branches open PRs | new: line diff, line-level merge, PRs, reviews |
| Agents | AI agent management | agents with access to the repo, their branches, PRs, jobs; change access, pause, revoke | OAuth grants, runner jobs |
| Actions | Automated workflows | `.ks/workflows/*.yml` on push, PR, by hand, on schedule; runs, black logs, artifacts, re-run, cancel; checks on PRs | existing runner |
| Projects | Project boards | boards with columns, cards from issues and PRs, table view | new: boards |
| Security & Quality | Security and code quality | secret scanning on push, dependency audit, license check, findings with dismiss, guards status | runner + hub push hook |
| Insights | Repository analytics | commit activity, contributors (people and agents), code frequency, languages, runner time; chart + `.data-table` | hub log |
| Settings | Repository configuration | General, Branches (protection), Actions (allowed hosts, limits), Agents (default access), Danger zone (rename, delete) | account settings layout |

Each section: list → detail, the shared list row, filter bar and states; detail pages keep the sidebar.

---

## Phase 4: Global inbox

- **Global inbox** `/code/inbox`: all issues, all pull requests, all repositories, notifications, activity updates; tabs or left filter rail: All, Issues, Pull requests, Repos, Mentions, Reviews, Actions, Agents.
- **Repository inbox** `/code/<owner>/<repo>/inbox`: the same page filtered to one repo (its issues, PRs, notifications, activity).
- **No duplicated data.** Each person's inbox stores only **pointers** (repo, kind, number or run id, reason, time, read/done) written when something happens in a repo; titles, states and assignees are read from the repo objects when the inbox is shown (batched, cached briefly). Deleting or renaming in a repo is reflected at once.
- **Functions:** filtering (kind, repo, reason, state), sorting (newest, oldest, recently updated), search, read/unread (dot), done, status marks, assignment indicator (you / an agent), repo filter; bulk actions; keyboard (`e` done, `x` select); swipe on touch.
- **Counts** feed the Code bar's inbox, issues and PR icons (one source, no second count).

---

## Phase 5: Global top navigation (the Code bar)

Under the site header, on every `/code/` page.

| Icon | Function |
|---|---|
| Search | global search (the site's console, opened on repo results) |
| + | Create: New repo, New issue, New pull request (repo-aware) |
| Issues | global issues |
| PR | global pull requests |
| Repository | repository directory |

- **Current repository indicator:** `//CODE` mark, then `owner / repo ▾` (switcher: recent repos and a filter) and the branch when it matters.
- **User avatar, account menu:** already in the site header; not repeated (one account menu on the page).
- **Notifications:** the inbox icon with an unread dot and count.
- **Small screens:** the Code bar becomes one compact row: repo indicator (truncated) + Search + Inbox + a menu icon opening a sheet with Create, Issues, PRs, Repos. The site header's slide-away on scroll applies to both bars together.

---

## Phase 6: Website integration

A **shared application shell**, separate modules.

| Normal website | Repository platform |
|---|---|
| home, product pages, tours, downloads, legal, support, account management | `/code/` dashboard, repository workspace, global inbox, development tools |
| `assets/js/*`, `assets/css/style.css`, `components.css` | `assets/code/*`, `assets/css/code.css` |

**Signed out:** "Code" stays visible in the site nav and the account menu; following it, or any `/code/` URL, goes to `/login/?next=<that URL>` and returns there after sign-in (decision 3). The `/code/` Function checks the session before serving the shell, so no page and no data is sent to a visitor who is not signed in.

**Shared:** authentication (session cookie, `auth.js`), user identity (account id, avatar, account menu), design tokens and fonts, navigation conventions (site header, breadcrumbs, focus, motion and theme settings), session management (one login, sign-out ends both).

**One-way dependency:** the repo module may use the site's tokens, shell and auth; the site never imports repo components. The only site changes are links: "Code" in the site nav and account menu (`shell.js`), a "Code" entry in Account Settings pointing to Code settings, and the Ctrl+K console calling the repo search endpoint when opened inside `/code/`. The KS_Cloud app and the consent page link into the same URLs.

---

## Phase 7: Responsive design

| Device | Width | Layout |
|---|---|---|
| Desktop | ≥ 1024 | full void sidebar (240 px) + Code bar + content + side column (280 px); multi-column dashboards; full tables; split diffs from 1280 |
| Tablet | 561–1023 | sidebar collapses to an icon rail (expands over the content on tap); dashboards in two columns; tables drop secondary columns; side column moves under the content |
| Mobile | ≤ 560 | compact Code bar; bottom navigation for the five main repo sections (Overview, Code, Issues, PRs, More); slide-out repository menu from the left for the rest; stacked sections; horizontally scrollable tables where columns matter; full-screen dialogs and sheets; touch targets ≥ 44 px; unified diffs; sticky primary action (comment, merge, commit) at the bottom |

Every page has its own responsive spec and its own layout test; the code view and logs scroll horizontally on small screens with a wrap toggle.

---

## Phase 8: Testing, refinement and deployment

**Functional** (site `npm test` and hub tests extended): repository creation (each field, both hash formats, duplicates, initialization), navigation (every section reachable, deep links, back/forward), issues, pull requests (diff, review, every merge method, conflicts), inbox aggregation (pointers resolve, no duplicates, read state), search, settings, website integration (signed out → login → back, sign-out, theme and motion carried over).

**Responsive:** Playwright screenshots and layout assertions (no horizontal page scroll, no overlapping controls, touch target sizes) at **320, 375, 430, 768, 1024, 1440, 1920 px**, in light and dark, with motion off, for every page.

**Technical:** authentication (session, app session, git tokens, agent tokens), authorization (every route refuses other accounts and agents out of scope; 404 not 403), API responses (shape tests per endpoint), database integrity (repo objects and pointers stay consistent; hash format respected), error handling (every state rendered), performance (first paint with the pre-rendered header; large repo, long log, slow phone), security (Markdown sanitizer, no HTML injection in file and log views, CSRF, rate limits, a review like the earlier ones), cross-browser (Chromium, Firefox, WebKit via Playwright; real Safari on iOS before release).

**Deployment:** each phase ships behind the `/code/` path when its tests pass; hub first, then site; D1 migrations given as commands before the push; the site's `main` only on the owner's word.

---

## Hub work this adds

- Owners: repo objects keyed by owner (account or organization); an organization object with its budget; per-member caps enforced in the runner and on pushes; transfer between owners.
- Access levels in the hub (read / write / maintain / admin) from the identity the site passes; branch protection honours maintain.
- Site D1 migrations for owners, organizations, members, invitations, repo access and audit (given as commands before the push).
- Isolation tests in every hub and site test world: two accounts and one organization with an admin and two members of different access; every route checked for each of them.

---

## Release state

| Phase | Live | Commits |
|---|---|---|
| 1–2 Frame, repo management, organizations | yes (migration 031) | site `a22daa6d`, hub `f32e086` |
| 3 Workspace: code, issues, pulls, agents, actions, protection, projects, security, insights | yes (migration 032) | site through `1d569a40`, hub through `48afdd2` |
| 4 Inbox · 5 Code bar | yes | site `d92b8674`, `de7bac6f`; hub `82d5927` |
| 6 Website integration | no: site push | site `70d240f1`; KS_Cloud app `c8c18f8` (needs an app release) |
| 7 Responsive · 8 Tests | no: site push | site `bba04cb9` and after |

How a release goes: hub first (`npx wrangler deploy` in KS_Cloud/hub), then any new migration applied by the owner (`npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/<file>`), then the site's `main` on the owner's word.

Tests: site `npm test` (Code: `code-api`, `code-agents`, `code-app`, `code-markdown`); hub `HUB_E2E=1 npm test` in KS_Cloud/hub (runs the Worker in `wrangler dev`); layout `tests/code-layout.test.mjs` against a running site (every page, 7 widths, light and dark, motion off).

Open:
- Cross-browser: the layout test runs in Chromium only. Firefox and WebKit need Playwright's own browser builds (a download), and real Safari on iOS needs a device.
- Workflow runs are checked end to end only with containers off (they end as "Could not run"); a real run on the deployed runner is still to be seen.
- Dependency audit (Security & quality) needs network access from the runner; secret scanning, health and findings are built.
- Swipe gestures in the inbox (buttons and keys do the same).
