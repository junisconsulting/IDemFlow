/**
 * App Credential Expiry Notifications — the pure selection logic.
 *
 * The job (template "app-credential-expiry") reads every app registration with its
 * owners and mails them about client secrets and certificates that expire
 * soon or just expired. It never writes to the tenant. Instead of remembering
 * which credential was mailed, each run looks at a window of time: everything
 * that happened between the previous run of the same mode and now
 * (docs/features/scheduled-jobs.md). The engine branch in automation-engine.cjs
 * reads the tenant, sends the mails and stores the window's end.
 */

const { classifyOwner } = require("./app-attestation.cjs");

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far back the first run of a mode looks */
const FIRST_RUN_LOOKBACK_MS = DAY_MS;

/** How far back any run looks at most, so a job re-enabled after months does not mail the whole gap */
const MAX_LOOKBACK_MS = 31 * DAY_MS;

/**
 * The window a run checks: from the previous run of the same mode (at most 31
 * days back; 24 hours on the first run) up to and including `now`. A stored
 * value that is not a date counts as no previous run.
 */
function checkWindow(checkedAt, now) {
  const end = now.getTime();
  const previous = checkedAt ? Date.parse(checkedAt) : NaN;
  const start = Number.isNaN(previous) ? end - FIRST_RUN_LOOKBACK_MS : Math.max(previous, end - MAX_LOOKBACK_MS);
  return { start, end };
}

/** An expiry as the mail shows it: "2026-12-10 14:32 UTC" */
function formatExpiry(ms) {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** Every secret and certificate of an app, with its kind for the mail */
function credentialsOf(app) {
  return [
    ...(app.passwordCredentials || []).map((c) => ({ ...c, type: "Secret" })),
    ...(app.keyCredentials || []).map((c) => ({ ...c, type: "Certificate" })),
  ];
}

/**
 * What a run has to mail: every credential of an enabled app that expired
 * inside the window ("expired"), or that is still valid and crossed one of
 * the reminder days inside it ("expiring") — but only a threshold the
 * credential lived to see, so a secret made with 13 days left gets no 14-day
 * reminder. A credential crossing several thresholds in one window is listed
 * once. `daysLeft` is rounded up, so the 14-day reminder says 14.
 */
function selectCredentials({ apps, window, reminderDays }) {
  const items = [];
  for (const app of apps) {
    if (app.isDisabled === true) continue;
    for (const credential of credentialsOf(app)) {
      const end = Date.parse(credential.endDateTime);
      if (Number.isNaN(end)) continue;
      const item = { app, credential, label: credential.displayName || "(no description)", expiry: formatExpiry(end) };
      if (end > window.start && end <= window.end) {
        items.push({ ...item, kind: "expired" });
        continue;
      }
      if (end <= window.end) continue;
      const born = Date.parse(credential.startDateTime);
      const crossed = reminderDays.some((d) => {
        const at = end - d * DAY_MS;
        return at > window.start && at <= window.end && (Number.isNaN(born) || at >= born);
      });
      if (crossed) items.push({ ...item, kind: "expiring", daysLeft: Math.ceil((end - window.end) / DAY_MS) });
    }
  }
  return items;
}

/** An app as the mails and the history name it: its display name, else its appId */
const appLabel = (app) => app.displayName || app.appId;

/** Compare two mails by their app's label, case-insensitively, then by appId so equal names keep one order */
const byAppLabel = (a, b) =>
  appLabel(a.app).localeCompare(appLabel(b.app), "en", { sensitivity: "base" }) || a.app.appId.localeCompare(b.app.appId);

/**
 * Who gets which credentials of one kind: one mail per app, to all its
 * reachable owners together, so they see each other and can agree by Reply
 * all who replaces the credential. An address stands once (two owner accounts
 * sharing a mailbox — an admin account whose otherMails is the Office
 * address); the owners who cannot be mailed are kept to be named in the mail.
 * The apps nobody can be reached for come apart, with their classified owners
 * for the fallback mail. Sorted, so a Dry Run always picks the same sample.
 */
function recipientsFor(items) {
  const byApp = new Map();
  for (const item of items) {
    if (!byApp.has(item.app.id)) byApp.set(item.app.id, { app: item.app, items: [] });
    byApp.get(item.app.id).items.push(item);
  }
  const mails = [];
  const orphans = [];
  for (const { app, items: appItems } of byApp.values()) {
    appItems.sort((a, b) => Date.parse(a.credential.endDateTime) - Date.parse(b.credential.endDateTime));
    const owners = (app.owners || []).map(classifyOwner);
    const reachable = owners.filter((o) => o.reachable);
    if (reachable.length === 0) {
      orphans.push({ app, owners, items: appItems });
      continue;
    }
    const addresses = new Map();
    for (const owner of reachable) {
      const key = owner.address.toLowerCase();
      if (!addresses.has(key)) addresses.set(key, owner.address);
    }
    mails.push({ app, addresses: [...addresses.values()], notMailed: owners.filter((o) => !o.reachable), items: appItems });
  }
  return { mails: mails.sort(byAppLabel), orphans: orphans.sort(byAppLabel) };
}

module.exports = {
  appLabel,
  checkWindow,
  formatExpiry,
  selectCredentials,
  recipientsFor,
};
