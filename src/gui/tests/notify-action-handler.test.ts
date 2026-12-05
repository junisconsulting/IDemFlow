/**
 * Drift guard: an action that declares a notification template must have a
 * matching branch in the automation engine.
 *
 * The engine dispatches notification-sending actions by actionId. An action
 * whose id has no branch falls through to the generic mutating loop, which
 * performs the mutation and ignores the template key entirely — so the
 * mutation happens and nobody is told. There is no error and no failed run:
 * the run history shows a clean success.
 *
 * That is exactly how a guest delete action once shipped broken: its mail
 * template sat editable in Settings, and the sponsor was never mailed.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const engine = read("../automation-engine.cjs");
const require_ = createRequire(import.meta.url);
const { getNotificationTemplate, LAYOUT_SAMPLE_VARS, buildBrandVariables } =
  require_("../notification-templates.cjs");

/**
 * Every (actionId, templateKey) pair the built-in automation templates offer.
 * An action step names its mail under one of two keys (`templateKey`, or
 * `notificationTemplateKey` on the guest disable step), so the source is
 * scanned once per key, as text, so the test needs no running engine.
 *
 * Pairing rule: a template key belongs to the most recent id above it, which
 * is how the file is laid out (one action object per entry).
 */
function notifyActions(source: string, keyField: string): [string, string][] {
  const pattern = new RegExp(
    `\\b(?:id|actionId):\\s*"([^"]+)"|${keyField}:\\s*"([^"]+)"`,
    "g",
  );
  const pairs: [string, string][] = [];
  let currentId: string | null = null;
  for (const m of source.matchAll(pattern)) {
    if (m[1]) currentId = m[1];
    else if (currentId) pairs.push([currentId, m[2]]);
  }
  return pairs;
}

const templates = read("../automation-templates.cjs");
const ACTIONS = [
  ...notifyActions(templates, "notificationTemplateKey"),
  ...notifyActions(templates, "templateKey"),
];

describe("notification-sending actions", () => {
  it("finds the declared actions under both keys", () => {
    // Guard the guard: a layout change that stops the scan matching must not
    // read as "every action is fine".
    expect(ACTIONS.length).toBeGreaterThanOrEqual(4);
  });

  it.each(ACTIONS)("%s has an engine branch", (actionId) => {
    expect(
      engine.includes(`actionStep.actionId === "${actionId}"`),
      `${actionId} declares a notification template but the engine has no branch for it — ` +
        `the mutation would run and the mail would be silently dropped`,
    ).toBe(true);
  });

  it.each(ACTIONS)("%s points at a template that exists", (_actionId, templateKey) => {
    expect(getNotificationTemplate(templateKey), `template "${templateKey}" not found`).toBeTruthy();
  });
});

/**
 * Tokens the mail pipeline injects regardless of action: the envelope's own
 * ({{notificationDate}}, {{teamName}}, {{senderMailbox}}), the brand tokens,
 * and the blocks the dispatcher pre-renders from Settings.
 */
const ENVELOPE_TOKENS = new Set([
  ...Object.keys(LAYOUT_SAMPLE_VARS),
  ...Object.keys(buildBrandVariables({})),
  "contactBlock",
  "logoBlock",
  "poweredBy",
  "documentUrl",
  "faqUrl",
]);

/**
 * Tokens the guest-sponsor path produces: the shared set assembled inside
 * runGuestSponsorAction, plus every branch's own buildVars.
 *
 * Hand-maintained on purpose. A template token that no branch fills renders
 * literally into the mail — `{{disabledDate}}` did exactly that, because
 * Graph carries no timestamp for when accountEnabled was cleared. Adding a
 * token here without adding it to a buildVars is the mistake this list is
 * meant to make visible.
 */
const GUEST_TOKENS = new Set([
  "guestName", "guestEmail", "sponsorName",           // shared
  "lastSignInDate", "daysInactive",                   // disable
  "deletionDate", "gracePeriodDays",                  // disable
  "createdDate", "daysPending", "pendingThresholdDays", // pending-delete
]);

const GUEST_TEMPLATES = ["guest-deactivated", "guest-pending-removed"];

describe("guest notification templates", () => {
  it.each(GUEST_TEMPLATES)("%s only uses tokens something actually fills", (key) => {
    const tpl = getNotificationTemplate(key);
    expect(tpl, `template ${key} missing`).toBeTruthy();
    const used = new Set(
      [...JSON.stringify(tpl.content).matchAll(/{{(\w+)}}/g)].map((m) => m[1]),
    );
    const unfilled = [...used].filter(
      (t) => !GUEST_TOKENS.has(t) && !ENVELOPE_TOKENS.has(t),
    );
    expect(unfilled, `no code path produces these — they render literally`).toEqual([]);
  });
});
