/** What several pages share: loading data, the "choose an account id first" state, the workspace frame for organizations. */
import { useCallback, useEffect, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { api, repoApi } from "../lib.js";
import { Button, Dialog, Empty, Icon, toast } from "../components/ui.jsx";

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

/**
 * The X at the end of a repo's row: asks for the repo's name, then moves it to Deleted (kept 14 days, restorable from the owner's page).
 * Clicking it never opens the repo the row links to; the dialog is drawn outside the row.
 */
export function DeleteRepoX({ owner, repo, onDone }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const stop = (e) => (e.preventDefault(), e.stopPropagation());
  const remove = () => {
    setBusy(true);
    api(repoApi(owner, repo), { method: "DELETE" }).then(
      () => (toast(`${repo} is in Deleted for 14 days.`), setOpen(false), onDone && onDone()),
      (err) => (toast(err.message, "error"), setBusy(false)),
    );
  };
  return (
    <>
      <button type="button" class="code-iconbtn code-row-x" aria-label={`Delete ${owner}/${repo}`} title={`Delete ${repo}`} onClick={(e) => (stop(e), setTyped(""), setBusy(false), setOpen(true))}>
        <Icon name="close" size={18} />
      </button>
      {open
        ? createPortal(
            <Dialog
              title={`Delete ${owner}/${repo}?`}
              onClose={() => setOpen(false)}
              actions={
                <>
                  <Button variant="secondary" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button disabled={typed !== repo || busy} onClick={remove}>
                    {busy ? "Deleting" : "Delete"}
                  </Button>
                </>
              }
            >
              <p class="code-state-text">Kept in Deleted for 14 days, then erased.</p>
              <Field label={`Type ${repo} to confirm`} id={`del-${owner}-${repo}`}>
                <input id={`del-${owner}-${repo}`} class="code-input" value={typed} onInput={(e) => setTyped(e.currentTarget.value)} autoComplete="off" />
              </Field>
            </Dialog>,
            document.body,
          )
        : null}
    </>
  );
}
