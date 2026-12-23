# KANASAKA design system

Direction: **disciplined deep-tech**. Keep the angular KS logo, Tektur and the black and ice-grey identity (the "white" of the dark and accent themes is ice grey `#DFE5EB`; the light theme keeps real white); run it like an institution: one grid, a strict type scale, one accent, real content, sci-fi flourishes only as rare accents. Information first, flourish second.

## Where things live

| File | Holds |
|---|---|
| `assets/css/tokens.css` | every number shared by all pages: type scale, tracking, space, radius, motion, container, status colours |
| `assets/css/style.css` | theme colours (dark / light / accent), base elements, older page-specific components |
| `assets/css/redesign.css` | glass header, motion, text-only buttons |
| `assets/css/components.css` | the reusable building blocks below |
| `assets/css/home.css` | home page only |

`tests/static-policy.test.mjs` fails on off-scale font sizes, letter-spacing, radii and literal status colours. If you need a new value, add a token here first.

## Foundations

- **Type:** angular faces, all self-hosted (`assets/fonts/`, SIL OFL texts alongside): **Chakra Petch** (400 and 600, cut corners like the logo) for body and UI text; **Tektur** 600 for display headings, nav, labels and buttons; **Share Tech Mono** (400) for the HUD, `//` codes, ids, versions and hashes, so the mono looks the same on every OS instead of being whatever the visitor has installed. The tokens `--font-body`, `--font-display` and `--font-mono` carry the stacks, so a page never names a font itself; the hero and account-wire canvases read the same mono (400 only: the face has no bold). Inter (the earlier body face, round and neutral) was removed.
  Scale: `--text-2xs 11 / xs 12 / sm 14 / md 16 / lg 18 / xl 24 / 2xl 32` + `--text-display-1 / -2` (fluid). Body line-height 1.6, display 1.15.
  Uppercase text uses `--tracking-label` (0.08em) or `--tracking-wide` (0.16em); large display type uses `--tracking-display` (-0.01em).
- **Space:** 4 px base (`--space-1` ... `--space-32`). One container (`--container`, 1280 px) with `--gutter` side padding; sections use `--section-pad`. Header, content and footer share the same left and right edges (on pages with the vertical wordmark rail all three get the same right padding).
- **Colour:** neutral ramp per theme + status colours (`--color-ok / warn / danger`, darker in the light theme). Dark is the default; light and accent are user options built from the same variables. Body text >= 4.5:1 in every theme (checked when tokens change). The KS colour is **KS purple `#3e0958`** (`--ks-purple`): the normal themes use no colour except the Alpha tag (`.badge--alpha`, purple fill, ice-grey text); the accent theme is the dark theme with near-black neutrals and almost no purple: the Alpha tag plus a dim tint (`--color-focus`, #7d4f9f) for focus rings, selected borders and active bars, because the brand purple itself is too dark to see on near-black. Glow, wordmark, borders and text stay neutral.
- **Shape:** `--radius` 2 px everywhere (avatars `--radius-round`). Hairline borders instead of shadows. Signature motif: the chamfered corner (`.card--chamfer`), echoing the logo; use sparingly.
- **Motion:** `--duration-fast` 150 ms, `--duration-base` 300 ms, one easing. Ambient motion only in the home hero.

## Components (`components.css`)

`.container`, `.page-header` (+ `.breadcrumb`, `.page-lead`, `.page-actions`), `.section`, `.section-header` (`.kicker`), `.statement`, `.feature-list` / `.feature`, `.spec-list`, `.badge` (`--alpha`, `--ok`), `.callout`, `.card` (`--chamfer`), `.data-table`, `.cta-band`, `.prose`, footer columns, and the home-page set: `.index-list` / `.index-row` (typographic product and principle rows, inverting on hover), `.thesis` (a sentence that brightens word by word, `assets/js/home.js`), `.fact-grid` (figures; those marked `data-live` are filled from the site's own API), `.chip-strip`.

## Templates

| Template | Used for |
|---|---|
| Home | `index.html`: morphing wireframe hero with the value sentence over its lower part (eyebrow with status badge, headline, one sentence, two buttons), then two product tiles |
| Product | `products/ks-link/`: page header, feature list, platform spec list, alpha callout, CTA band |
| Listing | `downloads/`: page header, data table, prose notes |
| Prose | `legal/security/`, install notes: `.container.prose` |
| Statement | `company/about/` |
| In development | every unfinished page: page header + callout, `noindex`, not linked from nav/footer |

## Information architecture

The nav and footer (`NAV`, `FOOTER_COLUMNS` in `assets/js/shell.js`) list **only pages that exist**. A page enters the nav when it has real content; until then it keeps its URL, uses the *In development* template and stays `noindex`. The test suite checks this.

Current nav: Products (KS_Link, Technical overview) · Downloads · Security · Company (About, Changelog) · Support (FAQ, System status, Contact) · Legal. Each dropdown label is a real link to a small overview page (`/products/`, `/company/`, `/support/`, `/legal/`): clicking it navigates on desktop, hover/focus opens the list; on phones the label expands the list and an "<Section> overview" row links to the page.

### Shell, pre-render and SEO

The header and footer are **in the HTML of every page**, not built in the browser: `assets/js/shell.js` holds the nav/footer data and pure render functions; `node scripts/prerender.mjs` (`npm run prerender`) writes them into each page between `<!-- shell:header -->` / `<!-- shell:footer -->` markers, and `main.js` only hydrates them (listeners, sign-in controls, the `is-auth-pending` reveal). After changing the nav, a page's `<title>` or `<meta name="description">`, or adding a page, run `npm run prerender`; `npm test` fails if any page is stale. The header is a floating bar and the menu is a full-screen overlay at every width (the old 1320 px collapse is gone): section labels in Saira Light, every page of the section listed under them, Esc closes it.

The same script also sets `?v=<content hash>` on every `/assets/js` and `/assets/css` URL (in the pages and in the script loaders inside `main.js`), so a changed file always has a new URL and a browser cannot keep running a stale copy next to new pages or API rules (a stale `auth.js`/`tos.js` once sent an old Terms version and broke registration). Never edit `?v=` numbers by hand; run `npm run prerender` after changing any script or stylesheet (`npm test` fails if it is out of date).

The same script maintains `<!-- seo -->` blocks (canonical, Open Graph, Twitter card, Organization JSON-LD on the home page; `assets/images/og-default.png`), `sitemap.xml` and the `Sitemap:` line in `robots.txt`. A page is *indexable* when it has a title and a 50-160 character description, no `noindex`, and is not an account/auth page or listed in `UNLISTED_PREFIXES` (`scripts/prerender.mjs`). `404.html` is a normal page (noindex) that Cloudflare Pages serves for unknown URLs.

New page checklist: copy a page skeleton, write a unique title and description, add `<div id="site-header"></div>` / `<div id="site-footer"></div>` slots (or copy the markers), add it to `NAV`/`FOOTER_COLUMNS` if it has real content, run `npm run prerender`, run `npm test`.

### Header on narrow screens

The nav always lives in the menu button (the bar holds Search, the Download button and the menu button), and so do the sign-in controls: `.header-auth` is hidden and the same controls (Log In / Register, or the account link when signed in) live inside the open menu as `.nav-account` (rendered by `shell.js`, kept in step with `.header-auth` by `main.js` `refreshHeader`). On phones (560 px and below) the header is one row (logo left, Search and the menu button right, ~67 px instead of ~118 px) and slides away while scrolling down, returning on scroll up, at the top, when the menu opens or when focus enters it (`initHeaderAutoHide` in `main.js`, `.is-hidden` in `style.css`).

## Home page film and figures

The home hero is a 14 s, 77 kB film (`assets/video/ks-site-hero.mp4` / `.webm`, poster `assets/images/ks-site-hero-poster.webp`), made in the KS_AD_Remotion project (`src/Hero/Hero.tsx`, composition `Hero`; re-render with `npx remotion render Hero out/ks-site-hero.mp4 --codec=h264 --crf=26`). By rule it holds at most three things on screen, geometry only at 0/45/90 degrees, one easing, no camera or glow, black and ice grey only. With motion off or data saver on it stays the poster. Figures on the home page are never typed in: `data-live` figures are read from `/api/ks-c/version.json`, `/api/ks-link-updater/version.json` and `assets/site-meta.json`; `npm run stamp` (run after `npm run prerender`) writes the test and page counts into the latter.

## Motion

Everything animated is gated in one place, `assets/js/motion.js` + `assets/css/motion.css` (and `assets/js/motion-boot.js`, a tiny synchronous script that sets the same attributes before the first paint), by two attributes on `<html>`:

- `data-motion` = `full | reduced | off`: what the person/device allows. The OS "reduce motion" setting always forces `off`; otherwise the saved choice (Account > Customization > Motion: Automatic / Full / Reduced / Off, or the console); Automatic = full, except when data saver is on (core count/memory are not used: tablets and phones report small numbers while being fast, and every effect is compositor-only).
- `data-fx` = `0 | 1 | 2`: `1` = every animation (Dark **and** Light), `2` = the same plus the **glitch** effects (Accent only); reduced/off force `0`.

With `off` the page is completely static and no motion code runs. Rules: animate only `transform`/`opacity` continuously; one-shot wipes may use `clip-path`; effects pause offscreen / in hidden tabs; JS effects share one rAF loop (`KanasakaMotion.raf`); no inline styles (classes + `style.setProperty`); at most two continuous effects visible at once (home: ASCII hero + grid floor; content pages: none). Tests lint keyframe properties, require every animation in `motion.css` to be gated by `data-motion`, and require every glitch rule to be keyed to `data-fx="2"`.

| Effect | Dark + Light (fx 1) | Accent only (fx 2, glitch) |
|---|---|---|
| Reveal choreography (section rules draw, items rise in a stagger) | yes | |
| Heading decode (hex scramble resolves into the text; page H1, statement, section/CTA h2) | yes | re-scrambles on hover |
| Bracket reticles on cards, callouts, CTA bands; `[ LABEL ]` button brackets | yes | idle tick flicker; 1-beat tear on button/nav/logo hover |
| Nav: sliding indicator, stepped dropdown | yes | |
| Scroll-progress hairline, status pulse on Alpha tags, theme-change wipe | yes | |
| Page transitions (cross-document View Transitions, stepped wipe) | yes | + 1-frame tear |
| Boot sequence (first view per session; true values; any key skips) | yes | lines arrive corrupted, then resolve |
| Live HUD (UTC clock, session timer, viewport, NET state, motion level) | yes | page code ticks on load |
| KS_Site terminal (`//` in the header, Ctrl/Cmd+K, `/`) | yes | glitch on open/error; the `//` carries a blinking cursor |
| Hero: morphing wireframe (tesseract, KS mark, four products) | yes | pointer tilt |
| Hero: scroll hint (label over a hairline, a bright segment runs down it; gone after the first scroll) | yes | |
| Scanlines | yes | |
| Product-strip hover (decode, reticle, scanlines) | yes | "COMING SOON" flicker |

The **KS_Site terminal** (`assets/js/console.js`, `assets/css/console.css`) opens from the `//_` with the word "Search" next to it in the header (or Ctrl/Cmd+K, or `/`). It is a search bar dressed as a cmd window (quiet title bar "KS_Site", `KSS:\>` prompt, in the page's own theme colours) over the site's real pages, which form its file system (`KSS:\products\ks-link`, from the same `NAV`/`FOOTER_COLUMNS` as the header and footer). Commands follow cmd: `help`, `dir`/`ls`, `cd` (`cd..`, `cd \`), `tree`, `start`/`open` (or just type a page name; unique names resolve anywhere, like a PATH search), `cls`, `ver`, `date`, `time`, `echo`, `whoami`, `exit`, plus `theme`, `motion`, `login`, `register`, `account`. It **recommends**: with an empty prompt it lists what you ran recently and pages related to the one you are on; while typing it ranks pages, commands and arguments (prefix > word > substring > loose letters, boosted by relatedness and history) and suggests the closest command for typos. Down/Up pick a suggestion, Tab fills it, Enter runs it (Up with nothing highlighted walks the history), Ctrl+L clears. It closes with its × button (or `exit`, or a click on the backdrop); there is no Esc or Ctrl+K close. **Keyboard shortcuts** (listed by the `keys` command; Ctrl + letter so plain keys stay free for typing; none of them act while the terminal is open, while a text field has focus, or while the boot overlay, terms overlay or auth modal is up): Ctrl/Cmd+K and `/` open the terminal, Ctrl+B replays the boot sequence (animation Full only), Ctrl+Y cycles the theme (dark, light, accent), Ctrl+H goes home, Ctrl+J goes to Downloads. Ctrl+Alt+letter is deliberately unused: on German layouts it is AltGr. **Boot**: the first-visit sequence is ~0.8 s; started on demand (`boot`, Ctrl+B) it runs a ~5 s variant with extra true-value lines (REV, BUILT, VIEWPORT, LANG, TZ, STORAGE, SESSION) and a progress bar that follows the sequence timeline. It only offers what the UI already offers: no admin or API actions, no network, no storage. The header and footer are mounted before the session check (sign-in controls stay hidden until known), which is also what makes page transitions look right.

### Cadence

The home hero (`hero-wire.js`) is a **2D canvas** with one wireframe that changes form on a 23 s loop (the mark holds for 6 s): a rotating tesseract, the 4th axis folds away (cube), the cube resolves into the extruded KS mark, the mark splits into four segments (KS_C, KS_Link, KS_K, KS_Unify, each tracked and labelled), the segments fuse back, and the 4th axis unfolds again. Every state is the same 768 line segments matched one to one along a continuous path, so each transition is a plain interpolation of endpoints (no mesh morphing). The HUD is a bracket box with dashed crosshair lines and a short label whose last row is a real parameter of the stage (XW angle, W, M, E, RY). It runs at the display rate (a few hundred lines per frame), pauses when off screen or in a hidden tab, `Motion: Off` / OS reduce-motion draws one still frame of the mark, and `reduced` halves the speed. Ink is `--color-text`, so every theme works. **Easter egg:** once the session is 10 minutes old (the `kanasaka-session-start` clock `hud.js` keeps in `sessionStorage`), the next time the tesseract is due it morphs into the words "A NEW ERA OF EVOLUTION" as solid 3D letters (the shared 3D font `wire-font.js`; two lines, three on phones), holds for 10 s with a `T-` countdown in the HUD, morphs back, and the loop resumes where it stopped. Once per session (`kanasaka-egg-shown`), never with motion off; `/?egg` shows it immediately. The text scramble in `motion.js` keeps its own 15 Hz tick.

### Account Settings

`account/settings/` is the one page laid out as void: on screens from 1024 px a tall black column on the left (sticky, a hairline on its right edge) holds the title, the **account ID set in type** (`account-id.js`: Saira Light between two hairlines with a short corner mark, shrunk until even a 32-character ID fits; no canvas, no effects) and the section list numbered like HUD labels (`//01 ... //04`); the content sits on the right with no cards, boxes or glow, separated by hairlines and large gaps. Below 1024 px the ID block becomes a 260 px band above the list and the content follows. The layout lives in `assets/css/settings.css` (loaded after `style.css` / `redesign.css` and replacing their card styling for this page only); the ambient rail and the `//` page mark are not mounted here. `auth-settings.js` hands the block the ID after the profile loads and again after a change.

### Home copy and product tiles

The first screen is the wireframe and one line: the hero ends at the fold (`100svh` minus the 72 px header) and its only copy is the headline ("Bring your own model.") over the lower part of the canvas (wireframe centre at 40 % of the hero's height, `hero-wire.js`). The status eyebrow, the one plain sentence and the two buttons are the `.hero-detail` block directly after the hero, so they arrive with the first scroll. A **scroll hint** sits bottom centre of the first screen: a mono `//SCROLL` over a hairline with a short bright segment running down it (`.scroll-hint`, animations in `motion.css`, gated by `data-motion`). It fades in 2.4 s after load (after the wireframe's lock-on), runs only in Full and Reduced, is static with motion off, links to `#hero-detail`, and `hero-wire.js` removes it for good (`.is-gone`) at the first scroll past 24 px. Status is stated the same way everywhere: **Beta** for KS_C and **Alpha** for KS_Link as `.badge--beta` / `.badge--alpha` (hero eyebrow, tiles, product pages, hero HUD labels); the copy never calls a beta "the latest release". The product tiles are left-aligned like everything else and show a terminal-style read-out (`.showcase-panel`, mono, `> KEY  value` rows) instead of a picture, and every line is a fact taken from that product's page; replace it with a real capture of the app once there is one (dark, in the scanline style). Products that are not ready are not tiles: one `//NEXT` line names them.

## Voice

Plain, specific, third person. Sentence-case headings, no hype. Claims must match what the product does today (source of truth: `legal/products`, privacy, terms). Alpha status is stated once, in a callout.

## Flourishes policy

- Morphing wireframe hero: home only. HUD footer line: every page. Vertical page code and the KANASAKA edge rail: content pages (open question: move them behind a console toggle for a calmer look).
- No new decorative effects without removing one.


## Theme follows the device

With no stored choice the site follows `prefers-color-scheme` (light or dark) and switches live when the device does; `motion-boot.js` decides before first paint and `main.js` keeps listening. Picking Dark, Light or Accent in Account Settings stores the choice; "Device" removes it again. The hero film is drawn light on black, so on the light theme it is shown inverted (`filter: invert(1) hue-rotate(180deg)` on `.hero-film`) instead of shipping a second film. No theme has shadows or glows (`--glass-shadow`, `--glass-inset` and `--color-glow` are `none`/transparent): surfaces are told apart by hairlines. Menu sub pages are a plain list beside the hovered section, under a hairline, no arrows or underlines.

## Product heroes

Each product page (KS_C, KS_C Craft, KS_C Security, KS_C Remote, KS_Link, KS_AV) has its own looping scene in a hairline band under the page header (`.product-hero`). They are plain inline SVG with SMIL timing, drawn in the text colour so they work in every theme, 0/45/90° geometry only: KS_C lines of code written one by one with a cursor; Craft rough lines straightened; Security a boundary whose gate opens only after an ask; Remote a pulse between a desktop and a phone; KS_Link a packet that is drawn dashed between two brackets (encrypted) and solid outside; KS_AV a scan across a field that stops at one square and asks. `product-hero.js` holds the scene on a still frame when motion is off.

## Code (the KS_D repo platform, `/code/`)

The repo platform is a separate front-end module inside the site (plan: `docs/plans/2026-12-23-ksd-repos-web.md`). It shares the site's header, footer, tokens, fonts, themes, motion setting, sign-in and session; the site never imports from it (a test checks), and links to it only from the nav ("Code"), the header bar, the menu's quick links, Account Settings ("Code", to Code settings) and the agent consent page ("All my repos"). The site console lists repos when the Code app has offered them. The first Repos page (`/repos/`) now redirects to `/code/repos` (`_redirects`); the KS_D app opens repos at `/code/<account>/<repo>`.

- **Where it lives:** source in `code-app/src` (Preact, never published: blocked like `tests/`), built by `node scripts/build-code.mjs` into `assets/code/app.js` (committed, `?v=`-stamped by `npm run prerender`); styles in `assets/css/code.css`, built only from site tokens; the page is `code/index.html` (pre-rendered with the real header); `functions/code/[[path]].js` serves it for every `/code/*` address to signed-in visitors and sends everyone else to `/login/?next=<address>`. Nothing under `/code/` is indexed.
- **Frame:** the site header, then the **Code bar** (`//CODE`, where you are, and Search, Create, Issues, Pull requests, Repos, Inbox as icons), then either a global page (title row + content at the container width) or a **repo workspace**: the Account Settings void column as the repo's sidebar (`//01 Overview … //10 Settings`), the content, and an optional 280 px side column. The Code bar and sidebar stick just under the site header (`--code-top`, kept by the app as the header slides).
- **Responsive:** phone ≤ 560 (compact Code bar with a More sheet, bottom bar with Overview, Code, Issues, PRs, More; the sidebar slides out; dialogs full-screen; controls ≥ 44 px), tablet 561–1023 (the sidebar is a rail of section icons that opens over the content; the side column moves under the content), desktop ≥ 1024 (full sidebar and side column), wide ≥ 1440 (more padding; reading content stays at the container width). `tests/code-layout.test.mjs` checks every page at 320, 375, 430, 768, 1024, 1440 and 1920 px in light and dark.
- **Components** (`code-app/src/components/ui.jsx`): icon (the KS set, synced from KS_D by `scripts/sync-ks-icons.mjs`, plus issue, pull, inbox, repo, menu, overview), status marks by shape (open, closed, merged, draft, running, passed, failed), repo mark (the one chamfer), buttons (`.button`), icon buttons, list row (inverts on hover like `.index-row`), filter bar, toggle, facts, black block for machine output, dialog, sheet, menu, toasts, and the states (loading skeleton, empty, error, offline, not found). `/code/design` shows every one of them in the current theme.
- **Pages (Phase 2):** Code home (invitations, figures, find a repo, recent, activity), Repos (all owners), owner pages (`/code/<owner>`: a person's repos, or an organization's repos and members), New repo (owner, name with live checks, description, README, `.ksignore`, license with summary and full text, SHA-1/SHA-256, default branch, a summary of the first commit), New organization, organization settings (`/code/organizations/<org>/<section>`, the void layout: General, Members, Repos & access, Limits, Agents, Audit, Danger zone), a repo's Overview (Markdown README) and Settings (General, Danger zone: rename, transfer, delete), Code settings (`/code/settings/<section>`: Account, Git tokens, Organizations, Invitations). READMEs and comments render through `code-app/src/markdown.jsx`, which builds elements (never HTML strings).
- **Rules:** no cards (hairline sections); one primary action per view; no explainer text; ids, shas, branches, counts and times in Share Tech Mono; machine output black in every theme; no inline styles (the CSP allows none).
