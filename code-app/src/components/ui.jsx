/**
 * The Code app's shared components: every page is built from these, so nothing is invented per page. Styles in assets/css/code.css,
 * buttons and badges from the site (.button, .badge). No inline styles (the site's CSP allows none).
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { iconPath } from "../icons.js";

export function Icon({ name, size = 20, label }) {
  return (
    <svg class="code-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : "true"} focusable="false">
      {label ? <title>{label}</title> : null}
      <path d={iconPath(name)} />
    </svg>
  );
}

/** Status by shape (colour only adds): open, closed, merged, draft, running, passed, failed. */
const MARKS = {
  open: <rect x="5" y="5" width="14" height="14" />,
  closed: <rect x="5" y="5" width="14" height="14" fill="currentColor" />,
  merged: (
    <>
      <rect x="3" y="7" width="8" height="8" />
      <rect x="13" y="7" width="8" height="8" fill="currentColor" />
      <path d="M11 11 L13 11" />
    </>
  ),
  draft: <rect x="5" y="5" width="14" height="14" stroke-dasharray="3 3" />,
  running: <path d="M6 12 L12 6 L18 12 L12 18 Z" />,
  passed: <path d="M5 12 L10 17 L19 8" />,
  failed: <path d="M6 6 L18 18 M18 6 L6 18" />,
};
const MARK_WORDS = { open: "Open", closed: "Closed", merged: "Merged", draft: "Draft", running: "Running", passed: "Passed", failed: "Failed" };

export function StatusMark({ status, size = 16 }) {
  return (
    <svg class={`code-status code-status--${status}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" role="img" aria-label={MARK_WORDS[status] || status}>
      <title>{MARK_WORDS[status] || status}</title>
      {MARKS[status] || MARKS.open}
    </svg>
  );
}

/** The repo mark: initials in the chamfered square (the one place the chamfer is used). */
export function RepoMark({ name }) {
  const initials = String(name || "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 2) || "?";
  return (
    <span class="code-mark" aria-hidden="true">
      {initials}
    </span>
  );
}

export function Button({ variant = "primary", href, children, ...rest }) {
  const cls = variant === "secondary" ? "button secondary" : "button";
  return href ? (
    <a class={cls} href={href} {...rest}>
      {children}
    </a>
  ) : (
    <button type="button" class={cls} {...rest}>
      {children}
    </button>
  );
}

export function IconButton({ icon, label, href, count, dot, current, ...rest }) {
  const inner = (
    <>
      <Icon name={icon} />
      {count ? <span>{count}</span> : null}
      {dot ? <span class="code-dot" aria-hidden="true" /> : null}
    </>
  );
  return href ? (
    <a class="code-iconbtn" href={href} aria-label={label} title={label} aria-current={current ? "page" : undefined} {...rest}>
      {inner}
    </a>
  ) : (
    <button type="button" class="code-iconbtn" aria-label={label} title={label} {...rest}>
      {inner}
    </button>
  );
}

/** One row of any list: a mark, a title, mono meta, and what sits at the end. A link row inverts on hover like the site's index rows. */
export function Row({ href, mark, title, meta = [], end }) {
  const body = (
    <>
      <span>{mark}</span>
      <span class="code-row-main">
        <span class="code-row-title">{title}</span>
        {meta.length ? (
          <span class="code-row-meta">
            {meta.filter(Boolean).map((m, i) => (
              <span key={i}>{m}</span>
            ))}
          </span>
        ) : null}
      </span>
      <span class="code-row-end">{end}</span>
    </>
  );
  // Links off the site (an advisory on osv.dev) open in a new tab and send nothing back.
  const external = href && /^https?:\/\//.test(href);
  return (
    <li>
      {href ? (
        <a class="code-row" href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
          {body}
        </a>
      ) : (
        <div class="code-row">{body}</div>
      )}
    </li>
  );
}

export function List({ children, label }) {
  return (
    <ul class="code-list" aria-label={label}>
      {children}
    </ul>
  );
}

/** The filter bar: a query field and, optionally, a state toggle and a sort. */
export function FilterBar({ query, onQuery, placeholder = "Filter", toggle, sort }) {
  return (
    <div class="code-filter" role="search">
      <input class="code-input" type="search" value={query} onInput={(e) => onQuery(e.currentTarget.value)} placeholder={placeholder} aria-label={placeholder} />
      {toggle ? <Toggle {...toggle} /> : null}
      {sort ? (
        <select class="code-select" value={sort.value} onChange={(e) => sort.onChange(e.currentTarget.value)} aria-label="Sort">
          {sort.options.map(([v, l]) => (
            <option value={v} key={v}>
              {l}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

export function Toggle({ options, value, onChange, label }) {
  return (
    <div class="code-toggle" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button type="button" key={v} aria-pressed={v === value ? "true" : "false"} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

// ── States: the same five everywhere, as in the KS_D app ──

export function Loading({ rows = 4, label = "Loading" }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div class="code-skeleton" key={i} />
      ))}
    </div>
  );
}

export function Empty({ title, children, action }) {
  return (
    <div class="code-state" role="status">
      <p class="code-state-title">{title}</p>
      {children ? <p class="code-state-text">{children}</p> : null}
      {action ? (
        <Button variant="secondary" href={action.href} onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

export function ErrorState({ error, onRetry, what }) {
  const offline = error && error.status === 0;
  return (
    <div class="code-state code-state--error" role="alert">
      <p class="code-state-title">{offline ? "No connection" : `${what || "This"} could not be loaded`}</p>
      <p class="code-state-text">{error ? error.message : ""}</p>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function NotFound() {
  return (
    <div class="code-state" role="status">
      <p class="code-state-title">Not found</p>
      <Button variant="secondary" href="/code/">
        Code home
      </Button>
    </div>
  );
}

// ── Overlays ──

function useEscape(onClose) {
  useEffect(() => {
    const on = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
}

/** A dialog: centred on wide screens, full-screen on phones; Esc and the scrim close it; focus goes in and comes back. */
export function Dialog({ title, children, actions, onClose }) {
  const box = useRef(null);
  useEscape(onClose);
  useEffect(() => {
    const before = document.activeElement;
    box.current?.querySelector("input, button, select, textarea, a[href]")?.focus();
    return () => before && before.focus && before.focus();
  }, []);
  return (
    <>
      <div class="code-scrim" onClick={onClose} />
      <div class="code-dialog" role="dialog" aria-modal="true" aria-label={title} ref={box}>
        <h2>{title}</h2>
        {children}
        {actions ? <div class="code-dialog-actions">{actions}</div> : null}
      </div>
    </>
  );
}

/** A sheet from the bottom (phones): menus, filters, the more lists. */
export function Sheet({ title, children, onClose }) {
  useEscape(onClose);
  return (
    <>
      <div class="code-scrim" onClick={onClose} />
      <div class="code-sheet code-menu" role="dialog" aria-modal="true" aria-label={title}>
        <div class="code-sheet-title">{title}</div>
        {children}
      </div>
    </>
  );
}

/** A small menu under its button (desktop). */
export function Menu({ items, onClose }) {
  useEscape(onClose);
  return (
    <>
      <div class="code-scrim code-scrim--clear" onClick={onClose} />
      <div class="code-menu" role="menu">
        {items.map((it) => (
          <a href={it.href} role="menuitem" key={it.href} onClick={onClose}>
            {it.icon ? <Icon name={it.icon} size={18} /> : null}
            {it.label}
          </a>
        ))}
      </div>
    </>
  );
}

// ── Toasts ──

let pushToast = () => undefined;
export const toast = (text, kind = "ok") => pushToast(text, kind);

export function Toasts() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    pushToast = (text, kind) => {
      const id = Math.random();
      setItems((xs) => [...xs, { id, text, kind }]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 5000);
    };
  }, []);
  return (
    <div class="code-toasts" aria-live="polite">
      {items.map((t) => (
        <div class={`code-toast${t.kind === "error" ? " code-toast--error" : ""}`} key={t.id} role={t.kind === "error" ? "alert" : "status"}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Facts: big numbers by default; `compact` for words (a status, a branch) that would wrap at that size. */
export function Facts({ items, compact = false }) {
  return (
    <dl class={`code-facts${compact ? " code-facts--compact" : ""}`}>
      {items.map(([label, value]) => (
        <div class="code-fact" key={label}>
          <dd class="code-fact-value">{value}</dd>
          <dt class="code-fact-label">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

export function Black({ children, label }) {
  return (
    <pre class="code-black" tabIndex={0} aria-label={label}>
      {children}
    </pre>
  );
}
