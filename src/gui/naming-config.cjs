/**
 * Shape validation for the two configurable naming conventions.
 *
 * Its own module so the checks can be unit-tested without requiring
 * server.cjs, which starts a listener on import — the same reason
 * auth-gate.cjs lives apart.
 *
 * Shape only. Which families or role names are *sensible* is a judgement
 * this file has no business making; that lives in the shipped defaults
 * (src/lib/naming.ts and src/lib/eam/caNaming.ts). What it must prevent is
 * a structurally broken convention reaching a parser, because there it
 * would not fail loudly — it would mark every group, or every Conditional
 * Access policy, in the tenant as a naming violation.
 *
 * `null` is a valid value throughout and means "use the shipped
 * recommendation". Storing null rather than a copy of the default keeps a
 * tenant that never customised on the current recommendation instead of
 * freezing it at whatever shipped the day they first opened Settings.
 */

const NAMING_TOKEN_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NAMING_WORD_RE = /^[a-z0-9]{1,32}$/;
const TIERS = ["t0", "t1", "t2"];

/** Validate a security-group naming convention. Null when valid. */
function validateGroupNamingConvention(c) {
  if (c === null || c === undefined) return null;
  if (typeof c !== "object") return "securityGroup must be an object or null.";

  // No prefix or separator here: both are product constants in
  // src/lib/naming.ts. They used to be accepted as config, which let a
  // scripted PUT set a separator the family tokens are not composed with and
  // render every group name in the tenant unparseable.
  if (!Array.isArray(c.families) || c.families.length === 0) {
    return "securityGroup.families must be a non-empty array.";
  }

  const tokens = new Set();
  for (const f of c.families) {
    if (!f || typeof f !== "object") return "Each family must be an object.";
    if (typeof f.token !== "string" || !NAMING_TOKEN_RE.test(f.token)) {
      return `Invalid family token "${f && f.token}". Lowercase letters, digits and hyphens only.`;
    }
    if (tokens.has(f.token)) return `Duplicate family token "${f.token}".`;
    tokens.add(f.token);
    if (typeof f.label !== "string" || f.label.trim() === "") {
      return `Family "${f.token}" needs a label.`;
    }
    if (typeof f.hasRole !== "boolean") {
      return `Family "${f.token}" needs hasRole to be a boolean.`;
    }
    if (
      !Number.isInteger(f.minScopeSegments) ||
      f.minScopeSegments < 0 ||
      f.minScopeSegments > 8
    ) {
      return `Family "${f.token}" needs minScopeSegments between 0 and 8.`;
    }
  }

  if (!Array.isArray(c.suffixes)) return "securityGroup.suffixes must be an array.";
  for (const s of c.suffixes) {
    if (typeof s !== "string" || !NAMING_WORD_RE.test(s)) {
      return `Invalid suffix "${s}". A single lowercase word, 1-32 characters.`;
    }
  }

  if (!Array.isArray(c.roles)) return "securityGroup.roles must be an array.";
  for (const r of c.roles) {
    if (!r || typeof r !== "object") return "Each role must be an object.";
    if (typeof r.name !== "string" || !NAMING_WORD_RE.test(r.name)) {
      return `Invalid role name "${r && r.name}". A single lowercase word with no hyphens.`;
    }
    if (!tokens.has(r.family)) {
      return `Role "${r.name}" references unknown family "${r.family}".`;
    }
    if (!TIERS.includes(r.tier)) {
      return `Role "${r.name}" has tier "${r.tier}"; expected t0, t1 or t2.`;
    }
  }

  return null;
}

/** Validate a Conditional Access policy-name schema. Null when valid. */
function validateCaNamingSchema(s) {
  if (s === null || s === undefined) return null;
  if (typeof s !== "object") return "conditionalAccess must be an object or null.";
  if (typeof s.separator !== "string" || s.separator.length !== 1) {
    return "conditionalAccess.separator must be a single character.";
  }
  if (!Array.isArray(s.segments) || s.segments.length === 0) {
    return "conditionalAccess.segments must be a non-empty array.";
  }

  let controlSegments = 0;
  for (const seg of s.segments) {
    if (!seg || typeof seg !== "object") return "Each segment must be an object.";
    if (typeof seg.name !== "string" || seg.name.trim() === "") {
      return "Each segment needs a name.";
    }
    if (seg.kind !== "enum" && seg.kind !== "regex") {
      return `Segment "${seg.name}" must have kind "enum" or "regex".`;
    }
    if (seg.kind === "regex") {
      if (typeof seg.pattern !== "string" || seg.pattern === "") {
        return `Segment "${seg.name}" needs a pattern.`;
      }
      try {
        // Anchored exactly as the parser anchors it, so a pattern that only
        // breaks under anchoring is caught here rather than at verify time.
        new RegExp(`^(?:${seg.pattern})$`);
      } catch {
        return `Segment "${seg.name}" has a pattern that is not a valid regular expression.`;
      }
    } else {
      if (!Array.isArray(seg.values) || seg.values.length === 0) {
        return `Segment "${seg.name}" needs a non-empty values list.`;
      }
      for (const v of seg.values) {
        if (typeof v === "string") continue;
        if (!v || typeof v !== "object" || typeof v.value !== "string") {
          return `Segment "${seg.name}" has a malformed value entry.`;
        }
        if (v.implies !== undefined && v.implies !== "grant" && v.implies !== "session") {
          return `Segment "${seg.name}": implies must be "grant" or "session".`;
        }
      }
    }
    if (seg.role === "control") {
      controlSegments += 1;
      if (seg.kind !== "enum") {
        return `The control segment "${seg.name}" must be an enum.`;
      }
    } else if (seg.role !== undefined) {
      return `Segment "${seg.name}" has an unknown role "${seg.role}".`;
    }
  }
  if (controlSegments > 1) {
    return 'At most one segment may carry role: "control".';
  }

  return null;
}

/**
 * The read path: hand back the value only if it is structurally sound,
 * otherwise null. This is what makes a hand-edited config file degrade to
 * the shipped recommendation instead of flooding the UI with findings.
 */
function sanitizeGroupConvention(value) {
  return validateGroupNamingConvention(value) === null ? (value ?? null) : null;
}

function sanitizeCaSchema(value) {
  return validateCaNamingSchema(value) === null ? (value ?? null) : null;
}

module.exports = {
  validateGroupNamingConvention,
  validateCaNamingSchema,
  sanitizeGroupConvention,
  sanitizeCaSchema,
};
