import { useState } from "react";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSettings } from "@/contexts/SettingsContext";
import { PRODUCT } from "@/config/vendor";

/** The setup page's section on the backend identity's Foundry role */
const FOUNDRY_SETUP_URL = `${PRODUCT.repository}/blob/main/docs/setup/backend-identity.md#tenant-documentation`;

/**
 * The three ways Claude draws the tenant documentation's illustrations, side
 * by side, with the two API keys (Foundry key spec 16): Foundry with the
 * backend identity stores nothing here, Foundry and Anthropic with a key each
 * have a field. Which way a job takes is chosen in the job.
 */
export function ClaudeIllustrationsCard() {
  const { settings } = useSettings();
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-primary" />
          <CardTitle>Claude for illustrations (tenant documentation)</CardTitle>
        </div>
        <CardDescription>
          A Tenant Documentation job can have Claude draw one picture per page, in one of three
          ways, chosen in the job:
        </CardDescription>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            <span className="font-medium text-foreground">Foundry with the backend identity</span>:
            nothing is stored here; the backend identity needs the role Cognitive Services User on
            the Foundry resource (
            <a href={FOUNDRY_SETUP_URL} target="_blank" rel="noreferrer" className="underline">
              setup
            </a>
            ).
          </li>
          <li>
            <span className="font-medium text-foreground">Foundry with an API key</span>: the key
            below.
          </li>
          <li>
            <span className="font-medium text-foreground">Anthropic with an API key</span>: the key
            below.
          </li>
        </ul>
      </CardHeader>
      <CardContent className="space-y-8">
        <ApiKeyField
          id="foundry-api-key"
          name="Foundry API key"
          configKey="foundryApiKey"
          stored={settings.hasFoundryApiKey}
          locked={settings.foundryApiKeyFromEnv === true}
          envName="BACKEND_FOUNDRY_API_KEY"
          hint="Shown in the Foundry portal on the resource or the deployment. It is stored on the server and never shown again."
        />
        <ApiKeyField
          id="anthropic-api-key"
          name="Anthropic API key"
          configKey="anthropicApiKey"
          stored={settings.hasAnthropicApiKey}
          locked={settings.anthropicApiKeyFromEnv === true}
          envName="BACKEND_ANTHROPIC_API_KEY"
          placeholder="sk-ant-…"
          notice="Each page's design settings (no names or IDs) then go to Anthropic, which may process them outside the EU and keeps them up to 30 days. Use a key scoped to one workspace, ideally a service account key in a workspace with its own spend limit."
          hint="Created in the Claude Console. It is stored on the server and never shown again."
        />
      </CardContent>
    </Card>
  );
}

/**
 * One write-only API key (Anthropic key spec 8–10, Foundry key spec 2–3): the
 * backend answers only whether it is stored, so the field offers to replace or
 * remove it, never to show it. Set by its environment variable, it is locked.
 */
function ApiKeyField({
  id,
  name,
  configKey,
  stored,
  locked,
  envName,
  placeholder,
  notice,
  hint,
}: {
  id: string;
  name: string;
  configKey: "anthropicApiKey" | "foundryApiKey";
  stored: boolean;
  locked: boolean;
  envName: string;
  placeholder?: string;
  notice?: string;
  hint: string;
}) {
  const { settings, saveNotificationConfig } = useSettings();
  const [apiKey, setApiKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const showField = !locked && (!stored || replacing);

  /** Store a pasted key (`value` a string) or remove the stored one (`value` null). */
  async function save(value: string | null) {
    setIsSaving(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        [configKey]: value,
      });
      setApiKey("");
      setReplacing(false);
      toast.success(value === null ? `${name} removed` : `${name} saved`);
    } catch (err) {
      toast.error(`Failed to save the ${name}`, {
        description: err instanceof Error ? err.message : String(err),
        duration: 15000,
      });
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:max-w-lg">
        <Label htmlFor={id}>{name}</Label>
        {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
        {locked && <p className="text-xs text-muted-foreground">Set by {envName} on the server.</p>}
        {!locked && stored && !replacing && (
          <div className="flex items-center gap-3">
            <Badge variant="secondary">Key stored</Badge>
            <Button variant="outline" size="sm" onClick={() => setReplacing(true)} disabled={isSaving}>
              Replace key
            </Button>
            <Button variant="outline" size="sm" onClick={() => save(null)} disabled={isSaving}>
              Remove key
            </Button>
          </div>
        )}
        {showField && (
          <>
            <Input
              id={id}
              type="password"
              autoComplete="off"
              placeholder={placeholder}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{hint}</p>
          </>
        )}
      </div>

      {showField && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => save(apiKey.trim())} disabled={isSaving || !apiKey.trim()}>
            {isSaving ? "Saving..." : `Save ${name}`}
          </Button>
          {replacing && (
            <Button
              variant="ghost"
              onClick={() => {
                setReplacing(false);
                setApiKey("");
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
