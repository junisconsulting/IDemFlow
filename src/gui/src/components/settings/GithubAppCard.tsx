import { useEffect, useState } from "react";
import { toast } from "sonner";
import { GitBranch } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { useSettings } from "@/contexts/SettingsContext";

/**
 * The GitHub App the Tenant Documentation job signs in with on github.com
 * (GitHub spec 12–16a). The private key is write-only: the backend answers
 * only whether one is stored, so this card offers to replace it, never to
 * show it (a leaked key is revoked at GitHub). Saving an empty App ID removes
 * the key (GitHub spec 15).
 */
export function GithubAppCard() {
  const { settings, saveNotificationConfig } = useSettings();
  const [appId, setAppId] = useState(settings.githubAppId);
  const [privateKey, setPrivateKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Re-sync when /api/config arrives or a save round-trips.
  useEffect(() => {
    setAppId(settings.githubAppId);
  }, [settings.githubAppId]);

  const keyLocked = settings.githubAppPrivateKeyFromEnv === true;
  const showKeyField = !keyLocked && (!settings.hasGithubAppPrivateKey || replacing);

  /** Save the App ID and, when one was pasted, the new key; the backend checks both. */
  async function handleSave() {
    setIsSaving(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        githubAppId: settings.githubAppIdFromEnv ? undefined : appId.trim(),
        githubAppPrivateKey: privateKey.trim() || undefined,
      });
      setPrivateKey("");
      setReplacing(false);
      toast.success("GitHub App saved");
    } catch (err) {
      toast.error("Failed to save the GitHub App", {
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
          <GitBranch className="h-5 w-5 text-primary" />
          <CardTitle>GitHub App (tenant documentation)</CardTitle>
        </div>
        <CardDescription>
          A Tenant Documentation job whose repository is on github.com publishes with this GitHub
          App. Create it without a webhook, give it only the repository permission{" "}
          <span className="font-medium">Contents: Read and write</span>, and install it on the
          target repository.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-2 sm:max-w-sm">
          <Label htmlFor="github-app-id">App ID</Label>
          <Input
            id="github-app-id"
            inputMode="numeric"
            placeholder="123456"
            value={appId}
            disabled={settings.githubAppIdFromEnv}
            onChange={(e) => setAppId(e.target.value.trim())}
          />
          <p className="text-xs text-muted-foreground">
            {settings.githubAppIdFromEnv
              ? "Set by BACKEND_GITHUB_APP_ID on the server."
              : "The numeric App ID from the App's settings page, not its Client ID. Empty means no GitHub App: saving it empty also removes the stored key."}
          </p>
        </div>

        <div className="grid gap-2 sm:max-w-lg">
          <Label htmlFor="github-app-key">Private key</Label>
          {keyLocked && (
            <p className="text-xs text-muted-foreground">
              Set by BACKEND_GITHUB_APP_PRIVATE_KEY on the server.
            </p>
          )}
          {!keyLocked && settings.hasGithubAppPrivateKey && !replacing && (
            <div className="flex items-center gap-3">
              <Badge variant="secondary">Key stored</Badge>
              <Button variant="outline" size="sm" onClick={() => setReplacing(true)}>
                Replace key
              </Button>
            </div>
          )}
          {showKeyField && (
            <>
              <Textarea
                id="github-app-key"
                rows={6}
                className="font-mono text-xs"
                placeholder="-----BEGIN RSA PRIVATE KEY-----"
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Paste the whole .pem file GitHub generated. It is stored on the server and never
                shown again.
              </p>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? "Saving..." : "Save GitHub App"}
          </Button>
          {replacing && (
            <Button
              variant="ghost"
              onClick={() => {
                setReplacing(false);
                setPrivateKey("");
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
