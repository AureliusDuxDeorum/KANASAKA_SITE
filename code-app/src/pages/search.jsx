/** /cloud/search?q=: every repo you can open, filtered (the console, Ctrl+K, finds them too). */
import { useEffect, useState } from "preact/hooks";
import { allRepos, rankedRepos } from "../lib.js";
import { GlobalPage } from "../components/frame.jsx";
import { Empty, FilterBar, List, Loading, RepoMark, Row } from "../components/ui.jsx";

export function Search({ nav = null }) {
  const [q, setQ] = useState(new URLSearchParams(location.search).get("q") || "");
  const [list, setList] = useState(null);
  useEffect(() => {
    allRepos().then(setList, () => setList([]));
  }, []);
  useEffect(() => {
    history.replaceState(null, "", `/cloud/search${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  }, [q]);
  const shown = list ? rankedRepos(list, q) : [];
  return (
    <GlobalPage title="Search">
      {nav}
      <FilterBar query={q} onQuery={setQ} placeholder="Find a repo" />
      {!list ? (
        <Loading rows={4} />
      ) : shown.length === 0 ? (
        <Empty title={q ? "No repo matches" : "No repos yet"} />
      ) : (
        <List label="Repos">
          {shown.map((r) => (
            <Row key={`${r.owner}/${r.repo}`} href={`/cloud/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`} mark={<RepoMark name={r.repo} />} title={`${r.owner}/${r.repo}`} meta={[r.description || null, r.kind === "org" ? "organization" : null]} />
          ))}
        </List>
      )}
    </GlobalPage>
  );
}

/** The site's console (Ctrl+K, /, the header's //) lists your repos too: recent first, opened inside the app. */
export function offerReposToConsole(go) {
  let cache = [];
  allRepos().then((l) => (cache = l), () => undefined);
  const register = () =>
    window.KanasakaConsole?.provide?.("repos", () =>
      rankedRepos(cache).map((r) => ({
        label: `${r.owner}/${r.repo}`,
        hint: r.description || (r.kind === "org" ? "organization repo" : "repo"),
        key: `${r.owner} ${r.repo} ${r.owner}/${r.repo} ${r.description}`,
        go: () => go(`/cloud/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`),
      })),
    );
  if (window.KanasakaConsole) register();
  else window.addEventListener("load", register, { once: true });
}
