/** Code settings, in the void layout: //01 Account · //02 Git tokens · //03 Organizations · //04 Invitations. */
import { useState } from "preact/hooks";
import { api, enc } from "../lib.js";
import { Black, Button, Empty, ErrorState, List, Loading, RepoMark, Row, Select, toast } from "../components/ui.jsx";
import { Field, SectionFrame, useData } from "./common.jsx";

const SECTIONS = [
  ["account", "Account", "account"],
  ["tokens", "Git tokens", "key"],
  ["organizations", "Organizations", "repo"],
  ["invitations", "Invitations", "inbox"],
];

export function CodeSettings({ me, section, refreshMe }) {
  const s = SECTIONS.some((x) => x[0] === section) ? section : "account";
  return (
    <SectionFrame title="Code settings" subtitle={me.accountId || me.email} sections={SECTIONS} current={s} base="/code/settings">
      {s === "account" ? <Account me={me} /> : null}
      {s === "tokens" ? <Tokens /> : null}
      {s === "organizations" ? <Organizations me={me} /> : null}
      {s === "invitations" ? <Invitations refreshMe={refreshMe} /> : null}
    </SectionFrame>
  );
}

function Account({ me }) {
  return (
    <>
      <Field label="Account id" id="cs-id" hint="Your repos' address. Change it in Account Settings (every 6 months at most); the old id keeps leading here.">
        <p id="cs-id" class="code-mono">{me.accountId ? `kanasaka.com/code/${me.accountId}` : "Not chosen yet"}</p>
      </Field>
      <Button variant="secondary" href="/account/settings/">
        Account Settings
      </Button>
    </>
  );
}

function Tokens() {
  const list = useData(() => api("/api/account/git-tokens"), "tokens");
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState("write");
  const [made, setMade] = useState(null);
  const make = (e) => {
    e.preventDefault();
    api("/api/account/git-tokens", { method: "POST", body: { label, access } }).then(
      (t) => (setMade(t.token), setLabel(""), list.reload()),
      (err) => toast(err.message, "error"),
    );
  };
  const revoke = (id) => api("/api/account/git-tokens", { method: "DELETE", body: { id } }).then(() => (toast("Revoked."), list.reload()), (err) => toast(err.message, "error"));
  return (
    <>
      <form class="code-filter" onSubmit={make} aria-label="Make a git token">
        <input class="code-input" value={label} onInput={(e) => setLabel(e.currentTarget.value)} placeholder="Laptop" maxLength={60} aria-label="Name of the token" />
        <Select class="code-select" value={access} onChange={(e) => setAccess(e.currentTarget.value)} aria-label="What the token may do">
          <option value="write">Read and push</option>
          <option value="read">Read only</option>
        </Select>
        <Button type="submit">Make token</Button>
      </form>
      {made ? (
        <div class="code-section code-section--first">
          <Black label="The new token">{made}</Black>
          <p class="code-fixed">Shown once. Use it as the password when git asks.</p>
          <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(made).then(() => toast("Copied."))}>
            Copy
          </Button>
        </div>
      ) : null}
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Your tokens" />
      ) : !list.data ? (
        <Loading rows={2} />
      ) : list.data.tokens.length === 0 ? (
        <Empty title="No git tokens" />
      ) : (
        <List label="Git tokens">
          {list.data.tokens.map((t) => (
            <Row
              key={t.id}
              mark={<RepoMark name={t.label} />}
              title={t.label}
              meta={[t.access === "write" ? "read and push" : "read only", t.last_used_at ? `used ${t.last_used_at.slice(0, 10)}` : "never used"]}
              end={
                <Button variant="secondary" onClick={() => revoke(t.id)}>
                  Revoke
                </Button>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

function Organizations({ me }) {
  const orgs = me.owners.filter((o) => o.kind === "org");
  return (
    <>
      <p>
        <Button href="/code/organizations/new">New organization</Button>
      </p>
      {orgs.length === 0 ? (
        <Empty title="No organizations" />
      ) : (
        <List label="Your organizations">
          {orgs.map((o) => (
            <Row key={o.name} href={o.role === "admin" ? `/code/organizations/${enc(o.name)}` : `/code/${enc(o.name)}`} mark={<RepoMark name={o.name} />} title={o.name} meta={[o.role]} />
          ))}
        </List>
      )}
    </>
  );
}

function Invitations({ refreshMe }) {
  const list = useData(() => api("/api/code/invites"), "invites");
  const answer = (org, a) => api(`/api/code/invites/${enc(org)}/${a}`, { method: "POST", body: {} }).then(() => (toast(a === "accept" ? `You joined ${org}.` : "Declined."), list.reload(), refreshMe()), (err) => toast(err.message, "error"));
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Invitations" />;
  if (!list.data) return <Loading rows={2} />;
  if (!list.data.invites.length) return <Empty title="No invitations" />;
  return (
    <List label="Invitations">
      {list.data.invites.map((i) => (
        <Row
          key={i.org}
          mark={<RepoMark name={i.org} />}
          title={i.org}
          meta={[`as ${i.role}`, i.invitedBy ? `from ${i.invitedBy}` : null]}
          end={
            <span class="code-actions">
              <Button variant="secondary" onClick={() => answer(i.org, "decline")}>
                Decline
              </Button>
              <Button onClick={() => answer(i.org, "accept")}>Join</Button>
            </span>
          }
        />
      ))}
    </List>
  );
}
