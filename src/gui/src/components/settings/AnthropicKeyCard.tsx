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

/**
 * The Anthropic API key with which Claude by Anthropic draws the tenant
 * documentation's illustrations (Anthropic key spec 8–10). The key is
 * write-only: the backend answers only whether one is stored, so this card
 * offers to replace or remove it, never to show it. Set by
 * BACKEND_ANTHROPIC_API_KEY, the field is locked.
 */
export function AnthropicKeyCard() {
  const { settings, saveNotificationConfig } = useSettings();
  const [apiKey, setApiKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const locked = settings.anthropicApiKeyFromEnv === true;
  const showField = !locked && (!settings.hasAnthropicApiKey || replacing);

  /** Store a pasted key (`value` a string) or remove the stored one (`value` null). */
  async function save(value: string | null) {
    setIsSaving(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        anthropicApiKey: value,
      });
      setApiKey("");
      setReplacing(false);
      toast.success(value === null ? "Anthropic API key removed" : "Anthropic API key saved");
    } catch (err) {
      toast.error("Failed to save the Anthropic API key", {
        description: err instanceof Error ? err.message : String(err),
        duration: 15000,
      });
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-primary" />
          <CardTitle>Anthropic API (tenant documentation)</CardTitle>
        </div>
        <CardDescription>
          A Tenant Documentation job set to <span className="font-medium">Claude by Anthropic</span>{" "}
          draws its illustrations with this key. Each page's design settings (no names or IDs) then
          go to Anthropic, which may process them outside the EU and keeps them up to 30 days. Use a
          key scoped to one workspace, ideally a service account key in a workspace with its own
          spend limit.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-2 sm:max-w-lg">
          <Label htmlFor="anthropic-api-key">API key</Label>
          {locked && (
            <p className="text-xs text-muted-foreground">Set by BACKEND_ANTHROPIC_API_KEY on the server.</p>
          )}
          {!locked && settings.hasAnthropicApiKey && !replacing && (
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
                id="anthropic-api-key"
                type="password"
                autoComplete="off"
                placeholder="sk-ant-…"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Created in the Claude Console. It is stored on the server and never shown again.
              </p>
            </>
          )}
        </div>

        {showField && (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => save(apiKey.trim())} disabled={isSaving || !apiKey.trim()}>
              {isSaving ? "Saving..." : "Save API key"}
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
      </CardContent>
    </Card>
  );
}
