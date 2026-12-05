/**
 * Editor for the security-group naming convention
 * (Settings → Governance → Naming Conventions).
 *
 * Two things are shown but not editable, and the card says why rather than
 * hiding them: the `grp-` prefix carries the Graph `$filter` behind T0
 * Protection's naming check, so changing it would make that check find no
 * groups and list nothing; and the tier values are the T0–T2 scale, not a
 * naming choice — `parsed.tier` drives the delete-confirmation
 * warning level.
 *
 * `null` means "follow the shipped recommendation", and that is deliberately
 * the resting state: a stored copy of the default would freeze this tenant at
 * whatever shipped the day someone first opened the page.
 */

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NamingConventionInput } from "@/components/settings/NamingConventionInput";
import { ConventionSection } from "@/components/settings/ConventionSection";
import {
  DEFAULT_GROUP_NAMING_CONVENTION,
  GROUP_NAME_PREFIX_FULL,
  GROUP_NAME_SEPARATOR,
} from "@/lib/naming";
import { TIER_LABEL_SHORT } from "@/lib/tiers";
import type { Tier } from "@/lib/tiers";
import type { GroupNamingConvention } from "@/types/group";

const TOKEN_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const WORD_RE = /^[a-z0-9]{1,32}$/;

function validateSuffix(token: string): string | null {
  return WORD_RE.test(token)
    ? null
    : "A single lowercase word without hyphens (1-32 characters).";
}

/**
 * Every problem with the draft, in the order an admin would fix them.
 * Mirrors naming-config.cjs, which enforces the same rules server-side so a
 * scripted PUT cannot poison the config.
 */
export function validateGroupConvention(c: GroupNamingConvention): string[] {
  const errors: string[] = [];
  if (c.families.length === 0) errors.push("At least one family is required.");

  const seen = new Set<string>();
  for (const f of c.families) {
    if (!TOKEN_RE.test(f.token)) {
      errors.push(`Family token "${f.token}" must be lowercase words joined by hyphens.`);
    }
    if (seen.has(f.token)) errors.push(`Family token "${f.token}" is used twice.`);
    seen.add(f.token);
    if (f.label.trim() === "") errors.push(`Family "${f.token}" needs a label.`);
  }
  for (const s of c.suffixes) {
    if (!WORD_RE.test(s)) errors.push(`Suffix "${s}" must be a single lowercase word.`);
  }
  for (const r of c.roles) {
    if (!WORD_RE.test(r.name)) {
      errors.push(`Role "${r.name}" must be one contiguous lowercase word.`);
    }
    if (!seen.has(r.family)) {
      errors.push(`Role "${r.name}" points at family "${r.family}", which does not exist.`);
    }
  }
  return errors;
}

interface Props {
  value: GroupNamingConvention | null;
  onChange: (next: GroupNamingConvention | null) => void;
}

export function GroupConventionEditor({ value, onChange }: Props) {
  const isCustomised = value !== null;
  const c = value ?? DEFAULT_GROUP_NAMING_CONVENTION;
  const errors = isCustomised ? validateGroupConvention(c) : [];

  const patch = (next: Partial<GroupNamingConvention>) => onChange({ ...c, ...next });

  return (
    <ConventionSection
      title="Security Group Names"
      description={
        <>
          Schema{" "}
          <code className="font-mono">
            {GROUP_NAME_PREFIX_FULL}
            {"{family}"}
            {GROUP_NAME_SEPARATOR}
            {"{scope}"}
            {GROUP_NAME_SEPARATOR}
            {"{role}"}
          </code>
          . Families decide the grammar: workload families carry a trailing
          role name, purpose families such as <code>persona</code> do not.
        </>
      }
      isCustomised={isCustomised}
      onReset={() => onChange(null)}
      onCustomise={() => onChange(structuredClone(DEFAULT_GROUP_NAMING_CONVENTION))}
      errors={errors}
    >
      {!isCustomised && (
        <div className="rounded-md border bg-muted/30 p-3 text-xs">
          <p className="mb-2 text-muted-foreground">
            Following the shipped recommendation — improvements to it reach
            this instance automatically. Customising stores a copy, which does
            not.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {c.families.map((f) => (
              <code key={f.token} className="rounded border px-1.5 py-0.5 font-mono">
                {GROUP_NAME_PREFIX_FULL}
                {f.token}
              </code>
            ))}
          </div>
        </div>
      )}

      {isCustomised && (
        <div className="space-y-4">
          <div className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Fixed by the product:</span>{" "}
            prefix <code className="font-mono">{GROUP_NAME_PREFIX_FULL}</code> and the tiers{" "}
            <code className="font-mono">t0/t1/t2</code>. The prefix is the Graph
            filter T0 Protection finds T0 groups by name with — changing it would
            make it find no groups and list nothing. The tiers are the T0–T2
            scale and drive the delete-confirmation warning.
          </div>

          {/* Families */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">Families</Label>
            <div className="space-y-1.5">
              {c.families.map((f, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    value={f.token}
                    onChange={(e) => {
                      const families = [...c.families];
                      families[i] = { ...f, token: e.target.value.toLowerCase() };
                      patch({ families });
                    }}
                    placeholder="token"
                    className="h-8 w-40 font-mono text-xs"
                  />
                  <Input
                    value={f.label}
                    onChange={(e) => {
                      const families = [...c.families];
                      families[i] = { ...f, label: e.target.value };
                      patch({ families });
                    }}
                    placeholder="label"
                    className="h-8 flex-1 text-xs"
                  />
                  <label className="flex shrink-0 items-center gap-1.5 text-xs">
                    <Checkbox
                      checked={f.hasRole}
                      onCheckedChange={(v) => {
                        const families = [...c.families];
                        families[i] = { ...f, hasRole: v === true };
                        patch({ families });
                      }}
                    />
                    has role
                  </label>
                  <Input
                    type="number"
                    min={0}
                    max={8}
                    value={f.minScopeSegments}
                    onChange={(e) => {
                      const families = [...c.families];
                      families[i] = {
                        ...f,
                        minScopeSegments: Math.max(
                          0,
                          Math.min(8, Number(e.target.value) || 0),
                        ),
                      };
                      patch({ families });
                    }}
                    className="h-8 w-16 text-xs"
                    aria-label={`Minimum scope segments for ${f.token}`}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() =>
                      patch({
                        families: c.families.filter((_, j) => j !== i),
                        // Roles pointing at a removed family would be dead
                        // config that silently costs the tier, so they go too.
                        roles: c.roles.filter((r) => r.family !== f.token),
                      })
                    }
                    aria-label={`Remove family ${f.token}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                patch({
                  families: [
                    ...c.families,
                    { token: "", label: "", hasRole: true, minScopeSegments: 1 },
                  ],
                })
              }
            >
              <Plus className="mr-1.5 h-3 w-3" />
              Add family
            </Button>
          </div>

          {/* Suffixes */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">Suffixes</Label>
            <p className="text-xs text-muted-foreground">
              Removing one re-interprets existing names: the suffix is
              identified by membership in this list, so a name ending in a
              token that is no longer here is reported rather than re-parsed.
            </p>
            <NamingConventionInput
              value={c.suffixes}
              onChange={(suffixes) => patch({ suffixes })}
              validate={validateSuffix}
              placeholder="Type a suffix and press Enter (e.g. readonly)"
              ariaLabel="Group name suffixes"
            />
          </div>

          {/* Roles */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">Role reference table</Label>
            <p className="text-xs text-muted-foreground">
              The tier is keyed on the pair, not the role name:{" "}
              <code className="font-mono">owner</code> is T0 on an Azure scope
              and T1 on a SharePoint site. A role missing here is still allowed
              — it is reported as a custom role and carries no tier.
            </p>
            <div className="space-y-1.5">
              {c.roles.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    value={r.name}
                    onChange={(e) => {
                      const roles = [...c.roles];
                      roles[i] = {
                        ...r,
                        name: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, ""),
                      };
                      patch({ roles });
                    }}
                    placeholder="rolename"
                    className="h-8 w-44 font-mono text-xs"
                  />
                  <Select
                    value={r.family}
                    onValueChange={(family) => {
                      const roles = [...c.roles];
                      roles[i] = { ...r, family };
                      patch({ roles });
                    }}
                  >
                    <SelectTrigger className="h-8 w-44 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {c.families
                        .filter((f) => f.hasRole && f.token !== "")
                        .map((f) => (
                          <SelectItem key={f.token} value={f.token}>
                            {f.token}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={r.tier}
                    onValueChange={(tier) => {
                      const roles = [...c.roles];
                      roles[i] = { ...r, tier: tier as Tier };
                      patch({ roles });
                    }}
                  >
                    <SelectTrigger className="h-8 w-28 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["t0", "t1", "t2"] as Tier[]).map((t) => (
                        <SelectItem key={t} value={t}>
                          {TIER_LABEL_SHORT[t]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() => patch({ roles: c.roles.filter((_, j) => j !== i) })}
                    aria-label={`Remove role ${r.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={c.families.filter((f) => f.hasRole).length === 0}
              onClick={() =>
                patch({
                  roles: [
                    ...c.roles,
                    {
                      name: "",
                      family: c.families.find((f) => f.hasRole)?.token ?? "",
                      tier: "t2" as Tier,
                    },
                  ],
                })
              }
            >
              <Plus className="mr-1.5 h-3 w-3" />
              Add role
            </Button>
          </div>

        </div>
      )}
    </ConventionSection>
  );
}
