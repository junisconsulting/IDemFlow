/**
 * Credential projection for application objects and service principals.
 *
 * Pure: raw Graph credential arrays in, flat AppCredential rows out. Shared by
 * the App Registrations page and the Access Analyzer, which ask the same
 * question of the same three collections — anyone holding one of these
 * credentials IS the principal, so both views must classify expiry the same
 * way or one of them will under-report.
 *
 * Managed identities are deliberately NOT a caller: their certificates are
 * issued and rotated by Azure internally (90-day lifetime, renewed at 45) and
 * are not readable, so an expiry column for one would be a governance signal
 * that does not exist.
 */

import type { AppCredential } from "@/types/appRegistration";

/** Raw `keyCredentials` entry (certificates). */
export interface GraphKeyCredential {
  keyId: string;
  displayName?: string | null;
  startDateTime?: string | null;
  endDateTime: string;
}

/** Raw `passwordCredentials` entry (client secrets). */
export interface GraphPasswordCredential {
  keyId: string;
  displayName?: string | null;
  hint?: string | null;
  startDateTime?: string | null;
  endDateTime: string;
}

/** Raw `federatedIdentityCredentials` entry (workload identity federation). */
export interface GraphFederatedIdentityCredential {
  id: string;
  name: string;
  issuer: string;
  subject: string;
  audiences: string[];
}

/**
 * Classify a credential by its expiry date: "expiring" within `expiringDays`
 * (30 by default; the App Registrations filter's `credentials=expiring:<days>`
 * passes its own N, spec ui-refocus decision 28a).
 *
 * A missing `endDateTime` reads as "active", not "unknown": the only credential
 * kind that legitimately has none is a federated credential, which genuinely
 * never expires.
 */
export function credentialStatus(
  endDateTime: string | null | undefined,
  expiringDays = 30,
): AppCredential["status"] {
  if (!endDateTime) return "active";
  const now = new Date();
  const expiry = new Date(endDateTime);
  if (expiry < now) return "expired";
  const daysLeft = (expiry.getTime() - now.getTime()) / 86_400_000;
  if (daysLeft <= expiringDays) return "expiring";
  return "active";
}

/**
 * What external workload a federated credential lets in, from its subject.
 *
 * The subject is an opaque string the issuer asserts, but the two that matter
 * in practice have documented, stable shapes — and knowing that a credential is
 * an Azure DevOps service connection rather than "some federation" is the whole
 * point of showing it in a governance tool. Anything unrecognised returns null
 * so the raw subject is shown instead of a wrong guess.
 */
export function federatedSubjectLabel(subject: string): string | null {
  // Azure DevOps writes sc://{org}/{project}/{connection-name}.
  if (subject.startsWith("sc://")) {
    const [org, project, connection] = subject.slice(5).split("/");
    if (org && project && connection)
      return `Azure DevOps service connection "${connection}" in ${org}/${project}`;
    return "Azure DevOps service connection";
  }
  // GitHub Actions writes repo:{owner}/{repo}:{ref|environment|pull_request}.
  if (subject.startsWith("repo:")) {
    const repo = subject.slice(5).split(":")[0];
    return repo ? `GitHub Actions workflow in ${repo}` : "GitHub Actions workflow";
  }
  return null;
}

/** Build a flat list of AppCredential from raw Graph credential arrays. */
export function buildCredentials(
  keyCredentials: GraphKeyCredential[],
  passwordCredentials: GraphPasswordCredential[],
  federatedIdentityCredentials: GraphFederatedIdentityCredential[],
): AppCredential[] {
  const creds: AppCredential[] = [];

  for (const kc of keyCredentials ?? []) {
    creds.push({
      type: "Certificate",
      displayName: kc.displayName ?? null,
      keyId: kc.keyId,
      startDateTime: kc.startDateTime ?? null,
      expiryDateTime: kc.endDateTime ?? null,
      status: credentialStatus(kc.endDateTime),
    });
  }

  for (const pc of passwordCredentials ?? []) {
    creds.push({
      type: "Secret",
      displayName: pc.displayName ?? null,
      keyId: pc.keyId,
      startDateTime: pc.startDateTime ?? null,
      expiryDateTime: pc.endDateTime ?? null,
      status: credentialStatus(pc.endDateTime),
      hint: pc.hint ?? undefined,
    });
  }

  for (const fc of federatedIdentityCredentials ?? []) {
    creds.push({
      type: "FederatedIdentity",
      displayName: fc.name ?? null,
      keyId: fc.id,
      startDateTime: null,
      expiryDateTime: null,
      status: "active", // federated credentials don't expire
      issuer: fc.issuer,
      subject: fc.subject,
    });
  }

  return creds;
}
