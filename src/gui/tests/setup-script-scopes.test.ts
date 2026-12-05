/**
 * Drift guard between the app's permission catalog and the setup script.
 *
 * `ALL_PERMISSION_SCOPES` (authConfig.ts) is what the app tells the admin it needs
 * and what Settings → About renders. `scripts/Initialize-IdemFlowApp.ps1` is what
 * actually lands on the app registration in a freshly set-up tenant. Two lists,
 * one contract — and the failure mode when they drift is silent: a page that needs
 * the missing permission reports "nothing found" rather than an auth error, which
 * is the single most confusing way this tool can break.
 *
 * So: every catalog scope must be in the script, and the script must not ask for
 * anything the app does not use.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ALL_PERMISSION_SCOPES, SELF_SERVICE_SCOPES } from "../src/config/authConfig";

const SCRIPT_PATH = fileURLToPath(
  new URL("../../../scripts/Initialize-IdemFlowApp.ps1", import.meta.url),
);

/**
 * The base sign-in scope. Deliberately absent from ALL_PERMISSION_SCOPES — that
 * list documents what IDemFlow requests beyond signing in — but the app
 * registration needs it, and adminApi.ts acquires the ID token with it.
 */
const BASE_SIGN_IN_SCOPES = ["User.Read"];

/**
 * The catalog spells the non-Graph scopes as full resource URIs (that is what MSAL
 * has to request); an app registration carries the bare scope name under its
 * resource. Compare the bare names.
 */
function bareName(scope: string): string {
  return scope.startsWith("https://") ? scope.slice(scope.lastIndexOf("/") + 1) : scope;
}

/**
 * Every scope name declared in the script's per-resource `Scopes = @( … )` blocks.
 * Anchored at the line start: `$signInScopes = @(…)` (what Connect-MgGraph asks for)
 * is no part of the app's permission list and must not satisfy this guard.
 */
function scopesDeclaredInScript(): string[] {
  const script = readFileSync(SCRIPT_PATH, "utf-8");
  const blocks = script.matchAll(/^\s*Scopes\s*=\s*@\(([^)]*)\)/gms);
  return [...blocks].flatMap((block) =>
    [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]),
  );
}

describe("Initialize-IdemFlowApp.ps1 permission list", () => {
  const inScript = new Set(scopesDeclaredInScript());
  const inCatalog = new Set(ALL_PERMISSION_SCOPES.map((p) => bareName(p.scope)));

  it("declares every permission the app asks for", () => {
    const missing = [...inCatalog].filter((s) => !inScript.has(s));
    expect(missing, "scopes in authConfig.ts but not in the setup script").toEqual([]);
  });

  it("asks for nothing the app does not use", () => {
    const extra = [...inScript].filter(
      (s) => !inCatalog.has(s) && !BASE_SIGN_IN_SCOPES.includes(s),
    );
    expect(extra, "scopes in the setup script but not in authConfig.ts").toEqual([]);
  });

  it("found a non-trivial list at all", () => {
    // Guards the regexes above: a rename in the script that broke the parse would
    // otherwise make both assertions above pass against an empty set.
    expect(inScript.size).toBeGreaterThan(30);
  });
});

describe("Initialize-IdemFlowApp.ps1 Self-Service permission list", () => {
  it("is exactly SELF_SERVICE_SCOPES", () => {
    // Every user and guest gets a token with these, so a scope the script adds
    // beyond what the self-service pages ask for is a silent widening.
    const block = readFileSync(SCRIPT_PATH, "utf-8").match(/\$SELF_SERVICE_SCOPES\s*=\s*@\(([^)]*)\)/);
    const inScript = [...(block?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(inScript.sort()).toEqual([...SELF_SERVICE_SCOPES].sort());
  });
});
