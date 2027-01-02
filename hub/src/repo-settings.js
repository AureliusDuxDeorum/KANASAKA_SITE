/**
 * A repo's own settings (redesign R7), kept as one checked object in the repo's meta: which features are on, which merge methods are
 * allowed and whether a merged branch is deleted, whether actions run (all workflows or a list) with a monthly limit for the repo, and
 * whether pushes are scanned for secrets and lockfiles audited, and whether the repo is archived (read only). Unknown keys are dropped; a bad value keeps the current one.
 */
export const DEFAULT_SETTINGS = Object.freeze({
  features: { issues: true, projects: true, actions: true, wiki: true, discussions: true },
  merge: { merge: true, squash: true, rebase: true },
  deleteBranchOnMerge: false,
  actions: { enabled: true, allowed: "all", workflows: [], monthMinutes: 0 },
  security: { secretScanning: true, dependencyAudit: true },
  archived: false,
});

const WORKFLOW = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.ya?ml$/;
const bool = (v, cur) => (typeof v === "boolean" ? v : cur);

export class SettingsError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/** The current settings with a change applied: `input` may hold any part. */
export function cleanSettings(input, current = DEFAULT_SETTINGS) {
  const i = input && typeof input === "object" ? input : {};
  const c = current;
  const f = i.features || {};
  const m = i.merge || {};
  const a = i.actions || {};
  const s = i.security || {};
  const out = {
    features: {
      issues: bool(f.issues, c.features.issues),
      projects: bool(f.projects, c.features.projects),
      actions: bool(f.actions, c.features.actions),
      wiki: bool(f.wiki, c.features.wiki ?? true),
      discussions: bool(f.discussions, c.features.discussions ?? true),
    },
    merge: { merge: bool(m.merge, c.merge.merge), squash: bool(m.squash, c.merge.squash), rebase: bool(m.rebase, c.merge.rebase) },
    deleteBranchOnMerge: bool(i.deleteBranchOnMerge, c.deleteBranchOnMerge),
    actions: {
      enabled: bool(a.enabled, c.actions.enabled),
      allowed: a.allowed === "all" || a.allowed === "listed" ? a.allowed : c.actions.allowed,
      workflows: Array.isArray(a.workflows) ? [...new Set(a.workflows.filter((w) => typeof w === "string" && WORKFLOW.test(w)))].slice(0, 100) : c.actions.workflows,
      monthMinutes: Number.isInteger(a.monthMinutes) && a.monthMinutes >= 0 && a.monthMinutes <= 100000 ? a.monthMinutes : c.actions.monthMinutes,
    },
    security: { secretScanning: bool(s.secretScanning, c.security.secretScanning), dependencyAudit: bool(s.dependencyAudit, c.security.dependencyAudit) },
    archived: bool(i.archived, c.archived ?? false),
  };
  if (!out.merge.merge && !out.merge.squash && !out.merge.rebase) throw new SettingsError("Allow at least one merge method.");
  return out;
}

/** Whether a merge method is allowed here. */
export const mergeAllowed = (settings, method) => Boolean(settings.merge[method]);

/** Whether a workflow file may run here. */
export const workflowAllowed = (settings, file) => settings.features.actions && settings.actions.enabled && (settings.actions.allowed === "all" || settings.actions.workflows.includes(file));
