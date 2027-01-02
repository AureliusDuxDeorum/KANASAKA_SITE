/** Package registries a job or a cloud task may download from (GET and HEAD only), unless RUNNER_ALLOW_HOSTS replaces the list. */
export const DEFAULT_ALLOW = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "index.crates.io",
  "static.crates.io",
  "crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "nodejs.org",
];
export const allowedHosts = (env) => (env.RUNNER_ALLOW_HOSTS ? String(env.RUNNER_ALLOW_HOSTS).split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ALLOW);
