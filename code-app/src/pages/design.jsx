/** The design reference: every Code component in every state, in the current theme. */
import { useState } from "preact/hooks";
import { GlobalPage, SECTIONS } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, FilterBar, Icon, IconButton, List, Loading, RepoMark, Row, StatusMark, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";

export function Design() {
  const [dialog, setDialog] = useState(false);
  const [view, setView] = useState("open");
  const [q, setQ] = useState("");
  const spec = (label, node) => (
    <div class="code-specimen">
      <span class="code-specimen-label">{label}</span>
      {node}
    </div>
  );
  return (
    <GlobalPage title="Design">
      <section class="code-section" aria-label="Type">
        <h2 class="code-section-title">Type</h2>
        {spec("Display / Tektur", <span class="code-head"><h1>Repo title</h1></span>)}
        {spec("Body / Chakra Petch", <span>The quick brown fox.</span>)}
        {spec("Mono / Share Tech Mono", <span class="code-mono">a3f9c21 · main · 12 min ago</span>)}
      </section>
      <section class="code-section" aria-label="Buttons and icons">
        <h2 class="code-section-title">Buttons and icons</h2>
        {spec("Primary, secondary", <><Button>New repo</Button><Button variant="secondary">Cancel</Button></>)}
        {spec("Icon buttons", <><IconButton icon="search" label="Search" /><IconButton icon="add" label="Create" /><IconButton icon="issue" label="Issues" count={3} /><IconButton icon="pull" label="Pull requests" count={1} /><IconButton icon="repo" label="Repos" /><IconButton icon="inbox" label="Inbox" dot /></>)}
        {spec("Status marks", <>{["open", "closed", "merged", "draft", "running", "passed", "failed"].map((s) => <StatusMark status={s} key={s} size={20} />)}</>)}
        {spec("Repo mark", <RepoMark name="site" />)}
        {spec("Badges", <><span class="badge badge--ok">Passed</span><span class="badge">SHA-256</span></>)}
      </section>
      <section class="code-section" aria-label="Lists and filters">
        <h2 class="code-section-title">Lists and filters</h2>
        <FilterBar query={q} onQuery={setQ} placeholder="Filter" toggle={{ label: "State", options: [["open", "Open"], ["closed", "Closed"]], value: view, onChange: setView }} sort={{ value: "new", onChange: () => undefined, options: [["new", "Newest"], ["old", "Oldest"]] }} />
        <List label="Example rows">
          <Row href="#" mark={<StatusMark status="open" />} title="The login form forgets the address" meta={["#12", "bug", "opened by Lena"]} end="2 h ago" />
          <Row href="#" mark={<StatusMark status="merged" />} title="Fix the login form" meta={["#13", "agent/claude/fix-login → main"]} end="1 d ago" />
          <Row mark={<StatusMark status="failed" />} title="npm test" meta={["main", "exit 1"]} end="3 d ago" />
        </List>
        <table class="data-table">
          <thead>
            <tr>
              <th>Branch</th>
              <th>Ahead</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="code-mono">main</td>
              <td>0</td>
              <td>today</td>
            </tr>
          </tbody>
        </table>
      </section>
      <section class="code-section" aria-label="States">
        <h2 class="code-section-title">States</h2>
        <Loading rows={2} label="Loading example" />
        <Empty title="No issues yet" action={{ label: "New issue", onClick: () => undefined }} />
        <ErrorState error={{ status: 500, message: "The repo service did not answer." }} onRetry={() => undefined} what="Issues" />
        <ErrorState error={{ status: 0, message: "No connection. Check your network and try again." }} onRetry={() => undefined} />
      </section>
      <section class="code-section" aria-label="Markdown">
        <h2 class="code-section-title">Markdown</h2>
        <Markdown source={"## A heading\n\nA paragraph with **bold**, _emphasis_, `code` and a [link](https://kanasaka.com).\n\n- [x] done\n- [ ] to do\n\n```\nnpm test\n```\n\n| Kind | Count |\n| --- | --- |\n| repos | 3 |"} />
      </section>
      <section class="code-section" aria-label="Machine output">
        <h2 class="code-section-title">Machine output</h2>
        <Black label="Example log">{"$ npm test\n> node --test\n\n# pass 42\n# fail 0"}</Black>
      </section>
      <section class="code-section" aria-label="Overlays">
        <h2 class="code-section-title">Overlays</h2>
        {spec("Dialog", <Button variant="secondary" onClick={() => setDialog(true)}>Open dialog</Button>)}
        {spec("Toast", <Button variant="secondary" onClick={() => toast("Saved.")}>Show toast</Button>)}
        {dialog ? (
          <Dialog
            title="Delete site?"
            onClose={() => setDialog(false)}
            actions={
              <>
                <Button variant="secondary" onClick={() => setDialog(false)}>Cancel</Button>
                <Button onClick={() => setDialog(false)}>Delete</Button>
              </>
            }
          >
            <p class="code-state-text">It stays in Deleted for 14 days, then it is erased.</p>
          </Dialog>
        ) : null}
      </section>
      <section class="code-section" aria-label="Repo sections">
        <h2 class="code-section-title">Repo sections</h2>
        {spec("Sidebar order", <span class="code-mono">{SECTIONS.map((s, i) => `//${String(i + 1).padStart(2, "0")} ${s[1]}`).join("  ")}</span>)}
        {spec("Icons", <>{SECTIONS.map((s) => <Icon name={s[2]} label={s[1]} key={s[0]} />)}</>)}
      </section>
    </GlobalPage>
  );
}

