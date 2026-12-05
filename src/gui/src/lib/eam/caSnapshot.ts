/**
 * Conditional Access snapshot — import and normalisation.
 *
 * The admin uploads their own policy exports; that upload IS the
 * desired state. Two things stand between a raw Graph export and a
 * comparison that produces only real findings.
 *
 * 1. EXPORTS CARRY METADATA THAT CHANGES ON ITS OWN. `id`,
 *    `createdDateTime`, `modifiedDateTime`, `@odata.context` and the
 *    timestamps inside an expanded `authenticationStrength` all differ
 *    between capture and comparison without anything meaningful having
 *    changed. They are stripped at any depth.
 *
 * 2. EXPORTS AND LIVE READS COME FROM DIFFERENT API VERSIONS. The
 *    portal and most tooling export from `/beta`, which carries fields
 *    `v1.0` does not return at all (`agents`, `secureSignInSession`,
 *    `blockSensitiveActions`, `partialEnablementStrategy`). IDemFlow
 *    reads `v1.0`. Left alone, every policy would report permanent
 *    drift on fields no admin can fix. So the import keeps only the
 *    fields `v1.0` actually returns and reports what it dropped.
 *
 * Once both sides have the same key set, no further trickery is
 * needed: the engine's existing `diffBaseline` compares them directly.
 * That is why empty arrays and nulls are KEPT rather than pruned —
 * Graph exports are dense (`excludeGroups: []` is present, not
 * omitted), so a snapshot `[]` against a live `["x"]` is an ordinary
 * leaf mismatch the existing diff already reports. Pruning them would
 * have forced a bespoke union-walking differ, and would have rendered
 * as "— → [x]", which reads as "the baseline has no opinion" instead
 * of "you added an exclusion".
 */

import type { CaPolicySnapshot } from "@/types/caGovernance";

/**
 * The fields IDemFlow compares, by nesting level.
 *
 * This is deliberately framed as OUR comparison surface, not as a
 * claim about what `v1.0` returns — that list is Microsoft's to change
 * and we would be guessing at its edges. Anything absent here is not
 * compared, which is exactly the semantics every other baseline
 * category already has ("properties absent from `desired` are not
 * watched"). Erring this way keeps a new Graph field silent; the
 * opposite error — comparing a field only one side ever sends — shows
 * up as permanent drift that no admin can fix, on every policy.
 *
 * It must be applied at every level, not just the top: `agents` sits
 * inside `conditions`, and `blockSensitiveActions` inside
 * `sessionControls`. Both are absent from a `v1.0` read and present in
 * a portal export.
 *
 * Kept deliberately narrow. Fields whose `v1.0` availability is not
 * established — `times` (never implemented), `deviceStates`
 * (deprecated), `clientApplications`, `authenticationFlows`,
 * `servicePrincipalRiskLevels`, `insiderRiskLevels`,
 * `secureSignInSession`, `globalSecureAccessFilteringProfile` — are
 * OUT until verified live against a tenant, because including one that
 * only the export carries is the failure this list exists to prevent.
 * The importer reports every uncompared field it saw, so the gap is
 * visible to the admin rather than silent, and widening the list later
 * is a one-line change backed by evidence.
 *
 * `displayName` and `state` are in, and deliberately compared: a
 * renamed or disabled policy is exactly the drift worth catching.
 */
const COMPARED_FIELDS: Record<string, readonly string[]> = {
  "": ["displayName", "state", "conditions", "grantControls", "sessionControls"],
  conditions: [
    "applications",
    "users",
    "locations",
    "platforms",
    "devices",
    "clientAppTypes",
    "userRiskLevels",
    "signInRiskLevels",
  ],
  grantControls: [
    "operator",
    "builtInControls",
    "customAuthenticationFactors",
    "termsOfUse",
    "authenticationStrength",
  ],
  sessionControls: [
    "applicationEnforcedRestrictions",
    "cloudAppSecurity",
    "signInFrequency",
    "persistentBrowser",
    "continuousAccessEvaluation",
    "disableResilienceDefaults",
  ],
};

/**
 * Keys stripped wherever they occur, at any depth.
 *
 * `@odata.context` appears BOTH standalone and as a suffix
 * (`authenticationStrength@odata.context`), so it is matched by suffix
 * rather than by literal key. `@odata.type` is deliberately NOT
 * stripped — `#microsoft.graph.fido2CombinationConfiguration`
 * discriminates a polymorphic type and carries real meaning.
 */
const METADATA_KEYS = new Set([
  "id",
  "templateId",
  "createdDateTime",
  "modifiedDateTime",
  "deletedDateTime",
]);

function isMetadataKey(key: string): boolean {
  return METADATA_KEYS.has(key) || key.endsWith("@odata.context");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when every element is a string — the only arrays safe to sort. */
function isStringArray(value: unknown[]): value is string[] {
  return value.every((v) => typeof v === "string");
}

/**
 * Recursively strip metadata and sort string arrays.
 *
 * Sorting is what makes the comparison stable: Graph does not
 * guarantee array order, and the same `excludeUsers` set can come back
 * in a different order on two reads or two policies. Only string
 * arrays are sorted — `.sort()` on an array of objects is a
 * lexicographic no-op that would reorder unpredictably. Duplicates are
 * NOT removed: `["a","a"]` differs from `["a"]`, and keeping both lets
 * the length comparison catch it for free.
 */
function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(normalizeValue);
    return isStringArray(items) ? [...items].sort() : items;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (isMetadataKey(key)) continue;
      out[key] = normalizeValue(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * Reduce one exported policy to its comparable form.
 *
 * The expanded `authenticationStrength` object keeps its
 * `allowedCombinations`: reducing the strength to its id would hide the
 * most consequential change it can undergo. A custom strength's GUID is
 * stable, so loosening `["fido2","temporaryAccessPassOneTime"]` to
 * include passwords would otherwise compare equal — silently gutting
 * the one control the policy exists to enforce.
 */
export function normalizeCaPolicy(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of COMPARED_FIELDS[""]) {
    if (!(field in raw)) continue;
    const value = raw[field];
    // A level-2 allowlist exists for the three container objects; below
    // those, everything that survives is kept as-is.
    const nested = COMPARED_FIELDS[field];
    if (nested && isPlainObject(value)) {
      const inner: Record<string, unknown> = {};
      for (const key of [...nested].sort()) {
        if (key in value) inner[key] = normalizeValue(value[key]);
      }
      out[field] = inner;
      continue;
    }
    out[field] = normalizeValue(value);
  }
  return out;
}

/**
 * Field names in an export that this comparison ignores, at any of the
 * levels the allowlist covers. Surfaced at import time so the admin is
 * told what is not being watched instead of assuming full coverage.
 */
function uncomparedFields(raw: Record<string, unknown>): string[] {
  const dropped = new Set<string>();
  for (const key of Object.keys(raw)) {
    if (!COMPARED_FIELDS[""].includes(key)) dropped.add(key);
  }
  for (const container of ["conditions", "grantControls", "sessionControls"]) {
    const value = raw[container];
    if (!isPlainObject(value)) continue;
    for (const key of Object.keys(value)) {
      if (!COMPARED_FIELDS[container].includes(key)) {
        dropped.add(`${container}.${key}`);
      }
    }
  }
  return [...dropped].sort();
}

// ── Snapshot ↔ live comparison ───────────────────────────────────

/** How one policy relates to the approved snapshot. */
export type CaSnapshotFindingKind =
  | "changed"
  | "renamed"
  | "missing"
  | "unmanaged";

/** One policy's verdict against the snapshot. */
export interface CaSnapshotFinding {
  kind: CaSnapshotFindingKind;
  /** The name an admin will recognise — live name where one exists */
  displayName: string;
  /** Dotted paths that differ, for `changed` (and `renamed` when both) */
  changedPaths: string[];
  /** Snapshot name, present on `renamed` */
  previousDisplayName?: string;
}

/** Collect the dotted paths at which two normalised bodies differ. */
function differingPaths(
  a: unknown,
  b: unknown,
  path: string[] = [],
): string[] {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => differingPaths(a[k], b[k], [...path, k]));
  }
  // "not set" and "not returned by this API version" mean the same
  // thing for a CA policy, and the two sides come from different
  // versions. Treating null and undefined as equal removes the whole
  // class of unfixable drift that difference would otherwise produce.
  if (a == null && b == null) return [];
  // Both sides went through the same normaliser, so a plain structural
  // comparison is enough — no ordering or metadata noise is left.
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  return [path.join(".") || "(policy)"];
}

/**
 * Compare the live policies against the approved snapshot.
 *
 * Matching is by `id` first, then by `displayName` for whatever is left
 * over. Both passes are needed and neither alone works:
 *
 *   - By id alone, a policy deleted and recreated in the portal (a
 *     routine way to rebuild one) reports as a deletion plus an
 *     unrelated new policy.
 *   - By name alone, the naming check breaks this one. Its entire
 *     purpose is to get policies renamed, and every rename would
 *     orphan its snapshot entry.
 *
 * So a rename is reported as a rename rather than as a deletion and an
 * addition, and it stays visible instead of being silently absorbed.
 *
 * `unmanaged` — live policies the snapshot does not know — is the most
 * security-relevant class of the four: somebody added a policy outside
 * the approved set, which is how a bypass gets in.
 */
export function diffCaSnapshot(
  snapshotPolicies: readonly SnapshotEntry[],
  livePolicies: readonly { id: string; displayName: string }[],
  normalizeLive: (policy: unknown) => Record<string, unknown>,
): CaSnapshotFinding[] {
  const findings: CaSnapshotFinding[] = [];
  const liveById = new Map(livePolicies.map((p) => [p.id, p]));
  const matchedLiveIds = new Set<string>();
  const unmatchedSnapshot: SnapshotEntry[] = [];

  // Pass 1 — by id.
  for (const entry of snapshotPolicies) {
    const live = liveById.get(entry.id);
    if (!live) {
      unmatchedSnapshot.push(entry);
      continue;
    }
    matchedLiveIds.add(live.id);
    const changedPaths = differingPaths(entry.policy, normalizeLive(live));
    if (changedPaths.length === 0) continue;
    const renamed = changedPaths.includes("displayName");
    findings.push({
      kind: renamed ? "renamed" : "changed",
      displayName: live.displayName,
      changedPaths,
      ...(renamed ? { previousDisplayName: entry.displayName } : {}),
    });
  }

  // Pass 2 — by name, over whatever neither side matched by id.
  const leftoverLive = livePolicies.filter((p) => !matchedLiveIds.has(p.id));
  const liveByName = new Map(leftoverLive.map((p) => [p.displayName, p]));
  for (const entry of unmatchedSnapshot) {
    const live = liveByName.get(entry.displayName);
    if (!live) {
      findings.push({
        kind: "missing",
        displayName: entry.displayName,
        changedPaths: [],
      });
      continue;
    }
    matchedLiveIds.add(live.id);
    // Consume the match: Entra allows two policies to share a display
    // name, and without this both snapshot entries would bind to the
    // same live policy — silently swallowing a real deletion.
    liveByName.delete(entry.displayName);
    // Same name, different id — the policy was rebuilt rather than
    // edited. Report the body differences; the id change itself is not
    // actionable and is deliberately not listed as a changed path.
    const changedPaths = differingPaths(entry.policy, normalizeLive(live));
    if (changedPaths.length === 0) continue;
    findings.push({
      kind: "changed",
      displayName: live.displayName,
      changedPaths,
    });
  }

  for (const live of livePolicies) {
    if (matchedLiveIds.has(live.id)) continue;
    findings.push({
      kind: "unmanaged",
      displayName: live.displayName,
      changedPaths: [],
    });
  }

  return findings;
}

/** One policy as stored in a snapshot: its id plus the comparable body. */
export interface SnapshotEntry {
  /** Graph object id — the primary key for matching against live state */
  id: string;
  /** Kept alongside the body as the fallback match key after a rename */
  displayName: string;
  policy: Record<string, unknown>;
}

/** What an import did, so the UI can report it honestly. */
export interface CaSnapshotImport {
  snapshot: CaPolicySnapshot;
  /** Policies skipped because an earlier entry had the same id */
  duplicateCount: number;
  /** Field names dropped as metadata or beta-only, deduped and sorted */
  droppedFields: string[];
}

/** Discriminated result — no exceptions cross this boundary. */
export type CaSnapshotParseResult =
  | { ok: true; result: CaSnapshotImport }
  | { ok: false; error: string };

/** Type guard for something that could plausibly be a policy export. */
function looksLikePolicy(value: unknown): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    typeof value.displayName === "string"
  );
}

/**
 * Parse an uploaded export into a snapshot.
 *
 * Accepts three shapes, because all three are what admins actually
 * have: a single policy object (the per-policy export the Graph
 * Explorer produces), a bare array of them, and an object with a
 * `value` array (a raw collection response).
 *
 * Every failure returns a plain-language sentence rather than throwing
 * — the caller shows it to an identity admin, not to a developer.
 */
export function parseCaSnapshotUpload(
  text: string,
  capturedAt: string = new Date().toISOString(),
): CaSnapshotParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file is not valid JSON." };
  }

  let candidates: unknown[];
  if (Array.isArray(parsed)) {
    candidates = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.value)) {
    candidates = parsed.value;
  } else if (isPlainObject(parsed)) {
    candidates = [parsed];
  } else {
    return {
      ok: false,
      error:
        "This file does not contain Conditional Access policies. Export them from Microsoft Graph or the Entra portal.",
    };
  }

  if (candidates.length === 0) {
    return { ok: false, error: "This file contains no policies." };
  }

  const seen = new Set<string>();
  const policies: Record<string, unknown>[] = [];
  const dropped = new Set<string>();
  let duplicateCount = 0;

  for (const candidate of candidates) {
    if (!looksLikePolicy(candidate)) {
      return {
        ok: false,
        error:
          "At least one entry is not a Conditional Access policy — every entry needs an id and a displayName.",
      };
    }
    const id = candidate.id as string;
    if (seen.has(id)) {
      // Exporting the same policy twice is common when files are
      // collected by hand; the second copy is not an error.
      duplicateCount += 1;
      continue;
    }
    seen.add(id);

    for (const key of uncomparedFields(candidate)) dropped.add(key);

    policies.push({
      id,
      displayName: candidate.displayName as string,
      policy: normalizeCaPolicy(candidate),
    });
  }

  return {
    ok: true,
    result: {
      snapshot: { capturedAt, policies },
      duplicateCount,
      droppedFields: [...dropped].sort(),
    },
  };
}
