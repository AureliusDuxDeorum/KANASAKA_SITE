// The KS_D repo tools the KANASAKA MCP endpoint offers (KS_D ADR 0008), and the least tier of grant each needs. Unlike the Vault tools (ksd-tools.js,
// answered by the person's own computer), these are answered online by the KS_D hub: the person's computer can be off.
// An agent commits only to its own branches (agent/<id>/...); merging into main is the person's step, on the Repos page.

const repo = { type: "string", description: "The repo's name, or owner/name for an organization's repo (as list_repos gives it)." };
const ref = { type: "string", description: "A branch name or commit id. Default: the main branch." };

export const REPO_TOOLS = [
  { name: "list_repos", description: "List the repos this connection may use, with the branch prefix this connection writes under.", inputSchema: { type: "object", properties: {}, required: [] } },
  { name: "repo_branches", description: "List a repo's branches, newest first, the main branch marked.", inputSchema: { type: "object", properties: { repo }, required: ["repo"] } },
  { name: "repo_tree", description: "List a folder of a repo at a branch or commit.", inputSchema: { type: "object", properties: { repo, path: { type: "string", description: "The folder, relative to the repo's top. Default: the top." }, ref }, required: ["repo"] } },
  { name: "repo_read", description: "Read one file of a repo at a branch or commit (up to 10 MiB). Text comes back as text, anything else as base64.", inputSchema: { type: "object", properties: { repo, path: { type: "string", description: "The file, relative to the repo's top." }, ref }, required: ["repo", "path"] } },
  { name: "repo_log", description: "A repo's history at a branch or commit, newest first.", inputSchema: { type: "object", properties: { repo, ref, limit: { type: "integer", description: "At most this many commits (default 30, at most 200)." } }, required: ["repo"] } },
  {
    name: "repo_write",
    description:
      "Commit changes to one of this connection's own branches (created from main if new). Give the files to add, replace or delete; everything not named is kept. To avoid overwriting someone else's change, pass `expect`: the commit you read from; if the branch has moved, nothing is written.",
    inputSchema: {
      type: "object",
      properties: {
        repo,
        branch: { type: "string", description: "A short name for the branch, e.g. fix-login. It is kept under this connection's own prefix (see list_repos)." },
        message: { type: "string", description: "The commit message." },
        expect: { type: "string", description: "Optional: the commit id the branch is expected to be at." },
        files: {
          type: "array",
          description: "Up to 1000 changes.",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string", description: "The whole new content." },
              encoding: { type: "string", enum: ["utf8", "base64"], description: "How content is given. Default utf8." },
              executable: { type: "boolean" },
              delete: { type: "boolean", description: "Remove this file or folder instead." },
            },
            required: ["path"],
          },
        },
      },
      required: ["repo", "branch", "files", "message"],
    },
  },
  {
    name: "repo_exec",
    description:
      "Run a shell command in a fresh cloud container with the repo checked out at a branch (Node 22, Python 3, git, build tools; packages download from the usual registries, nothing else is reachable). Returns a job id at once; follow it with repo_exec_status. With push, whatever the command changed is committed back to the branch, which must be one of this connection's own. Files written to .ksd-artifacts/ (screenshots, reports) are kept for 30 days.",
    inputSchema: {
      type: "object",
      properties: {
        repo,
        command: { type: "string", description: "Run with bash -lc in the repo's top folder." },
        branch: { type: "string", description: "The branch to check out. Default: main, or with push a branch of this connection's own named run. With push it is kept under this connection's own prefix." },
        from: { type: "string", description: "If the branch is new, start it from this branch (default: the main branch)." },
        push: { type: "boolean", description: "Commit and push changes the command made. Default false." },
        message: { type: "string", description: "The commit message when pushing." },
        timeout: { type: "integer", description: "Seconds before it is stopped (default 600; at most the account's limit)." },
      },
      required: ["repo", "command"],
    },
  },
  { name: "repo_exec_status", description: "A job's status, exit code, pushed commit, artifacts, and the end of its output.", inputSchema: { type: "object", properties: { job: { type: "string" } }, required: ["job"] } },
  { name: "repo_exec_list", description: "This account's recent jobs and its runner time used this month.", inputSchema: { type: "object", properties: {}, required: [] } },
  { name: "repo_exec_kill", description: "Stop a running job.", inputSchema: { type: "object", properties: { job: { type: "string" } }, required: ["job"] } },
  { name: "repo_exec_artifact", description: "Read a file a job left in .ksd-artifacts/. Images come back as images.", inputSchema: { type: "object", properties: { job: { type: "string" }, name: { type: "string" } }, required: ["job", "name"] } },
  { name: "repo_delete_branch", description: "Delete one of this connection's own branches.", inputSchema: { type: "object", properties: { repo, branch: { type: "string" } }, required: ["repo", "branch"] } },
];

export const REPO_TIERS = {
  list_repos: "read",
  repo_branches: "read",
  repo_tree: "read",
  repo_read: "read",
  repo_log: "read",
  repo_write: "write",
  repo_delete_branch: "write",
  repo_exec: "admin",
  repo_exec_status: "read",
  repo_exec_list: "read",
  repo_exec_kill: "admin",
  repo_exec_artifact: "read",
};
