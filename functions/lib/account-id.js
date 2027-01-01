export const ACCOUNT_ID_MIN = 3;
export const ACCOUNT_ID_MAX = 32;
export const ACCOUNT_ID_CHANGE_COOLDOWN_MS = 180 * 24 * 60 * 60 * 1000;

const RESERVED_ACCOUNT_IDS = {
  admin: true,
  administrator: true,
  root: true,
  system: true,
  kanasaka: true,
  support: true,
  help: true,
  contact: true,
  noreply: true,
  mail: true,
  api: true,
  www: true,
  null: true,
  undefined: true,
  // KS_Cloud's own paths (kanasaka.com/cloud, formerly /code): an owner (account id or organization) named like one would hide it.
  cloud: true,
  code: true,
  me: true,
  inbox: true,
  issues: true,
  pulls: true,
  repos: true,
  new: true,
  search: true,
  settings: true,
  design: true,
  // KS_Cloud's global pages (kanasaka.com/cloud/projects, /cloud/organizations) share the address space with owners.
  projects: true,
  organizations: true,
  stars: true,
  gists: true,
  organizations: true,
  git: true,
  // dev_ks is the permanent developer account (ks-stocks-access.js, roles.js): whoever holds the name is an admin everywhere, so the name can never be
  // chosen at sign-up, at Google sign-up or in the profile. The one account that has it was made by the owner; it stays as it is.
  dev_ks: true,
  "dev-ks": true,
  devks: true,
  dev: true,
  developer: true,
  owner: true,
  staff: true,
  moderator: true,
};

export function normalizeAccountId(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

// `keepReserved` is for an account that already holds a reserved name (the owner's dev_ks) and for looking one up: it never lets a reserved name be claimed.
export function validateAccountId(value, { keepReserved = false } = {}) {
  const accountId = normalizeAccountId(value);

  if (!accountId) {
    return { ok: false, error: "Enter an account ID." };
  }

  if (accountId.length < ACCOUNT_ID_MIN || accountId.length > ACCOUNT_ID_MAX) {
    return {
      ok: false,
      error:
        "Account ID must be between " +
        ACCOUNT_ID_MIN +
        " and " +
        ACCOUNT_ID_MAX +
        " characters.",
    };
  }

  if (!/^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/.test(accountId)) {
    return {
      ok: false,
      error:
        "Account ID must be 3–32 characters, use lowercase letters, numbers, underscores, or hyphens, and start/end with a letter or number.",
    };
  }

  if (!keepReserved && RESERVED_ACCOUNT_IDS[accountId]) {
    return { ok: false, error: "That account ID is reserved." };
  }

  return { ok: true, value: accountId };
}

export async function isAccountIdAvailable(env, accountId, excludeUserId) {
  const validated = validateAccountId(accountId);
  if (!validated.ok) {
    return { available: false, error: validated.error };
  }

  let query =
    "SELECT id FROM users WHERE account_id = ? COLLATE NOCASE LIMIT 1";
  const bindings = [validated.value];

  if (excludeUserId != null) {
    query =
      "SELECT id FROM users WHERE account_id = ? COLLATE NOCASE AND id != ? LIMIT 1";
    bindings.push(Math.trunc(Number(excludeUserId)));
  }

  const row = await env.DB.prepare(query).bind(...bindings).first();
  // Account ids and organization names (kanasaka.com/cloud) share one namespace, so /cloud/<name> is never ambiguous.
  const org = row ? null : await env.DB.prepare("SELECT id FROM code_orgs WHERE name = ? COLLATE NOCASE LIMIT 1").bind(validated.value).first().catch(() => null);
  return {
    available: !row && !org,
    accountId: validated.value,
  };
}

function parseSqliteDate(value) {
  if (!value) {
    return null;
  }

  const normalized = String(value).trim().replace(" ", "T");
  const parsed = new Date(/Z$/i.test(normalized) ? normalized : normalized + "Z");
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatAccountIdChangeDate(isoValue) {
  const parsed = parseSqliteDate(isoValue);
  if (!parsed) {
    return null;
  }

  return parsed.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function getAccountIdChangeStatus(changedAt, accountId) {
  if (!accountId) {
    return { allowed: true, nextChangeAt: null };
  }

  const changed = parseSqliteDate(changedAt);
  if (!changed) {
    return { allowed: true, nextChangeAt: null };
  }

  const nextChange = new Date(changed.getTime() + ACCOUNT_ID_CHANGE_COOLDOWN_MS);
  if (Date.now() >= nextChange.getTime()) {
    return { allowed: true, nextChangeAt: null };
  }

  return { allowed: false, nextChangeAt: nextChange.toISOString() };
}
