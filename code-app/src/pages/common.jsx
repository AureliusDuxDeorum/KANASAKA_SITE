/** What several pages share: loading data, the "choose an account id first" state, the workspace frame for organizations. */
import { useCallback, useEffect, useState } from "preact/hooks";
import { Button, Empty, Icon } from "../components/ui.jsx";

/** Loads when `key` changes; gives { data, error, reload }. */
export function useData(load, key) {
  const [state, setState] = useState({ data: null, error: null });
  const run = useCallback(() => {
    setState({ data: null, error: null });
    load().then(
      (data) => setState({ data, error: null }),
      (error) => setState({ data: null, error }),
    );
  }, [key]);
  useEffect(run, [run]);
  return { ...state, reload: run };
}

export function NeedsAccountId() {
  return (
    <Empty title="Choose your account id" action={{ label: "Account Settings", href: "/account/settings/" }}>
      It is the address of your repos: kanasaka.com/code/your-id.
    </Empty>
  );
}

/**
 * A workspace with the void sidebar, for an organization's settings (and anything else with numbered sections). The repo workspace is the
 * same shape (RepoFrame), with the repo's own sections.
 */
export function SectionFrame({ title, subtitle, sections, current, base, side, children }) {
  const [open, setOpen] = useState(false);
  const heading = sections.find((s) => s[0] === current)?.[1] || "";
  return (
    <div class={`code-repo${open ? " is-open" : ""}`}>
      <aside class="code-sidebar" aria-label={`${title} sections`}>
        <p class="code-sidebar-name">{title}</p>
        <p class="code-sidebar-owner">{subtitle}</p>
        <ul class="code-nav">
          {sections.map(([id, label, icon]) => (
            <li key={id}>
              <a href={`${base}/${id}`} aria-current={id === current ? "page" : undefined} title={label} aria-label={label} onClick={() => setOpen(false)}>
                <span class="code-nav-icon">
                  <Icon name={icon} size={20} />
                </span>
                <span class="code-nav-label">{label}</span>
              </a>
            </li>
          ))}
        </ul>
      </aside>
      {open ? <div class="code-scrim" onClick={() => setOpen(false)} /> : null}
      <section class={`code-workspace${side ? " code-workspace--side" : ""}`} aria-label={heading}>
        <div>
          <header class="code-head">
            <h1>{heading}</h1>
            <button type="button" class="code-iconbtn code-rail-open code-rail-open--always" aria-label="Sections" title="Sections" onClick={() => setOpen(true)}>
              <Icon name="list" />
            </button>
          </header>
          {children}
        </div>
        {side ? <aside class="code-side">{side}</aside> : null}
      </section>
    </div>
  );
}

/** A labelled form field with its message under it. */
export function Field({ label, hint, error, children, id }) {
  return (
    <div class="code-field">
      <label class="code-field-label" for={id}>
        {label}
      </label>
      {children}
      {error ? (
        <p class="code-field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p class="code-field-hint">{hint}</p>
      ) : null}
    </div>
  );
}

export function SaveRow({ busy, label = "Save", onCancel }) {
  return (
    <div class="code-form-actions">
      <Button type="submit" disabled={busy}>
        {busy ? "Saving" : label}
      </Button>
      {onCancel ? (
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      ) : null}
    </div>
  );
}
