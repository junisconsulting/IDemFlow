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

/** Compare by a display text, case-insensitively — the order recipients and their lists are read in */
const byText = (key) => (a, b) => String(a[key]).localeCompare(String(b[key]), "en", { sensitivity: "base" });

/**
 * Who gets which credentials of one kind: one digest per owner address (two
 * owner accounts sharing a mailbox — an admin account whose otherMails is the
 * Office address — get one mail), and the apps nobody can be reached for,
 * with their classified owners for the fallback mail. Sorted, so a Dry Run
 * always picks the same sample.
 */
function recipientsFor(items) {
  const byAddress = new Map();
  const unreachable = new Map();
  for (const item of items) {
    const owners = (item.app.owners || []).map(classifyOwner);
    const reachable = owners.filter((o) => o.reachable);
    if (reachable.length === 0) {
      if (!unreachable.has(item.app.id)) unreachable.set(item.app.id, { app: item.app, owners, items: [] });
      unreachable.get(item.app.id).items.push(item);
      continue;
    }
    for (const owner of reachable) {
      const key = owner.address.toLowerCase();
      if (!byAddress.has(key)) byAddress.set(key, { displayName: owner.displayName, address: owner.address, items: [] });
      const digest = byAddress.get(key);
      if (!digest.items.includes(item)) digest.items.push(item);
    }
  }
  const sortItems = (list) => list.sort((a, b) => byText("displayName")(a.app, b.app) || Date.parse(a.credential.endDateTime) - Date.parse(b.credential.endDateTime));
  const digests = [...byAddress.values()].sort(byText("displayName"));
  for (const d of digests) sortItems(d.items);
  const orphans = [...unreachable.values()].sort((a, b) => byText("displayName")(a.app, b.app));
  return { digests, orphans };
}

module.exports = {
  checkWindow,
  formatExpiry,
  selectCredentials,
  recipientsFor,
};
