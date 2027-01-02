# Code redesign: an application shell after GitHub, in KANASAKA's design

Date: 2026-12-23. Status: R1–R7 done and live; R8 in part (see Status below).

## Why

Code works, but it reads as pages under the marketing site: there is no place that lists your repos, your account or Code's own settings, and
most sections are one page where GitHub has several. The owner wants Code to be a development platform you can live in, structured like
GitHub (the references: GitHub's left drawer, home, repo code page, branches, repo settings, insights, the + menu and the account menu),
built in KANASAKA's design, with every view a page of its own: 250-300 pages in the end.

## Decided (owner)

1. **Code stays under kanasaka.com, under the site header.** On `/code/` pages the header's entries (Products, Code, Security, Support,
   Company, Download) are replaced by Code's own; the logo (or Home) goes back to the landing page, where the site's entries return.
2. **The swap is animated** (both directions): with motion Full the old entries leave and the new arrive in a short stagger; Reduced fades;
   Off swaps at once.
3. **A left menu** navigates everything: Code's global pages, your repos, your avatar with an account menu, and a gear for **Code settings,
   which are separate from the site's Account Settings**.
4. **GitHub is the structure, KANASAKA is the look**: tokens, Tektur / Chakra Petch / Share Tech Mono, hairlines, black machine output, the
   motion setting. No GitHub colours, shapes or wording copied.
5. Features GitHub has and KS_Cloud does not (Wiki, Discussions, Stars, Forks, Gists, Marketplace, Codespaces, Releases/Tags, Webhooks,
   Environments, Deploy keys) are **later phases with their own backend work**, not empty pages.

## Approaches considered (header)

- **Chosen: one header, two sets of entries.** `shell.js` renders the header in a site mode or a Code mode; pre-render writes the Code
  mode into `code/index.html`. Going between the site and Code is a full page load, so the animation is the site's cross-document View
  Transition, with the header's entry groups given their own `view-transition-name` (old group out, new group in). No second header, no
  JavaScript swap racing the page.
- Rejected: the Code app rewriting the site header in the browser (the header would flash the site entries first, and leaving Code needs
  the same in reverse on every site page).
- Rejected: a separate Code header (two headers to keep in step; the owner wants the site's header).

## The shell

```
┌ site header ─ logo │ Home Inbox Issues Pull requests Repositories │ // Search  [+ New]  (avatar) ┐
├ left menu (240 px) ─────────┬ page ─────────────────────────────────────────────────────────────────┤
│ Home                        │ (repo pages) owner / repo ▾   branch          [Watch] [⋯]             │
│ Inbox                       │ Code Issues Pull requests Agents Actions Projects Security Insights … │
│ Issues                      │ ┌ section sub-menu ┐ ┌ content ─────────────────────────────────────┐ │
│ Pull requests               │ │ General          │ │                                              │ │
│ Repositories                │ │ Access           │ │                                              │ │
│ Projects                    │ │ Branches …       │ │                                              │ │
│ Organizations               │ └──────────────────┘ └──────────────────────────────────────────────┘ │
│ ── Your repos ──── [filter] │                                                                      │
│ owner/repo …  Show more     │                                                                      │
│ (avatar) name          ⚙    │                                                                      │
└─────────────────────────────┴──────────────────────────────────────────────────────────────────────┘
```

- **Header, Code mode.** Entries: Home (`/code/`), Inbox, Issues, Pull requests, Repositories. Download becomes **+ New** (New repo, New
  issue / New pull request in a repo, New organization, Import repository later). Search (`//`) opens the console on repos. The account
  control stays the site's (one account control on the page). The logo goes to `/`.
- **Left menu.** From 1024 px always visible (sticky, scrolls on its own); below that a drawer from the left behind a menu button. Global
  entries with counts from the inbox; "Your repos" (recent first, then all, a filter, Show more); at the bottom the avatar and display name
  opening the **account menu** (Code profile, Your repositories, Your organizations, Code settings, Account Settings (site), Sign out) and a
  gear for Code settings.
- **The Code bar retires.** Its global icons live in the header and the menu; owner / repo ▾ and the branch move into the repo header.
- **Repo header.** `owner / repo ▾` (the switcher), visibility badge, then the **tab bar**: Code, Issues, Pull requests, Agents, Actions,
  Projects, Security & quality, Insights, Settings (counts on Issues and Pull requests). On phones the tabs scroll sideways; the bottom bar
  for the five main sections stays.
- **Section sub-menus** on the left of the content where a section has sub-pages (Settings, Insights, Branches, Security & quality, Code
  settings, organization settings), collapsing to a select-like list on phones.

## Page inventory

Counted as distinct views with their own address. ✱ = exists today (may be restyled or split). ◇ = later phase (needs new backend).

**Global (24)**: Home ✱ · Inbox (All ✱, Issues, Pull requests, Mentions, Reviews, Actions, Agents, Done) 8 · Issues: Created, Assigned,
Mentioned, Closed 4 · Pull requests: Created, Assigned, Review requests, Mentioned, Merged 5 · Repositories ✱ · Projects (all repos) ·
Organizations list · Search: Repos ✱, Issues, Pull requests, Code ◇ 3+1◇ · New repo ✱ · New organization ✱

**Code settings (18)**, separate from the site: Profile (name in Code, avatar from the site, bio) · Appearance (theme, density, diff view,
tab size, code font) · Accessibility (motion for Code, focus outlines) · Notifications (what reaches the inbox, email digest ◇) · Inbox rules ·
Git tokens ✱ · SSH keys ◇ · GPG keys ◇ · Agents & connections (all connected agents, their grants) · Agent activity log · Organizations ✱ ·
Invitations ✱ · Runner usage (minutes, per owner) · Storage (per repo) · Security log (Code events) · Sessions in Code · Applications (OAuth
clients you allowed) · Danger zone (leave all organizations)

**Owner pages (14)**: a person: Overview ✱, Repositories, Projects, Organizations · an organization: Overview ✱, Repositories, Projects,
People, Teams ◇, Settings: General ✱, Members ✱, Invitations, Access ✱, Agents, Runner limits, Audit log ✱, Danger zone

**Repo: Code (32)**: Overview ✱ · Files ✱ · File ✱ · File: blame · File: history ✱ · File: raw · Edit file ✱ · New file ✱ · Upload files ·
Delete file · Commits ✱ · Commit ✱ · Commit: files · Branches: Overview ✱, Yours, Active, Stale, All 5 · New branch · Compare ✱ · Compare
picker · Tags ◇ · Releases ◇ 2 · Find file ✱ · Clone / download · Activity (push log) · Graph (network) · Contributors (per path) · README full

**Repo: Issues (14)**: Open ✱, Closed ✱, All ✱ (one view, three states) 3 · Issue ✱ · New issue ✱ · Labels ✱ · Label edit · Milestones ◇ ·
Milestone ◇ · Issue templates (settings) · Assigned to you · Created by you · Mentioning you · Pinned

**Repo: Pull requests (16)**: Open ✱, Merged ✱, Closed ✱ 3 · New ✱ · PR Conversation ✱ · Commits ✱ · Checks ✱ · Files ✱ · PR review
summary · Review requests · Created by you · Assigned to you · Drafts · Ready to merge · Merge queue ◇ · Compare from PR

**Repo: Agents (8)**: Overview ✱ · Agent (one agent: access, branches, pulls, jobs) · Agent branches · Agent pulls · Agent jobs · Add agent ·
Activity log · Agent policies (who may add)

**Repo: Actions (14)**: All runs ✱ · Workflow (runs of one) · Run ✱ · Run: job log · Run: artifacts · Run by hand ✱ (dialog → page) ·
Workflow file · Caches ◇ · Runners (usage for this repo) · Usage · Waiting runs · Failed runs · Scheduled workflows · New workflow (templates)

**Repo: Projects (10)**: List ✱ · Board ✱ · Table ✱ · Roadmap ◇ · Project settings · Columns · Archived cards · Closed projects · New project ✱ ·
Project insights

**Repo: Security & quality (12)**: Overview ✱ · Secrets: open, dismissed ✱ 2 · Secret finding · Dependencies: open, dismissed, fixed ✱ 3 ·
Advisory (one) · Dependency list (all packages) · Health ✱ · Policy (SECURITY.md) · Audit history

**Repo: Insights (12)**: Pulse · Contributors ✱ · Community (health files) · Traffic ◇ · Commits ✱ · Code frequency ✱ · Languages ✱ · Dependency
graph · Network · Forks ◇ · Runner usage ✱ · Agent activity

**Repo: Settings (30)**: General ✱ · Access (who in the org) · Moderation ◇ · Pull requests (merge methods allowed, branch delete on merge) ·
Rulesets ◇ · Branches ✱ · Branch rule (one) · Tags ◇ · Actions: general, workflows allowed, runner limits 3 · Agents (default access) ·
Webhooks ◇ 2 · Environments ◇ · Pages ◇ · Security: secret scanning, dependency audit 2 · Deploy keys ◇ · Secrets and variables ◇ 2 ·
Integrations · Notifications · Rename ✱ · Transfer ✱ · Danger zone ✱ · Archive ◇ · Visibility (private only, says so) · Features (turn
Issues / Projects / Actions on or off) · Labels defaults · Issue templates · Inbox defaults

**Repo inbox, misc (8)**: Inbox ✱ · Repo search: issues, pulls, code ◇ · Deleted (trash) · Repo activity feed · Watchers ◇ · Stargazers ◇

**Wiki ◇ (6) · Discussions ◇ (8) · Gists ◇ (6) · Stars ◇ (2) · Marketplace ◇ (4)** — listed so the shell has room for them.

Totals: about **200 pages built on what exists** (✱ restyled or split, the rest new views on existing data) and about **60 more ◇** with
their backend: **~260**.

## Phases

- **R1 Shell** (this phase): header Code mode with the animated swap; left menu with repos, avatar, account menu, gear; Code settings
  scaffold (its own section, routed); repo header with the tab bar; the Code bar retired; layout test updated.
- **R2 Code settings** (18 pages) and **owner / organization pages** (14).
- **R3 Repo Code area** (32): blame, raw, upload, branch views, activity, graph.
- **R4 Issues and Pull requests** (30): filtered views, label pages, review views.
- **R5 Agents, Actions, Projects** (32).
- **R6 Security & quality, Insights** (24).
- **R7 Repo settings** (30) and global pages (24).
- **R8 ◇ features**, each its own small project with backend: Releases/Tags, Webhooks, Wiki, Discussions, Stars/Forks, Gists.

Each phase: every new page gets a route, its states (loading, empty, error, no access), the layout test at 7 widths in both themes, and
the API tests for any new endpoint; deploy hub first when it changes, then the site on the owner's word.

## Rules that hold

No explainer text; white working surface / black machine output; one primary action per view; every interactive element animated and
gated by the motion setting; no browser-default controls (Select, custom checkbox); signed-in only; nothing outside `code-app/` imports
the app.

## Status (2026-12-26)

- R1–R7 done, each with its own commits, tests and the layout check at 7 widths in both themes.
- R8 done so far: Releases and Tags, Milestones, Webhooks (https to public addresses only, names resolved first, signed, rate-limited,
  turned off after ten failures), Actions secrets (the repo picks the encryption, AES-256-GCM preset), SSH keys and deploy keys with
  the SSH gateway (`KS_Cloud/ssh-gateway`, waiting for its VPS).
- R8 still to do, each with its own backend: Pages (decided yes; needs its own domain, the security policy page and a hosting section
  in the Terms), repo archive, stars and watchers, forks, GPG signature checks, wiki, discussions, gists, teams, rulesets,
  environments, merge queue, roadmap view, traffic, code search. Marketplace left out.
- About 200 distinct pages today; the rest of R8 adds about 50–60.
