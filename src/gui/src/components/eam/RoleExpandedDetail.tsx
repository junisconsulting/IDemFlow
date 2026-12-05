import { ExternalLink } from "lucide-react";
import type { TierEntry } from "@/components/eam/RoleClassificationColumns";
import { AZURE_LEVEL_DESCRIPTION, AZURE_LEVEL_LABEL, TIER_DESCRIPTION, TIER_LABEL, TIER_UNCLASSIFIED_LABEL } from "@/lib/tiers";
import { matchedText, ruleText } from "@/lib/tiering/explanation";
import { PRECONDITION_TEXT } from "@/lib/tiering/takeoverPreconditions";

/** One labelled block of the expanded row. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{label}</p>
      <div className="text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

/** The tier's or level's name and IDemFlow's definition of it. */
function scale(entry: TierEntry): { name: string; definition: string | null } {
  if ("level" in entry) return { name: AZURE_LEVEL_LABEL[entry.level], definition: AZURE_LEVEL_DESCRIPTION[entry.level] };
  if (entry.tier === null) return { name: TIER_UNCLASSIFIED_LABEL, definition: null };
  return { name: TIER_LABEL[entry.tier], definition: TIER_DESCRIPTION[entry.tier] };
}

/**
 * Why a role or permission has its tier (ADR 0017, spec decisions 5 and 53): IDemFlow's
 * definition of the tier, the rules that decided it with the actions or paths they matched, an
 * exception's reason, the sensitive-data flag, and Microsoft's description with its Microsoft
 * Learn page. A role that is T1 only because its path needs something in the tenant first says
 * what, and whether IDemFlow checks the tenant for it (ADR 0012).
 */
export function RoleExpandedDetail({ entry }: { entry: TierEntry }) {
  const { name, definition } = scale(entry);
  return (
    <div className="space-y-4 bg-muted/30 px-6 py-4">
      <Field label={name}>{definition ?? "No rule could judge it, and junis has not classified it by hand."}</Field>
      <Field label="Why">
        <ul className="space-y-1">
          {entry.explanation.map((fact, i) => (
            <li key={`${fact.rule}-${i}`}>
              <span className="text-foreground">{ruleText(fact)}</span>
              {fact.reason && <span>: {fact.reason}</span>}
              {matchedText(fact) && <span className="block break-all font-mono text-xs">{matchedText(fact)}</span>}
            </li>
          ))}
        </ul>
      </Field>
      {"tier" in entry && entry.tier !== null && (
        <Field label="Reaches sensitive data">{entry.sensitiveDataAccess ? "Yes" : "No"}</Field>
      )}
      {"canTakeOverIdentity" in entry && (
        <Field label="Can take over an identity">{entry.canTakeOverIdentity ? "Yes" : "No"}</Field>
      )}
      {"takeoverPreconditions" in entry &&
        entry.takeoverPreconditions?.map((precondition) => {
          const { needs, read } = PRECONDITION_TEXT[precondition];
          return (
            <Field key={precondition} label="T1, not T0, because">
              Its path to Global Administrator needs {needs}.{" "}
              {read ? "T0 Protection shows where this tenant has one." : "IDemFlow does not check that."}
            </Field>
          );
        })}
      <Field label="Microsoft's description">{entry.description}</Field>
      <a
        href={entry.documentationUri}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
      >
        Microsoft Learn <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </div>
  );
}
