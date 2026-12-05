import { useMemo } from "react";
import { useSettings } from "@/contexts/SettingsContext";
import { DEFAULT_GROUP_NAMING_CONVENTION } from "@/lib/naming";
import { DEFAULT_CA_NAMING_SCHEMA } from "@/lib/eam/caNaming";
import type { GroupNamingConvention } from "@/types/group";
import type { CaNamingSchema } from "@/types/caGovernance";

/**
 * The naming conventions actually in force.
 *
 * Settings stores null for "not customised" rather than a copy of the
 * shipped default, so every read has to apply the fallback. Doing that in
 * one place is the point of these hooks: a single forgotten `??` elsewhere
 * would silently validate a tenant against the wrong convention.
 *
 * The parsers themselves stay pure functions taking the convention as an
 * argument — `useSettings()` is a React hook and nothing in `src/lib/` may
 * depend on it.
 */
export function useGroupNamingConvention(): GroupNamingConvention {
  const { settings } = useSettings();
  const configured = settings.namingConventions.securityGroup;
  // Stable identity while the setting is untouched: this value feeds a
  // TanStack Query key, and a fresh object each render would refetch every
  // group list on every render.
  return useMemo(
    () => configured ?? DEFAULT_GROUP_NAMING_CONVENTION,
    [configured],
  );
}

/**
 * The admin-account UPN suffixes in force, or null while this instance's
 * settings are unread — never the shipped "_admin" seed, which would sort a
 * tenant's real admin accounts into "Cloud Member" (Unknown is never "none").
 */
export function useAdminAccountSuffixes(): string[] | null {
  const { settings, serverConfig } = useSettings();
  return serverConfig.status === "loaded" ? settings.namingConventions.adminAccount.suffixes : null;
}

export function useCaNamingSchema(): CaNamingSchema {
  const { settings } = useSettings();
  const configured = settings.namingConventions.conditionalAccess;
  return useMemo(() => configured ?? DEFAULT_CA_NAMING_SCHEMA, [configured]);
}
