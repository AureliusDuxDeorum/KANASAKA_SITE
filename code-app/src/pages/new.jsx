/**
 * New repo (plan Phase 2): owner, name, description, README, .ksignore, license, hash algorithm; private always; default branch. The name is
 * checked as it is typed (format, then whether the owner already has one); the summary shows the files the first commit will hold.
 */
import { useEffect, useMemo, useState } from "preact/hooks";
import { api, enc, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { GlobalPage } from "../components/frame.jsx";
import { Black, Button, Dialog, Loading, Select, Toggle, toast } from "../components/ui.jsx";
import { Field, NeedsAccountId, useData } from "./common.jsx";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export function NewRepo({ me }) {
  const creators = me.owners.filter((o) => o.mayCreate);
  const wanted = new URLSearchParams(location.search).get("owner");
  const [owner, setOwner] = useState((creators.find((o) => o.name === wanted) || creators[0] || {}).name || "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [readme, setReadme] = useState(true);
  const [ignore, setIgnore] = useState("");
  const [license, setLicense] = useState("");
  const [holder, setHolder] = useState("");
  const [format, setFormat] = useState("sha1");
  const [branch, setBranch] = useState("main");
  const [check, setCheck] = useState({ state: "idle" });
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [fullText, setFullText] = useState(null);
  const templates = useData(() => api("/api/code/templates"), "templates");

  // The name: format at once, then availability in that owner, a moment after typing stops.
  useEffect(() => {
    if (!name) return setCheck({ state: "idle" });
    if (!NAME.test(name)) return setCheck({ state: "bad", message: "Letters, digits, dot, dash and underscore, starting with a letter or digit." });
    setCheck({ state: "checking" });
    const t = setTimeout(() => {
      api(`/api/code/available/${enc(owner)}/${enc(name)}`).then(
        (r) => setCheck(r.free ? { state: "free" } : { state: "taken", message: r.error }),
        () => setCheck({ state: "idle" }),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [name, owner]);

  const files = useMemo(() => [readme ? "README.md" : null, ignore ? ".ksignore" : null, license ? "LICENSE" : null].filter(Boolean), [readme, ignore, license]);
  const problems = {
    owner: owner ? null : "Choose an owner.",
    name: !name ? "Give it a name." : check.state === "bad" || check.state === "taken" ? check.message : null,
    description: description.length > 350 ? "At most 350 characters." : null,
    branch: BRANCH.test(branch) && !branch.includes("..") && !branch.endsWith("/") ? null : "Not a branch name.",
  };
  const ready = !Object.values(problems).some(Boolean) && check.state === "free";

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (!ready) return;
    setBusy(true);
    try {
      const made = await api("/api/code/repos", { method: "POST", body: { owner, name, description, readme, ignore: ignore || null, license: license || null, holder: holder || undefined, format, defaultBranch: branch } });
      toast(`Created ${made.owner}/${made.name}.`);
      navigate(repoPath(made.owner, made.name));
    } catch (err) {
      toast(err.message, "error");
      setBusy(false);
    }
  };

  if (!me.accountId) return <GlobalPage title="New repo"><NeedsAccountId /></GlobalPage>;
  const lic = license && templates.data ? templates.data.licenses[license] : null;
  const show = (k) => (tried || (k === "name" && check.state !== "idle" && check.state !== "checking") ? problems[k] : null);
  return (
    <GlobalPage title="New repo">
      <form class="code-form" onSubmit={submit} novalidate>
        <section class="code-form-section" aria-label="Identity">
          <h2 class="code-section-title">Identity</h2>
          <div class="code-form-row">
            <Field label="Owner" id="nr-owner" error={show("owner")}>
              <Select id="nr-owner" class="code-select" value={owner} onChange={(e) => setOwner(e.currentTarget.value)}>
                {creators.map((o) => (
                  <option value={o.name} key={o.name}>
                    {o.name}
                    {o.kind === "org" ? " (organization)" : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <span class="code-form-slash" aria-hidden="true">
              /
            </span>
            <Field label="Name" id="nr-name" error={show("name")} hint={check.state === "free" ? "Available." : check.state === "checking" ? "Checking." : null}>
              <input id="nr-name" class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value.trim())} maxLength={100} autoComplete="off" spellcheck={false} aria-invalid={show("name") ? "true" : undefined} />
            </Field>
          </div>
          {name && NAME.test(name) ? <p class="code-mono">kanasaka.com/code/{owner}/{name}</p> : null}
          <Field label="Description" id="nr-desc" error={show("description")} hint={`${description.length} / 350`}>
            <input id="nr-desc" class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={400} />
          </Field>
          <p class="code-fixed">
            <span class="badge">Private</span> Only {owner && me.owners.find((o) => o.name === owner)?.kind === "org" ? `${owner}'s members with access` : "you"} and agents you allow.
          </p>
        </section>

        <section class="code-form-section" aria-label="Start with">
          <h2 class="code-section-title">Start with</h2>
          <label class="code-check">
            <input type="checkbox" checked={readme} onChange={(e) => setReadme(e.currentTarget.checked)} /> README
          </label>
          <Field label=".ksignore" id="nr-ignore">
            <Select id="nr-ignore" class="code-select" value={ignore} onChange={(e) => setIgnore(e.currentTarget.value)}>
              <option value="">None</option>
              {templates.data
                ? Object.entries(templates.data.ignore).map(([k, l]) => (
                    <option value={k} key={k}>
                      {l}
                    </option>
                  ))
                : null}
            </Select>
          </Field>
          <Field label="License" id="nr-license" hint={lic ? lic.summary : null}>
            <Select id="nr-license" class="code-select" value={license} onChange={(e) => setLicense(e.currentTarget.value)}>
              <option value="">None</option>
              {templates.data
                ? Object.entries(templates.data.licenses).map(([k, l]) => (
                    <option value={k} key={k}>
                      {l.label}
                    </option>
                  ))
                : null}
            </Select>
          </Field>
          {license ? (
            <div class="code-form-row">
              <Field label="Copyright holder" id="nr-holder" hint={`© ${new Date().getUTCFullYear()}`}>
                <input id="nr-holder" class="code-input" value={holder} placeholder={owner} onInput={(e) => setHolder(e.currentTarget.value)} maxLength={200} />
              </Field>
              <Button variant="secondary" onClick={() => api(`/api/code/licenses/${enc(license)}`).then((r) => setFullText(r.text), (err) => toast(err.message, "error"))}>
                Full text
              </Button>
            </div>
          ) : null}
        </section>

        <section class="code-form-section" aria-label="Format">
          <h2 class="code-section-title">Format</h2>
          <Field label="Hash algorithm" id="nr-hash" hint={format === "sha1" ? "Works with every git tool." : "Needs git 2.29 or newer; some tools and mirrors do not support it."}>
            <Toggle label="Hash algorithm" value={format} onChange={setFormat} options={[["sha1", "SHA-1"], ["sha256", "SHA-256"]]} />
          </Field>
          <p class="code-fixed">Cannot be changed later.</p>
          <Field label="Default branch" id="nr-branch" error={show("branch")}>
            <input id="nr-branch" class="code-input" value={branch} onInput={(e) => setBranch(e.currentTarget.value.trim())} maxLength={200} spellcheck={false} />
          </Field>
        </section>

        <section class="code-form-section" aria-label="Summary">
          <h2 class="code-section-title">Summary</h2>
          <Black label="What will be created">
            {`${owner || "…"}/${name || "…"}   ${format === "sha1" ? "SHA-1" : "SHA-256"}   private\n`}
            {files.length ? `\nFirst commit on ${branch}:\n${files.map((f) => `  ${f}`).join("\n")}` : "\nEmpty: push to it with git."}
          </Black>
        </section>

        <div class="code-form-actions code-form-actions--sticky">
          <Button type="submit" disabled={busy}>
            {busy ? "Creating" : "Create repo"}
          </Button>
          <Button variant="secondary" onClick={() => history.back()}>
            Cancel
          </Button>
        </div>
      </form>
      {templates.data === null && !templates.error ? <Loading rows={1} label="Loading templates" /> : null}
      {fullText !== null ? (
        <Dialog title={lic ? lic.label : "License"} onClose={() => setFullText(null)} actions={<Button variant="secondary" onClick={() => setFullText(null)}>Close</Button>}>
          <Black label="License text">{fullText}</Black>
        </Dialog>
      ) : null}
    </GlobalPage>
  );
}
