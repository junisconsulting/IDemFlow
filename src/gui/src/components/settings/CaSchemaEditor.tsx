/**
 * Editor for the Conditional Access policy-name schema
 * (Settings → Governance → Naming Conventions).
 *
 * Instance-wide, not per tenant: several tenants of one organization share a
 * convention, and a per-tenant copy would let them drift apart without
 * anyone noticing. It also moves the schema behind the admin gate — the CA
 * governance route it used to live on is ungated.
 *
 * The control segment is the reason this editor is worth having at all. It
 * is what lets IDemFlow check that a policy called `…-ReqMFA` actually
 * carries grant controls, which is the difference between a cosmetic naming
 * check and a security one. It is edited as two plain chip lists — grant
 * values and session values — and recombined on save, so the whole editor
 * needs no object-list widget for its one object-shaped field.
 */

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NamingConventionInput } from "@/components/settings/NamingConventionInput";
import { ConventionSection } from "@/components/settings/ConventionSection";
import { DEFAULT_CA_NAMING_SCHEMA } from "@/lib/eam/caNaming";
import type {
  CaNamingEnumValue,
  CaNamingSchema,
  CaNamingSegment,
} from "@/types/caGovernance";

const SEGMENT_VALUE_RE = /^[A-Za-z0-9]+$/;

function validateSegmentValue(token: string): string | null {
  return SEGMENT_VALUE_RE.test(token)
    ? null
    : "Letters and digits only — the separator may not appear inside a value.";
}

/** The literal of an allowlist entry, whichever form it uses. */
function valueOf(entry: CaNamingEnumValue): string {
  return typeof entry === "string" ? entry : entry.value;
}

/** Control values of one kind, as plain strings for the chip input. */
function controlValues(segment: CaNamingSegment, kind: "grant" | "session"): string[] {
  return (segment.values ?? [])
    .filter((v) => typeof v !== "string" && v.implies === kind)
    .map(valueOf);
}

/** `<Number>-<Audience>-…`, the same rendering the drift finding shows. */
function describeSchema(schema: CaNamingSchema): string {
  return schema.segments.map((s) => `<${s.name}>`).join(schema.separator);
}

/** Everything wrong with the draft. Mirrors naming-config.cjs server-side. */
export function validateCaSchema(s: CaNamingSchema): string[] {
  const errors: string[] = [];
  if (s.segments.length === 0) errors.push("At least one segment is required.");

  let controls = 0;
  for (const seg of s.segments) {
    if (seg.name.trim() === "") errors.push("Every segment needs a name.");
    if (seg.role === "control") controls += 1;
    if (seg.kind === "regex") {
      if (!seg.pattern) {
        errors.push(`Segment "${seg.name}" needs a pattern.`);
      } else {
        try {
          // Anchored exactly as the parser anchors it.
          new RegExp(`^(?:${seg.pattern})$`);
        } catch {
          errors.push(`Segment "${seg.name}": that is not a valid regular expression.`);
        }
      }
    } else if ((seg.values ?? []).length === 0) {
      errors.push(`Segment "${seg.name}" needs at least one allowed value.`);
    }
  }
  if (controls > 1) {
    errors.push("Only one segment can be the control axis.");
  }
  return errors;
}

interface Props {
  value: CaNamingSchema | null;
  onChange: (next: CaNamingSchema | null) => void;
}

export function CaSchemaEditor({ value, onChange }: Props) {
  const isCustomised = value !== null;
  const s = value ?? DEFAULT_CA_NAMING_SCHEMA;
  const errors = isCustomised ? validateCaSchema(s) : [];

  const patchSegment = (index: number, next: Partial<CaNamingSegment>) => {
    const segments = [...s.segments];
    segments[index] = { ...segments[index], ...next };
    onChange({ ...s, segments });
  };

  /** Rebuild the control segment's values from the two chip lists. */
  const setControlValues = (
    index: number,
    grant: string[],
    session: string[],
  ) => {
    const values: CaNamingEnumValue[] = [
      ...grant.map((value) => ({ value, implies: "grant" as const })),
      ...session.map((value) => ({ value, implies: "session" as const })),
    ];
    patchSegment(index, { values });
  };

  return (
    <ConventionSection
      title="Conditional Access Policy Names"
      description="Positional schema, checked against the policies an admin imports. IDemFlow never writes Conditional Access policies — it reports drift, including names that promise a control the policy does not carry."
      isCustomised={isCustomised}
      onReset={() => onChange(null)}
      onCustomise={() => onChange(structuredClone(DEFAULT_CA_NAMING_SCHEMA))}
      errors={errors}
    >
      <div className="rounded-md border bg-muted/30 p-3">
        <div className="text-xs text-muted-foreground">Policy names must look like:</div>
        <code className="font-mono text-sm break-all">{describeSchema(s)}</code>
      </div>

      {isCustomised && (
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Segments are matched by position, so their order here is the order
            in the name. There is no reordering — to move one, delete it and
            add it again in the right place.
          </p>

          {s.segments.map((seg, i) => {
            const grant = controlValues(seg, "grant");
            const session = controlValues(seg, "session");
            const plainValues = (seg.values ?? []).map(valueOf);

            return (
              <div key={i} className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <span className="w-5 shrink-0 text-xs text-muted-foreground">{i + 1}.</span>
                  <Input
                    value={seg.name}
                    onChange={(e) => patchSegment(i, { name: e.target.value })}
                    placeholder="Segment name"
                    className="h-8 w-44 text-xs"
                  />
                  <Select
                    value={seg.kind}
                    onValueChange={(kind) =>
                      patchSegment(i, {
                        kind: kind as CaNamingSegment["kind"],
                        // Switching kind leaves the other field stale and the
                        // shape check would reject it, so clear it here. The
                        // control role only exists on an enum, so it clears
                        // too — the checkbox above puts it back.
                        ...(kind === "enum"
                          ? { pattern: undefined, values: seg.values ?? [] }
                          : { values: undefined, pattern: seg.pattern ?? "" }),
                        ...(kind === "regex" ? { role: undefined } : {}),
                      })
                    }
                  >
                    <SelectTrigger className="h-8 w-32 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="enum">Allowlist</SelectItem>
                      <SelectItem value="regex">Pattern</SelectItem>
                    </SelectContent>
                  </Select>
                  {seg.kind === "enum" && (
                    <label className="flex shrink-0 items-center gap-1.5 text-xs">
                      <Checkbox
                        checked={seg.role === "control"}
                        disabled={
                          seg.role !== "control" &&
                          s.segments.some((o) => o.role === "control")
                        }
                        onCheckedChange={(v) =>
                          patchSegment(i, { role: v === true ? "control" : undefined })
                        }
                      />
                      control axis
                    </label>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ml-auto h-8 w-8 shrink-0"
                    onClick={() =>
                      onChange({ ...s, segments: s.segments.filter((_, j) => j !== i) })
                    }
                    aria-label={`Remove segment ${seg.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>

                {seg.kind === "regex" ? (
                  <div className="space-y-1">
                    <Input
                      value={seg.pattern ?? ""}
                      onChange={(e) => patchSegment(i, { pattern: e.target.value })}
                      placeholder="e.g. CA\d{3}"
                      className="h-8 font-mono text-xs"
                    />
                    <p className="text-xs text-muted-foreground">
                      Anchored automatically — do not add <code>^</code> or{" "}
                      <code>$</code>.
                    </p>
                  </div>
                ) : seg.role === "control" ? (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Grant controls</Label>
                      <NamingConventionInput
                        value={grant}
                        onChange={(next) => setControlValues(i, next, session)}
                        validate={validateSegmentValue}
                        placeholder="e.g. ReqMFA"
                        ariaLabel="Grant control values"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Session controls</Label>
                      <NamingConventionInput
                        value={session}
                        onChange={(next) => setControlValues(i, grant, next)}
                        validate={validateSegmentValue}
                        placeholder="e.g. CAE"
                        ariaLabel="Session control values"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      A policy named with a grant value must carry grant
                      controls and no session controls, and the other way
                      round. Remove the control axis to opt out of that check.
                    </p>
                  </div>
                ) : (
                  <NamingConventionInput
                    value={plainValues}
                    onChange={(next) => patchSegment(i, { values: next })}
                    validate={validateSegmentValue}
                    placeholder="Type a value and press Enter"
                    ariaLabel={`Allowed values for ${seg.name}`}
                  />
                )}
              </div>
            );
          })}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onChange({
                ...s,
                segments: [...s.segments, { name: "", kind: "enum", values: [] }],
              })
            }
          >
            <Plus className="mr-1.5 h-3 w-3" />
            Add segment
          </Button>

        </div>
      )}
    </ConventionSection>
  );
}
