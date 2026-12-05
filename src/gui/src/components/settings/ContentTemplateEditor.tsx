/**
 * ContentTemplateEditor — the form editor for the standardized
 * notification content model.
 *
 * Replaces the old free-form block editor. Admins edit a FIXED set of
 * typed fields (the 8 content slots); they cannot add, remove or reorder
 * structure. That is the deliberate "hard standardization": every
 * notification mail has the same shape, the layout is rendered centrally.
 */

import type { ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type {
  NotificationContent,
  ContentCta,
  ContentSeverity,
  ContentFact,
} from "@/types/notificationContent";
import type { TemplateVariable } from "@/types/notificationTemplate";

const SEVERITIES: ContentSeverity[] = ["warning", "critical", "danger", "info"];

/** Badge/callout swatch colours — match the backend layout renderer. */
const SEVERITY_SWATCH: Record<ContentSeverity, string> = {
  warning: "#b45309",
  critical: "#b91c1c",
  danger: "#dc2626",
  info: "#4f46e5",
};

/**
 * One optional call-to-action button: a switch that creates/clears it, plus
 * label + URL inputs. Both button slots render identically, so they share
 * this instead of duplicating the same 27 lines twice.
 */
function CtaFields({
  slot,
  label,
  urlHint,
  value,
  onChange,
}: {
  slot: string;
  label: string;
  urlHint: string;
  value: ContentCta | null;
  onChange: (cta: ContentCta | null) => void;
}) {
  return (
    <>
      <div className="flex items-center gap-2">
        <Switch
          checked={!!value}
          onCheckedChange={(on) => onChange(on ? { label: "", href: "" } : null)}
        />
        <span className="text-sm text-muted-foreground">{label}</span>
      </div>
      {value && (
        <div className="flex gap-2">
          <Input
            className="w-1/2"
            aria-label={`${label} label`}
            placeholder="Button label"
            value={value.label}
            onChange={(e) => onChange({ ...value, label: e.target.value })}
          />
          <Input
            className="flex-1"
            aria-label={`${label} URL`}
            id={`content-action-${slot}-href`}
            placeholder={urlHint}
            value={value.href}
            onChange={(e) => onChange({ ...value, href: e.target.value })}
          />
        </div>
      )}
    </>
  );
}

/** Severity picker — four colour-swatched buttons. */
function SeverityPicker({
  value,
  onChange,
}: {
  value: ContentSeverity;
  onChange: (s: ContentSeverity) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {SEVERITIES.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onChange(s)}
          className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-all ${
            value === s
              ? "bg-muted ring-2 ring-primary ring-offset-2"
              : "border hover:bg-muted"
          }`}
        >
          <span
            className="h-3.5 w-3.5 rounded"
            style={{ backgroundColor: SEVERITY_SWATCH[s] }}
          />
          <span className="capitalize">{s}</span>
        </button>
      ))}
    </div>
  );
}

/** A labelled form section card. */
function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div>
        <h4 className="text-sm font-semibold">{title}</h4>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export interface ContentTemplateEditorProps {
  content: NotificationContent;
  variables: TemplateVariable[];
  onChange: (content: NotificationContent) => void;
  /**
   * Only the frame is editable — greeting, category and context. For a mail
   * whose badge, title, summary, facts and action IDemFlow sets per event
   * (Permission Watch); showing those fields would edit nothing.
   */
  frameOnly?: boolean;
}

export function ContentTemplateEditor({
  content,
  variables,
  onChange,
  frameOnly = false,
}: ContentTemplateEditorProps) {
  /** Shallow-merge a patch into the content object. */
  const set = (patch: Partial<NotificationContent>) =>
    onChange({ ...content, ...patch });

  // ── Facts table helpers ───────────────────────────────────────────
  const setFact = (index: number, patch: Partial<ContentFact>) =>
    set({
      facts: content.facts.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    });
  const addFact = () =>
    set({ facts: [...content.facts, { label: "", value: "" }] });
  const removeFact = (index: number) =>
    set({ facts: content.facts.filter((_, i) => i !== index) });

  return (
    <div className="space-y-4">
      {/* ── 1. Header ─────────────────────────────────────────────── */}
      <Section
        title="Header"
        hint={
          frameOnly
            ? undefined
            : "Status badge, title and category. The title always renders in the brand colour; the badge carries the criticality."
        }
      >
        {!frameOnly && (
          <>
            <div className="grid gap-2">
              <Label>Status badge</Label>
              <SeverityPicker
                value={content.badge.severity}
                onChange={(severity) =>
                  set({ badge: { ...content.badge, severity } })
                }
              />
              <Input
                value={content.badge.label}
                placeholder="e.g. Action required"
                onChange={(e) =>
                  set({ badge: { ...content.badge, label: e.target.value } })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="content-title">Title</Label>
              <Input
                id="content-title"
                value={content.title}
                onChange={(e) => set({ title: e.target.value })}
              />
            </div>
          </>
        )}
        <div className="grid gap-2">
          <Label htmlFor="content-category">Category (subtitle)</Label>
          <Input
            id="content-category"
            value={content.category}
            onChange={(e) => set({ category: e.target.value })}
            placeholder="e.g. Entra ID Device Lifecycle Management"
          />
        </div>
      </Section>

      {/* ── 2 + 3. Opening ────────────────────────────────────────── */}
      <Section
        title="Opening"
        hint={
          frameOnly
            ? undefined
            : "Greeting plus a one- to two-sentence summary: what happened, to which object, and the one-line why."
        }
      >
        <div className="grid gap-2">
          <Label htmlFor="content-greeting">Greeting</Label>
          <Input
            id="content-greeting"
            value={content.greeting}
            onChange={(e) => set({ greeting: e.target.value })}
            placeholder="e.g. Hello {{ownerName}},"
          />
        </div>
        {!frameOnly && (
          <div className="grid gap-2">
            <Label htmlFor="content-summary">Summary</Label>
            <Textarea
              id="content-summary"
              value={content.summary}
              onChange={(e) => set({ summary: e.target.value })}
            />
          </div>
        )}
      </Section>

      {!frameOnly && (
        <>
          {/* ── 4. Facts table ────────────────────────────────────────── */}
          <Section
            title="Facts table"
            hint="Identifies the affected object — name, IDs, key dates and status."
          >
            <div className="space-y-2">
              {content.facts.map((fact, i) => (
                <div key={i} className="flex gap-2">
                  <Input
                    className="w-1/3"
                    placeholder="Label"
                    value={fact.label}
                    onChange={(e) => setFact(i, { label: e.target.value })}
                  />
                  <Input
                    className="flex-1"
                    placeholder="Value"
                    value={fact.value}
                    onChange={(e) => setFact(i, { value: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeFact(i)}
                    aria-label="Remove row"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={addFact}>
                <Plus className="h-4 w-4" /> Add row
              </Button>
            </div>
          </Section>

          {/* ── 5. Key message (optional) ─────────────────────────────── */}
          <Section
            title="Key message"
            hint="Optional callout for the one unmissable thing — a deadline, grace period or consequence."
          >
            <div className="flex items-center gap-2">
              <Switch
                checked={!!content.keyMessage}
                onCheckedChange={(on) =>
                  set({
                    keyMessage: on
                      ? { severity: "warning", title: "", text: "" }
                      : null,
                  })
                }
              />
              <span className="text-sm text-muted-foreground">
                {content.keyMessage ? "Shown" : "Hidden"}
              </span>
            </div>
            {content.keyMessage && (
              <div className="space-y-2">
                <SeverityPicker
                  value={content.keyMessage.severity}
                  onChange={(severity) =>
                    set({ keyMessage: { ...content.keyMessage!, severity } })
                  }
                />
                <Input
                  placeholder="Callout title"
                  value={content.keyMessage.title}
                  onChange={(e) =>
                    set({
                      keyMessage: { ...content.keyMessage!, title: e.target.value },
                    })
                  }
                />
                <Textarea
                  placeholder="Callout text"
                  value={content.keyMessage.text}
                  onChange={(e) =>
                    set({
                      keyMessage: { ...content.keyMessage!, text: e.target.value },
                    })
                  }
                />
              </div>
            )}
          </Section>

          {/* ── 6. Action ─────────────────────────────────────────────── */}
          <Section
            title="Action"
            hint="The single 'what you need to do' block, plus up to two buttons. Both render in one row — put the action you want taken first into the primary button."
          >
            <div className="grid gap-2">
              <Label htmlFor="content-action-heading">Heading</Label>
              <Input
                id="content-action-heading"
                value={content.action.heading}
                onChange={(e) =>
                  set({ action: { ...content.action, heading: e.target.value } })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="content-action-body">Body</Label>
              <Textarea
                id="content-action-body"
                value={content.action.body}
                onChange={(e) =>
                  set({ action: { ...content.action, body: e.target.value } })
                }
              />
            </div>
            <CtaFields
              slot="cta"
              label="Primary button (filled)"
              urlHint="Button URL — e.g. {{portalLink}}"
              value={content.action.cta}
              onChange={(cta) => set({ action: { ...content.action, cta } })}
            />
            <CtaFields
              slot="ctaSecondary"
              label="Secondary button (outlined)"
              urlHint="Button URL — e.g. {{documentUrl}}"
              value={content.action.ctaSecondary ?? null}
              onChange={(ctaSecondary) =>
                set({ action: { ...content.action, ctaSecondary } })
              }
            />
          </Section>
        </>
      )}

      {/* ── 7. Context (optional) ─────────────────────────────────── */}
      <Section
        title="Context"
        hint="Optional one-line rationale shown small near the end, with an optional 'Learn more' link."
      >
        <div className="flex items-center gap-2">
          <Switch
            checked={!!content.context}
            onCheckedChange={(on) =>
              set({ context: on ? { text: "", learnMoreUrl: null } : null })
            }
          />
          <span className="text-sm text-muted-foreground">
            {content.context ? "Shown" : "Hidden"}
          </span>
        </div>
        {content.context && (
          <div className="space-y-2">
            <Input
              placeholder="Lead-in label (optional, default: Why this happens)"
              value={content.context.label ?? ""}
              onChange={(e) =>
                set({
                  context: { ...content.context!, label: e.target.value },
                })
              }
            />
            <Textarea
              placeholder="Why this happens — one sentence"
              value={content.context.text}
              onChange={(e) =>
                set({ context: { ...content.context!, text: e.target.value } })
              }
            />
            <Input
              placeholder="Learn more URL (optional)"
              value={content.context.learnMoreUrl ?? ""}
              onChange={(e) =>
                set({
                  context: {
                    ...content.context!,
                    learnMoreUrl: e.target.value || null,
                  },
                })
              }
            />
          </div>
        )}
      </Section>

      {/* Available variables reference */}
      {variables.length > 0 && (
        <details className="rounded-lg border p-4">
          <summary className="cursor-pointer text-sm font-semibold">
            Available variables
          </summary>
          <p className="mb-2 mt-1 text-xs text-muted-foreground">
            Type these into any field above — they are replaced with real
            values when the mail is sent.
          </p>
          <div className="grid gap-1 text-xs sm:grid-cols-2">
            {variables.map((v) => (
              <div key={v.key}>
                <code className="text-foreground">{`{{${v.key}}}`}</code>{" "}
                <span className="text-muted-foreground">{v.description}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
