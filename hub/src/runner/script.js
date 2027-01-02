/**
 * The shell script a runner container executes for one job: clone the repo from the hub, check out the job's branch, run the command, and, when
 * the job may push, commit whatever changed and push it back to the same branch. Everything variable comes in as environment variables, never
 * spliced into the script, so a command or branch name cannot change what the script itself does.
 *
 * Lines the hub reads back are marked with a per-job nonce (`::ksd-<nonce> ...`), so the command's own output cannot fake them.
 */
export const SCRIPT = String.raw`
[ -n "$KSD_HOME" ] || KSD_HOME=/root
[ -n "$KSD_WORK" ] || KSD_WORK=/work
export HOME="$KSD_HOME" GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME="$KSD_AUTHOR_NAME" GIT_AUTHOR_EMAIL="$KSD_AUTHOR_EMAIL" GIT_COMMITTER_NAME="$KSD_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$KSD_AUTHOR_EMAIL"
W="$KSD_WORK"
m() { printf '\n::ksd-%s %s\n' "$KSD_NONCE" "$*"; }
git config --global user.name "$KSD_AUTHOR_NAME"
git config --global user.email "$KSD_AUTHOR_EMAIL"
git config --global init.defaultBranch main
git config --global advice.detachedHead false
rm -rf "$W/repo"
if ! git clone -q "$KSD_REMOTE" "$W/repo"; then m error clone; exit 90; fi
cd "$W/repo" || exit 90
if git rev-parse -q --verify "refs/remotes/origin/$KSD_BRANCH" >/dev/null; then
  git checkout -q -B "$KSD_BRANCH" "origin/$KSD_BRANCH"
elif [ -n "$KSD_FROM" ] && git rev-parse -q --verify "refs/remotes/origin/$KSD_FROM" >/dev/null; then
  git checkout -q -B "$KSD_BRANCH" "origin/$KSD_FROM"
else
  git checkout -q -B "$KSD_BRANCH"
fi
if [ -n "$KSD_SHA" ] && ! git checkout -q -B "$KSD_BRANCH" "$KSD_SHA"; then m error checkout; exit 90; fi
mkdir -p .ksd-artifacts && printf '.ksd-artifacts/\n' >> .git/info/exclude
m start "$(git rev-parse -q --verify HEAD || echo none)"
bash -lc "$KSD_COMMAND" < /dev/null
code=$?
m exit "$code"
if [ "$KSD_PUSH" = 1 ] && [ -n "$(git status --porcelain)" ]; then
  git add -A
  if git commit -q -m "$KSD_MESSAGE" && git push -q origin "HEAD:refs/heads/$KSD_BRANCH"; then m commit "$(git rev-parse HEAD)"; else m error push; fi
fi
exit "$code"
`;

/** Reads the marker lines out of a log, and gives back the log without them. */
export function readMarkers(log, nonce) {
  const tag = `::ksd-${nonce} `;
  const found = {};
  const kept = [];
  for (const line of log.split("\n")) {
    if (line.startsWith(tag)) {
      const [k, ...v] = line.slice(tag.length).split(" ");
      found[k] = v.join(" ");
    } else kept.push(line);
  }
  return { markers: found, log: kept.join("\n").replace(/\n{3,}/g, "\n\n") };
}
