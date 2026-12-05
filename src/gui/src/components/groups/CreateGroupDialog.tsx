import { useState, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import {
  GROUP_NAME_PREFIX_FULL,
  GROUP_NAME_SEPARATOR,
  buildGroupName,
  parseGroupName,
  rolesForFamily,
} from "@/lib/naming";
import { useGroupNamingConvention } from "@/hooks/useNamingConvention";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import type { CreateGroupPayload } from "@/types/group";

/** Sentinel for "no suffix" — Radix Select cannot hold an empty string value. */
const NO_SUFFIX = "__none__";

interface CreateGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (payload: CreateGroupPayload) => void;
  /** Current role-assignable group count in tenant (for 500-limit warning) */
  roleAssignableCount: number;
  isPending?: boolean;
}

/**
 * Dialog with a guided name builder for creating new managed security groups.
 *
 * Builds the name from family/scope/role selections and validates live. The
 * tier is shown but never chosen: it follows from the (family, role) pair, so
 * offering it as a control would invite a name whose tier badge contradicts
 * its role.
 */
export function CreateGroupDialog({
  open,
  onOpenChange,
  onConfirm,
  roleAssignableCount,
  isPending = false,
}: CreateGroupDialogProps) {
  const convention = useGroupNamingConvention();
  // Until the instance's settings are read, `convention` is the shipped
  // default, so a name it accepts may break the instance's own convention.
  const { configHold } = useSettings();
  const [family, setFamily] = useState(convention.families[0].token);
  const [scope, setScope] = useState("");
  const [roleName, setRoleName] = useState("");
  const [suffix, setSuffix] = useState(NO_SUFFIX);
  const [description, setDescription] = useState("");
  const [isRoleAssignable, setIsRoleAssignable] = useState(false);
  const [customRoleConfirmed, setCustomRoleConfirmed] = useState(false);

  // Fall back rather than assert: `family` is seeded once from the shipped
  // convention, and the configured one arrives a moment later from
  // /api/config. A customised convention without that token would otherwise
  // leave familyDef undefined, and this dialog is mounted unconditionally —
  // the throw would blank the whole Groups page, not just the dialog.
  const familyDef =
    convention.families.find((f) => f.token === family) ?? convention.families[0];
  const knownRoles = useMemo(() => rolesForFamily(family, convention), [family, convention]);

  const previewName = useMemo(
    () =>
      buildGroupName({
        family,
        scope,
        roleName: familyDef.hasRole ? roleName : undefined,
        suffix: familyDef.hasRole && suffix !== NO_SUFFIX ? suffix : undefined,
      }),
    [family, familyDef, scope, roleName, suffix],
  );

  const parsed = useMemo(
    () => parseGroupName(previewName, convention),
    [previewName, convention],
  );

  const errors = parsed.violations.filter((v) => v.severity === "error");
  const advisories = parsed.violations.filter((v) => v.severity === "advisory");

  /**
   * Enforcement, not decoration. Until this respected `parsed.valid` the
   * convention was advisory everywhere: the dialog rendered its complaints in
   * amber and then created the group anyway. Nothing downstream validates —
   * the backend never sees a group create, and Entra has no naming policy for
   * security groups — so this control is the only gate there is.
   *
   * An advisory (a role outside the reference table) is a deliberate
   * exception: custom roles are permitted, so it asks rather than blocks.
   */
  const canSubmit =
    parsed.valid &&
    description.trim().length > 0 &&
    (advisories.length === 0 || customRoleConfirmed);

  const handleSubmit = () => {
    const payload: CreateGroupPayload = {
      displayName: previewName,
      description: description.trim(),
      mailEnabled: false,
      mailNickname: previewName.replace(/[^a-z0-9-]/g, ""),
      securityEnabled: true,
      groupTypes: [],
    };
    if (isRoleAssignable) {
      payload.isAssignableToRole = true;
    }
    onConfirm(payload);
  };

  const nearLimit = roleAssignableCount >= 400;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Create Managed Group</DialogTitle>
          <DialogDescription>
            Build a group name following the naming convention. The name is
            constructed automatically from your selections.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Family</Label>
            <Select
              value={familyDef.token}
              onValueChange={(v) => {
                setFamily(v);
                setRoleName("");
                setCustomRoleConfirmed(false);
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {convention.families.map((f) => (
                  <SelectItem key={f.token} value={f.token}>
                    {f.label} — {GROUP_NAME_PREFIX_FULL}
                    {f.token}
                    {GROUP_NAME_SEPARATOR}…
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Scope</Label>
            <Input
              value={scope}
              onChange={(e) => setScope(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
              placeholder={
                familyDef.hasRole
                  ? "e.g. sub-app1-prod, mg-tenantroot, intranet"
                  : "e.g. admin, breakglass, workspacecreators"
              }
            />
            <p className="text-xs text-muted-foreground">
              Taken from the target system and normalised only formally — never
              abbreviated, or automation cannot reproduce the name.
            </p>
          </div>

          {familyDef.hasRole && (
            <>
              <div className="space-y-1.5">
                <Label>Role Name</Label>
                <Input
                  value={roleName}
                  onChange={(e) => {
                    setRoleName(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, ""));
                    setCustomRoleConfirmed(false);
                  }}
                  placeholder="single contiguous word, no hyphens"
                />
                {knownRoles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-xs text-muted-foreground">Reference table:</span>
                    {knownRoles.map((r) => (
                      <button
                        key={r.name}
                        type="button"
                        onClick={() => {
                          setRoleName(r.name);
                          setCustomRoleConfirmed(false);
                        }}
                        className="rounded border px-1.5 py-0.5 font-mono text-xs hover:bg-accent"
                      >
                        {r.name}
                        <span className="ml-1 text-muted-foreground">
                          {TIER_LABEL_SHORT[r.tier]}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label>Suffix (optional)</Label>
                <Select value={suffix} onValueChange={setSuffix}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SUFFIX}>None</SelectItem>
                    {convention.suffixes.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}

          <div className="flex items-center justify-between rounded-md border p-3">
            <div className="space-y-0.5">
              <Label>Role-assignable group</Label>
              <p className="text-xs text-muted-foreground">
                Then only its owners, a Privileged Role Administrator or a
                Global Administrator can change its members, and its members' and
                owners' credentials are protected. Grant it only where the naming
                convention asks for it (groups Conditional Access uses, groups holding
                Azure rights that control access or take over an identity at a management
                group, T0 assignment groups, the
                protection group grp-protect-adminaccounts, Fabric tenant-setting
                groups with their own risk; most of them without owners): 500 per
                tenant. Immutable after creation.
                {nearLimit && (
                  <span className="text-amber-600 dark:text-amber-400">
                    {" "}Warning: {roleAssignableCount}/500 quota used.
                  </span>
                )}
              </p>
            </div>
            <Switch checked={isRoleAssignable} onCheckedChange={setIsRoleAssignable} />
          </div>

          <div className="space-y-1.5">
            <Label>Description (required)</Label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Tier: T1 | Created: YYYY-MM-DD | Ticket: CHG-000123 | Membership: assigned | Nesting: disabled | Protection: none | Owner team: …"
              rows={3}
            />
          </div>

          <div className="rounded-md border bg-muted/30 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium">Preview</p>
              {parsed.tier && (
                <Badge className={`${TIER_BADGE[parsed.tier]} text-xs`}>
                  {TIER_LABEL_SHORT[parsed.tier]}
                </Badge>
              )}
            </div>
            <p className="font-mono text-sm">{previewName}</p>

            {errors.map((v, i) => (
              <p key={`e${i}`} className="text-xs text-destructive">
                {v.message}
              </p>
            ))}
            {advisories.map((v, i) => (
              <p key={`a${i}`} className="text-xs text-amber-600 dark:text-amber-400">
                {v.message}
              </p>
            ))}

            {errors.length === 0 && advisories.length > 0 && (
              <label className="flex items-start gap-2 pt-1 text-xs">
                <Checkbox
                  checked={customRoleConfirmed}
                  onCheckedChange={(c) => setCustomRoleConfirmed(c === true)}
                  className="mt-0.5"
                />
                <span>
                  This is an intentional custom role. The group will carry no
                  derived tier, so record it in the description.
                </span>
              </label>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Cancel
          </Button>
          <DisabledReason reason={configHold}>
            <Button onClick={handleSubmit} disabled={!canSubmit || isPending || configHold !== null}>
              {isPending ? "Creating…" : "Create Group"}
            </Button>
          </DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
