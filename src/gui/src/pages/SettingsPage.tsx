import { useState, useMemo, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import { useMyMailAddress, noMailAddressToast } from "@/hooks/useMyMailAddress";
import {
  Send,
  ShieldCheck,
  CheckCircle,
  XCircle,
  RefreshCw,
  Plus,
  X,
  AppWindow,
  Bell,
  CalendarClock,
  ChevronsUpDown,
  FlaskConical,
  Headset,
  Info,
  Palette,
  AlertTriangle,
  Mail,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminFetch } from "@/lib/adminApi";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EmailTemplateEditor } from "@/components/settings/EmailTemplateEditor";
import { MailBrandingCard } from "@/components/settings/MailBrandingCard";
import { NamingConventionsCard } from "@/components/settings/NamingConventionsCard";
import { AdminOnboardingCard } from "@/components/settings/AdminOnboardingCard";
import { AboutCard } from "@/components/settings/AboutCard";
import { BackendPermissionsCard } from "@/components/settings/BackendPermissionsCard";
import { GithubAppCard } from "@/components/settings/GithubAppCard";
import { AnthropicKeyCard } from "@/components/settings/AnthropicKeyCard";
import { SettingsBackupButtons } from "@/components/settings/SettingsBackupButtons";
import { useSettings } from "@/contexts/SettingsContext";
import type { RequiredTag, BackendAuthMode } from "@/contexts/SettingsContext";
import { getAuthConfig } from "@/config/runtimeConfig";
import { ALL_PERMISSION_SCOPES, MAIL_SEND_SCOPES } from "@/config/authConfig";
import { scopeMatches } from "@/lib/scopes";
import { useConsentedScopes } from "@/hooks/useConsentedScopes";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";

export function SettingsPage() {
  const { settings, saveNotificationConfig, configHold } = useSettings();
  const queryClient = useQueryClient();

  const account = useHomeAccount();
  const recipient = useMyMailAddress();
  const currentAdminEmail = account?.username ?? "";

  // Used to acquire a delegated Mail.Send token for forwarding to the
  // backend when the connection is configured in "delegated" mode.
  const acquireDelegatedToken = useDelegatedToken();

  // Notification form local state
  const [notifMode, setNotifMode] = useState<BackendAuthMode>(settings.backendAuthMode);
  const [notifMailbox, setNotifMailbox] = useState(settings.notificationMailbox);
  const [notifClientId, setNotifClientId] = useState(settings.backendClientId);
  const [notifClientSecret, setNotifClientSecret] = useState("");
  // Optional user-assigned MI client/app ID. Empty = system-assigned MI.
  const [notifManagedIdentityClientId, setNotifManagedIdentityClientId] = useState(
    settings.managedIdentityClientId,
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [notifSection, setNotifSection] = useState<
    "sending" | "appearance" | "content" | "dry-run"
  >("sending");

  // Email signature form local state — kept separate from IT Service
  // Contacts because the two answer different questions ("who signs
  // this mail?" vs "where do recipients reach out?") even though they
  // share a Save bar.
  const [teamName, setTeamName] = useState(settings.teamName);
  // Saved with the signature; Permission Watch mails link back from it.
  const [idemflowUrl, setIdemflowUrl] = useState(settings.idemflowUrl);
  // Bumped by each contacts save so the form re-syncs to what the server
  // stored even when that value did not change (a trailing slash dropped).
  const [contactsSaves, setContactsSaves] = useState(0);

  // IT Service Contacts form local state — independent from the notification
  // auth fields so the admin can configure contact channels without having
  // to set up a backend mailbox first.
  const [itsmIncident, setItsmIncident] = useState(settings.itsmIncidentUrl);
  const [itsmChange, setItsmChange] = useState(settings.itsmChangeUrl);
  const [teamsSupport, setTeamsSupport] = useState(settings.teamsSupportUrl);
  const [serviceDesk, setServiceDesk] = useState(settings.serviceDeskPhone);

  // Dry-Run preview recipients form state — kept separate from the
  // IT Service Contacts block because it targets a different audience
  // (governance testers, not end users) and has its own save flow.
  const [dryRunRecipients, setDryRunRecipients] = useState(settings.dryRunPreviewRecipients);
  const [isSavingDryRun, setIsSavingDryRun] = useState(false);
  const [isSavingScheduler, setIsSavingScheduler] = useState(false);

  // Customer branding form state — independent from the other blocks
  // because the logo measurement happens client-side (browser loads the
  // image to read naturalWidth/Height) before the save can be persisted.
  const [logoUrl, setLogoUrl] = useState(settings.customerLogoUrl);
  const [logoAlt, setLogoAlt] = useState(settings.customerLogoAltText);
  const [logoNaturalSize, setLogoNaturalSize] = useState<{ width: number; height: number } | null>(
    settings.customerLogoUrl
      ? { width: settings.customerLogoWidth, height: settings.customerLogoHeight }
      : null
  );
  const [logoLoadStatus, setLogoLoadStatus] = useState<"idle" | "loading" | "loaded" | "error">(
    settings.customerLogoUrl ? "loaded" : "idle"
  );
  // Each settings section owns its own Save button and its own pending
  // flag. MailBrandingCard and EmailTemplateEditor save themselves; the
  // two flags below belong to the sections whose form state lives on
  // this page (the logo, and the signature + contacts pair).
  const [isSavingLogo, setIsSavingLogo] = useState(false);
  const [isSavingContacts, setIsSavingContacts] = useState(false);

  // Target render height in px for the customer logo in notification
  // mails. The logo sits in the footer next to the IAM-team signature
  // and is sized as a restrained signature-adjacent mark — at the
  // footer's ~13 px line-height, 40 px keeps the logo at ~3 lines of
  // text, which reads as "corporate attribution" rather than "banner".
  //
  // ⚠ Synchronise this with TARGET_LOGO_HEIGHT_PX / MAX_LOGO_WIDTH_PX
  // and the `max-height` / `max-width` CSS caps in
  // notification-templates.cjs::buildLogoHtml — otherwise the smaller
  // limit wins and the logo won't grow past the lower cap.
  const TARGET_LOGO_HEIGHT_PX = 40;

  // Probe the URL whenever it changes to read the image's natural
  // dimensions. We use `new Image()` (not fetch) so the browser handles
  // caching, CORS, and any auth cookies the user already has for the host
  // (e.g. SharePoint Online). The cancelled flag prevents a stale onload
  // from overwriting state if the admin types another URL fast enough to
  // start a second probe before the first finishes.
  useEffect(() => {
    if (!logoUrl.trim()) {
      setLogoNaturalSize(null);
      setLogoLoadStatus("idle");
      return;
    }
    let cancelled = false;
    setLogoLoadStatus("loading");
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLogoNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
      setLogoLoadStatus("loaded");
    };
    img.onerror = () => {
      if (cancelled) return;
      setLogoNaturalSize(null);
      setLogoLoadStatus("error");
    };
    img.src = logoUrl.trim();
    return () => { cancelled = true; };
  }, [logoUrl]);

  // Compute the proportional render dimensions for a 40px target height.
  // Persisted to the backend so the mail HTML can set width/height as
  // attributes (the only reliable way to size images in Outlook).
  const logoRenderDimensions = useMemo(() => {
    if (!logoNaturalSize || logoNaturalSize.height <= 0) return null;
    const ratio = logoNaturalSize.width / logoNaturalSize.height;
    return {
      width: Math.max(1, Math.round(TARGET_LOGO_HEIGHT_PX * ratio)),
      height: TARGET_LOGO_HEIGHT_PX,
    };
  }, [logoNaturalSize]);

  // Sync logo form state when /api/config arrives, mirroring the contact
  // block pattern. Only runs when the persisted URL changes from outside
  // (initial load or save round-trip), so it never clobbers in-progress
  // edits — those update local state, not settings.*.
  useEffect(() => {
    setLogoUrl(settings.customerLogoUrl);
    setLogoAlt(settings.customerLogoAltText);
    if (settings.customerLogoUrl && settings.customerLogoWidth > 0) {
      setLogoNaturalSize({
        width: settings.customerLogoWidth,
        height: settings.customerLogoHeight,
      });
      setLogoLoadStatus("loaded");
    }
  }, [settings.customerLogoUrl, settings.customerLogoAltText, settings.customerLogoWidth, settings.customerLogoHeight]);

  // Sync local form state from settings whenever the server config
  // arrives or changes (initial /api/config fetch, save round-trip).
  // Mirrors the contacts useEffect below — only the auth-mode form
  // itself mutates these fields, so syncing from settings can never
  // clobber an in-progress edit by another form: a logo / contacts /
  // branding save passes `settings.backendAuthMode` through unchanged,
  // so the underlying primitive never changes and this effect stays
  // dormant.
  //
  // Replaces an earlier in-render mutation pattern that only fired
  // once and was timing-dependent — under React 18 strict mode the
  // gate could see stale local state and skip the sync entirely,
  // leaving the dropdown stuck at "Disabled" after a hard refresh
  // even though the persisted value was different.
  useEffect(() => {
    setNotifMode(settings.backendAuthMode);
    setNotifMailbox(settings.notificationMailbox);
    setNotifClientId(settings.backendClientId);
    setNotifManagedIdentityClientId(settings.managedIdentityClientId);
  }, [
    settings.backendAuthMode,
    settings.notificationMailbox,
    settings.backendClientId,
    settings.managedIdentityClientId,
  ]);

  // Sync contact form state when /api/config arrives. Depends on the field
  // values themselves so a save+refetch round-trip pulls the canonical
  // server state back into the local form. In practice these only change
  // on initial mount and after a successful save, so this never clobbers
  // an in-progress edit (the user's keystrokes update local state, not
  // settings.*).
  useEffect(() => {
    setTeamName(settings.teamName);
    setItsmIncident(settings.itsmIncidentUrl);
    setItsmChange(settings.itsmChangeUrl);
    setTeamsSupport(settings.teamsSupportUrl);
    setServiceDesk(settings.serviceDeskPhone);
    setIdemflowUrl(settings.idemflowUrl);
  }, [
    settings.teamName,
    settings.itsmIncidentUrl,
    settings.itsmChangeUrl,
    settings.teamsSupportUrl,
    settings.serviceDeskPhone,
    settings.idemflowUrl,
    contactsSaves,
  ]);

  // Sync dry-run preview recipients on server reload / after save.
  useEffect(() => {
    setDryRunRecipients(settings.dryRunPreviewRecipients);
  }, [settings.dryRunPreviewRecipients]);

  // Permissions collapsible state
  const [permissionsOpen, setPermissionsOpen] = useState(false);

  // Auth config
  const authConfig = getAuthConfig();

  // Consented scopes
  const { scopes: consentedScopes, isLoading: isScopesLoading, error: scopesError, refetch: refetchScopes } = useConsentedScopes();

  // Permission summary for collapsible header
  const consentedCount = useMemo(
    () =>
      ALL_PERMISSION_SCOPES.filter((p) =>
        consentedScopes.some((s) => scopeMatches(p.scope, s))
      ).length,
    [consentedScopes]
  );

  async function handleTestConnection() {
    if (!currentAdminEmail) {
      toast.error("Could not determine your email address. Please sign in again.");
      return;
    }
    setIsTestingConnection(true);
    try {
      if (!recipient) {
        const { title, description } = noMailAddressToast(recipient);
        toast.error(title, { description, duration: 15000 });
        return;
      }
      const modeLabel =
        settings.backendAuthMode === "managed-identity"
          ? "Managed Identity"
          : settings.backendAuthMode === "app-registration"
            ? "App Registration (Client Credentials)"
            : settings.backendAuthMode === "delegated"
              ? "Delegated (signed-in admin)"
              : "Unknown";

      // In delegated mode, acquire a Mail.Send token via MSAL and forward
      // it to the backend so it can call /me/sendMail as the admin.
      let bearerToken: string | undefined;
      if (settings.backendAuthMode === "delegated") {
        try {
          bearerToken = await acquireDelegatedToken(MAIL_SEND_SCOPES);
        } catch (err) {
          toast.error("Could not acquire Mail.Send token", {
            description: err instanceof Error ? err.message : String(err),
          });
          setIsTestingConnection(false);
          return;
        }
      }

      const body = `<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;font-size:13pt;line-height:1.5;color:#333;margin:0;padding:20px;background-color:#f4f6f8;">
  <div style="max-width:560px;margin:0 auto;border:1px solid #e0e0e0;border-radius:6px;background-color:#ffffff;padding:28px;">
    <div style="border-left:4px solid #10b981;padding-left:14px;margin-bottom:22px;">
      <h2 style="font-family:'Segoe UI Light',Arial,sans-serif;color:#10b981;font-size:22px;margin:0 0 6px 0;">Backend connection works</h2>
      <p style="margin:0;color:#666;font-size:13px;">IDemFlow notification diagnostic</p>
    </div>
    <p>Hello,</p>
    <p>If you received this email, the IDemFlow backend notification pipeline is configured correctly.</p>
    <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:4px;margin:18px 0;font-size:13px;">
      <tr><td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;width:200px;color:#666;">Auth mode</td><td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;font-weight:bold;">${modeLabel}</td></tr>
      <tr><td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;color:#666;">Sender mailbox</td><td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;font-family:Consolas,monospace;font-size:11px;">${settings.notificationMailbox || "(not configured)"}</td></tr>
      <tr><td style="padding:10px 14px;color:#666;">Test triggered by</td><td style="padding:10px 14px;font-family:Consolas,monospace;font-size:11px;">${currentAdminEmail}</td></tr>
    </table>
  </div>
</body>
</html>`;

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await adminFetch("/api/send-notification", {
        method: "POST",
        headers,
        body: JSON.stringify({
          to: recipient,
          subject: `[IDemFlow] Backend connection test (${modeLabel})`,
          body,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Server responded with ${res.status}`);
      }

      toast.success(`Test email sent to ${recipient}`, {
        description: `Sent via ${modeLabel} + Exchange Online. Check your inbox.`,
        duration: 8000,
      });
    } catch (err) {
      toast.error("Backend connection test failed", {
        description: err instanceof Error ? err.message : String(err),
        duration: 15000,
      });
    } finally {
      setIsTestingConnection(false);
    }
  }

  async function handleSaveNotifications() {
    setIsSaving(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: notifMode,
        notificationMailbox: notifMailbox,
        backendClientId: notifClientId,
        backendClientSecret: notifClientSecret || undefined,
        // Send the trimmed value (or empty string to clear). The backend
        // re-validates the GUID shape before persisting so a stray paste
        // can never reach the IDENTITY_ENDPOINT.
        managedIdentityClientId: notifManagedIdentityClientId.trim(),
      });
      setNotifClientSecret("");
      // A new secret or tenant id changes what the backend identity's token
      // carries without changing any key the permission card watches.
      void queryClient.invalidateQueries({ queryKey: ["backendIdentity"] });
      toast.success("Notification settings saved");
    } catch (err) {
      // Surface the backend's error message in the toast description so
      // server-side validation rejections (e.g. malformed Managed Identity
      // Client ID GUID) reach the admin instead of being masked by a
      // generic headline. Network errors thrown by fetch (server down)
      // also flow through here — their "Failed to fetch" message is
      // informative enough that we don't need a special case.
      toast.error("Failed to save notification settings", {
        description: err instanceof Error ? err.message : String(err),
        duration: 15000,
      });
    } finally {
      setIsSaving(false);
    }
  }

  /**
   * Persist the IT Service Contacts independently from the notification auth
   * config. We pass the auth fields too because the backend PUT endpoint is
   * a single document — sending only a partial payload would still work
   * (`?? current.x` falls through), but explicitly passing the current
   * values prevents an accidental clear if the merge logic ever changes.
   */
  async function handleSaveContacts() {
    // Covers BOTH the Email signature (teamName) and the IT Service
    // Contacts in one round-trip: they share the same backend endpoint
    // (PUT /api/config), so two separate buttons would race two PUTs
    // against the same document.
    setIsSavingContacts(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        teamName: teamName.trim(),
        itsmIncidentUrl: itsmIncident.trim(),
        itsmChangeUrl: itsmChange.trim(),
        teamsSupportUrl: teamsSupport.trim(),
        serviceDeskPhone: serviceDesk.trim(),
        idemflowUrl: idemflowUrl.trim(),
      });
      setContactsSaves((n) => n + 1);
      toast.success("Notification settings saved");
    } catch (err) {
      // A refused IDemFlow URL comes back with the server's reason; fetch
      // rejects with a TypeError when the server is unreachable.
      toast.error(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Failed to save settings. Is the server running?",
      );
    } finally {
      setIsSavingContacts(false);
    }
  }

  /**
   * Persist the customer branding logo. The URL is the user-provided
   * value; width/height are the proportional render dimensions computed
   * client-side so the mail HTML can use HTML width/height attributes
   * (the only reliable way to size images in Outlook desktop). An
   * empty URL clears the branding everywhere — GUI falls back to the
   * bundled product mark and mails ship without a logo block.
   */
  async function handleSaveLogo() {
    const trimmedUrl = logoUrl.trim();
    if (trimmedUrl && !/^https:\/\//i.test(trimmedUrl)) {
      toast.error("Logo URL must use https:// — http URLs are blocked by mail clients.");
      return;
    }
    if (trimmedUrl && logoLoadStatus === "error") {
      toast.error("Cannot reach the logo URL. Verify the link is publicly accessible.");
      return;
    }
    setIsSavingLogo(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        customerLogoUrl: trimmedUrl,
        customerLogoAltText: logoAlt.trim(),
        customerLogoWidth: logoRenderDimensions?.width || 0,
        customerLogoHeight: logoRenderDimensions?.height || 0,
      });
      toast.success(trimmedUrl ? "Customer logo saved" : "Customer logo cleared");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to save logo. Is the server running?";
      toast.error(message);
    } finally {
      setIsSavingLogo(false);
    }
  }

  /**
   * Persist the Dry-Run preview recipients list. We trim whitespace but
   * leave separator handling (newline/comma/semicolon) to the backend so
   * the admin's entered formatting is preserved in the textarea on
   * reload. Empty string disables the feature globally.
   */
  /** Toggle the scheduler master switch — saves immediately, the context
   *  re-fetches the canonical config so the Switch reflects server truth. */
  async function handleToggleScheduler(next: boolean) {
    setIsSavingScheduler(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        schedulerEnabled: next,
      });
      toast.success(
        next
          ? "Scheduled automation runs enabled"
          : "Scheduled automation runs disabled"
      );
    } catch (err) {
      // A hold or a refusal comes back with its sentence; fetch rejects with
      // a TypeError when the server is unreachable.
      toast.error(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Failed to update the scheduler setting. Is the server running?",
      );
    } finally {
      setIsSavingScheduler(false);
    }
  }

  async function handleSaveDryRunRecipients() {
    setIsSavingDryRun(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        dryRunPreviewRecipients: dryRunRecipients.trim(),
      });
      toast.success("Dry-Run preview recipients saved");
    } catch (err) {
      toast.error(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Failed to save recipients. Is the server running?",
      );
    } finally {
      setIsSavingDryRun(false);
    }
  }

  // Dirty-state for the two sections whose form state lives on this
  // page. Mail Branding and Email Templates track their own.
  const logoDirty =
    logoUrl !== settings.customerLogoUrl ||
    logoAlt !== settings.customerLogoAltText;
  const signatureDirty = teamName !== settings.teamName || idemflowUrl !== settings.idemflowUrl;
  const contactsDirty =
    itsmIncident !== settings.itsmIncidentUrl ||
    itsmChange !== settings.itsmChangeUrl ||
    teamsSupport !== settings.teamsSupportUrl ||
    serviceDesk !== settings.serviceDeskPhone;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        actions={<SettingsBackupButtons />}
      />

      {/* Unknown is never "none": until GET /api/config answers, the forms
          below show the shipped defaults, not this instance's settings. */}
      {configHold && (
        <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>The values below are not this instance&rsquo;s settings yet</AlertTitle>
          <AlertDescription>{configHold}</AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="connection" className="space-y-6">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="connection">
            <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
            Connection
          </TabsTrigger>
          <TabsTrigger value="notifications">
            <Bell className="mr-1.5 h-3.5 w-3.5" />
            Notifications &amp; Communication
          </TabsTrigger>
          <TabsTrigger value="governance">
            <AppWindow className="mr-1.5 h-3.5 w-3.5" />
            Governance
          </TabsTrigger>
          <TabsTrigger value="about">
            <Info className="mr-1.5 h-3.5 w-3.5" />
            About
          </TabsTrigger>
        </TabsList>

        {/* ════════════════════════════════════════════════════════════════
            TAB 1: Connection
            ════════════════════════════════════════════════════════════════ */}
        <TabsContent value="connection" className="space-y-6">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-primary" />
                <CardTitle>Identity & Connection</CardTitle>
              </div>
              <CardDescription>
                The sign-in app registration: admins sign in with it, and everything on the domain
                pages runs with its delegated permissions. The backend identity that runs scheduled
                automations is a separate one — see Application API Permissions below.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label className="text-muted-foreground">Client ID (sign-in app registration)</Label>
                  <Input value={authConfig.clientId} readOnly className="font-mono text-xs bg-muted" />
                </div>
                <div className="space-y-2">
                  <Label className="text-muted-foreground">Tenant ID</Label>
                  <Input value={authConfig.tenantId} readOnly className="font-mono text-xs bg-muted" />
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-muted-foreground">Authority</Label>
                <Input
                  value={`https://login.microsoftonline.com/${authConfig.tenantId}`}
                  readOnly
                  className="font-mono text-xs bg-muted"
                />
              </div>

              {account && (
                <div className="rounded-md border p-4 space-y-1">
                  <p className="text-sm">
                    <span className="text-muted-foreground">Signed in as:{" "}</span>
                    <span className="font-medium">{account.name || account.username}</span>
                  </p>
                  <p className="text-xs text-muted-foreground font-mono">{account.username}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* V1 fix: Permissions in a Collapsible with summary */}
          <Card>
            <Collapsible open={permissionsOpen} onOpenChange={setPermissionsOpen}>
              <CardHeader className="cursor-pointer" onClick={() => setPermissionsOpen(!permissionsOpen)}>
                <CollapsibleTrigger asChild>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <CardTitle className="text-base">Delegated API Permissions (sign-in app)</CardTitle>
                      {!isScopesLoading && (
                        <Badge
                          className={
                            consentedCount === ALL_PERMISSION_SCOPES.length
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
                              : "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-300"
                          }
                        >
                          {consentedCount} / {ALL_PERMISSION_SCOPES.length} granted
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          refetchScopes();
                        }}
                        disabled={isScopesLoading}
                      >
                        <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isScopesLoading ? "animate-spin" : ""}`} />
                        {isScopesLoading ? "Checking…" : "Re-check"}
                      </Button>
                      <ChevronsUpDown className="h-4 w-4 text-muted-foreground" />
                    </div>
                  </div>
                </CollapsibleTrigger>
                <CardDescription>
                  Microsoft Graph permissions this app requests. Each must be granted with admin consent.
                </CardDescription>
              </CardHeader>
              <CollapsibleContent>
                <CardContent className="space-y-3 pt-0">
                  {scopesError && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      Could not verify permissions: {scopesError}
                    </p>
                  )}
                  {/* Skeleton instead of individual spinners */}
                  {isScopesLoading ? (
                    <div className="space-y-2">
                      {[1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-8 animate-pulse rounded bg-muted" />
                      ))}
                      <p className="text-xs text-muted-foreground">Checking permissions…</p>
                    </div>
                  ) : (
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Permission</TableHead>
                            <TableHead className="hidden sm:table-cell">Description</TableHead>
                            <TableHead className="hidden md:table-cell">Used by</TableHead>
                            <TableHead className="w-24 text-center">Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {ALL_PERMISSION_SCOPES.map((perm) => {
                            const isConsented = consentedScopes.some((s) =>
                              scopeMatches(perm.scope, s)
                            );
                            return (
                              <TableRow key={perm.scope}>
                                <TableCell className="font-mono text-xs">{perm.scope}</TableCell>
                                <TableCell className="hidden sm:table-cell text-muted-foreground text-xs">{perm.description}</TableCell>
                                <TableCell className="hidden md:table-cell text-muted-foreground text-xs">{perm.usedBy}</TableCell>
                                <TableCell className="text-center">
                                  {isConsented ? (
                                    <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
                                      <CheckCircle className="h-3 w-3" />
                                      Consented
                                    </Badge>
                                  ) : (
                                    <Badge className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">
                                      <XCircle className="h-3 w-3" />
                                      Missing
                                    </Badge>
                                  )}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Permissions marked <span className="font-medium text-red-600">Missing</span> need
                    admin consent in the App Registration&apos;s <span className="font-medium">API Permissions</span> blade.
                  </p>
                </CardContent>
              </CollapsibleContent>
            </Collapsible>
          </Card>

          <BackendPermissionsCard />

          <GithubAppCard />

          <AnthropicKeyCard />
        </TabsContent>

        {/* ════════════════════════════════════════════════════════════════
            TAB 2: Notifications & Communication
            Split into four sub-tabs so the admin can focus on one concern
            at a time instead of scrolling through six stacked cards:
              • Sending     — how mails get out (auth, mailbox, test)
              • Appearance  — how mails look (logo, theme tokens)
              • Content     — what mails say (service contacts, templates)
              • Dry Run     — where preview mails go
            ════════════════════════════════════════════════════════════════ */}
        <TabsContent value="notifications" className="space-y-6">
          {/* Use two-panel layout: compact left navigation + right detail panel.
              Each section (Sending, Appearance, Content, Dry Run) renders in the
              right panel via conditional renders based on notifSection state. */}
          <div className="flex gap-6 items-start">
            {/* Left: static section navigation */}
            <div className="w-56 shrink-0 sticky top-4 self-start">
              <Card className="border border-border overflow-hidden">
                <button
                  onClick={() => setNotifSection("sending")}
                  className={`w-full text-left px-3 py-3 flex items-center gap-2.5 border-l-2 transition-colors border-b border-border ${
                    notifSection === "sending"
                      ? "bg-primary/10 border-l-primary"
                      : "hover:bg-muted/50 border-l-transparent"
                  }`}
                >
                  <Send className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="text-sm font-medium">Sending</span>
                </button>
                <button
                  onClick={() => setNotifSection("appearance")}
                  className={`w-full text-left px-3 py-3 flex items-center gap-2.5 border-l-2 transition-colors border-b border-border ${
                    notifSection === "appearance"
                      ? "bg-primary/10 border-l-primary"
                      : "hover:bg-muted/50 border-l-transparent"
                  }`}
                >
                  <Palette className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="text-sm font-medium">Appearance</span>
                </button>
                <button
                  onClick={() => setNotifSection("content")}
                  className={`w-full text-left px-3 py-3 flex items-center gap-2.5 border-l-2 transition-colors border-b border-border ${
                    notifSection === "content"
                      ? "bg-primary/10 border-l-primary"
                      : "hover:bg-muted/50 border-l-transparent"
                  }`}
                >
                  <Mail className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="text-sm font-medium">Content</span>
                </button>
                <button
                  onClick={() => setNotifSection("dry-run")}
                  className={`w-full text-left px-3 py-3 flex items-center gap-2.5 border-l-2 transition-colors ${
                    notifSection === "dry-run"
                      ? "bg-primary/10 border-l-primary"
                      : "hover:bg-muted/50 border-l-transparent"
                  }`}
                >
                  <FlaskConical className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="text-sm font-medium">Dry Run</span>
                </button>
              </Card>
            </div>

            {/* Right: section content */}
            <div className="flex-1 min-w-0 space-y-6">
              {notifSection === "sending" && (
                <>
          <Card>
            <CardHeader>
              <CardTitle>Notification Settings</CardTitle>
              <CardDescription>
                Configure how the app sends automated notification emails via Exchange Online.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid gap-2 sm:max-w-xs">
                <Label htmlFor="notif-auth-mode">Authentication Mode</Label>
                <Select value={notifMode} onValueChange={(v) => setNotifMode(v as BackendAuthMode)}>
                  <SelectTrigger id="notif-auth-mode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Disabled</SelectItem>
                    <SelectItem value="managed-identity">Managed Identity</SelectItem>
                    <SelectItem value="app-registration">App Registration</SelectItem>
                    <SelectItem value="delegated">Delegated (signed-in admin)</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {notifMode === "managed-identity"
                    ? "Uses the Azure Managed Identity of the App Service. No secrets needed."
                    : notifMode === "app-registration"
                      ? "Uses an App Registration with client credentials."
                      : notifMode === "delegated"
                        ? "Uses your signed-in identity. Zero setup, but only for testing."
                        : "Notification emails are disabled."}
                </p>
              </div>

              {/* Test-mode warning banner — shown only for delegated mode.
                  Spells out the two non-obvious consequences so the admin
                  cannot accidentally use this in production. */}
              {notifMode === "delegated" && (
                <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <FlaskConical className="h-4 w-4" />
                  <AlertTitle>Test mode only</AlertTitle>
                  <AlertDescription>
                    <p className="mb-1">
                      Use this mode only for ad-hoc testing. The backend has no credentials of its own and
                      relies on your active session.
                    </p>
                    <ul className="list-disc list-inside space-y-0.5 text-xs">
                      <li>
                        All emails are sent <span className="font-medium">via your own mailbox</span>{" "}
                        (<code>/me/sendMail</code>) — there is no shared sender to configure.
                      </li>
                      <li>
                        <span className="font-medium">Scheduled automation runs are skipped</span> in this
                        mode because the server has no token when nobody is signed in. Only manual{" "}
                        <span className="font-medium">Run Now</span> and test sends work.
                      </li>
                      <li>
                        Graph API calls run as <span className="font-medium">{currentAdminEmail || "you"}</span>{" "}
                        — audit logs will attribute changes to your account, not a service principal.
                      </li>
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {notifMode !== "none" && (
                <>
                  {/* Mailbox field is only meaningful for app-reg / managed-identity.
                      In delegated mode the sender is implicitly the signed-in admin. */}
                  {notifMode !== "delegated" && (
                    <div className="grid gap-2 sm:max-w-sm">
                      <Label htmlFor="notif-mailbox">Sender Mailbox</Label>
                      <Input
                        id="notif-mailbox"
                        placeholder="noreply@yourdomain.com"
                        value={notifMailbox}
                        onChange={(e) => setNotifMailbox(e.target.value.trim())}
                      />
                      <p className="text-xs text-muted-foreground">
                        The shared mailbox from which notification emails are sent.
                      </p>
                    </div>
                  )}

                  {/* Optional user-assigned MI selector. Visible only in
                      managed-identity mode. Empty input keeps the current
                      Azure default behaviour (system-assigned MI). */}
                  {notifMode === "managed-identity" && (
                    <div className="grid gap-2 sm:max-w-sm">
                      <Label htmlFor="notif-mi-client-id">
                        Managed Identity Client ID{" "}
                        <span className="text-muted-foreground font-normal">(optional)</span>
                      </Label>
                      <Input
                        id="notif-mi-client-id"
                        placeholder="Leave empty for system-assigned MI"
                        value={notifManagedIdentityClientId}
                        onChange={(e) =>
                          setNotifManagedIdentityClientId(e.target.value.trim())
                        }
                      />
                      <p className="text-xs text-muted-foreground">
                        Leave empty to use the host's <span className="font-medium">system-assigned</span>{" "}
                        managed identity (Azure default). If the host has multiple managed identities
                        attached, paste the <span className="font-medium">Application (client) ID</span>{" "}
                        of the user-assigned MI that should send notifications.
                      </p>
                    </div>
                  )}

                  {notifMode === "app-registration" && (
                    <>
                      <div className="grid gap-2 sm:max-w-sm">
                        <Label htmlFor="notif-client-id">Client ID</Label>
                        <Input id="notif-client-id" placeholder="00000000-..." value={notifClientId} disabled={settings.clientIdFromEnv} onChange={(e) => setNotifClientId(e.target.value.trim())} />
                        {settings.clientIdFromEnv && (
                          <p className="text-xs text-muted-foreground">Set by BACKEND_CLIENT_ID on the server.</p>
                        )}
                      </div>
                      <div className="grid gap-2 sm:max-w-sm">
                        <Label htmlFor="notif-client-secret">Client Secret</Label>
                        <Input
                          id="notif-client-secret"
                          type="password"
                          disabled={settings.clientSecretFromEnv}
                          placeholder={
                            settings.clientSecretFromEnv
                              ? "••••••••"
                              : settings.hasClientSecret ? "••••••••  (saved — leave empty to keep)" : "Enter client secret"
                          }
                          value={notifClientSecret}
                          onChange={(e) => setNotifClientSecret(e.target.value)}
                        />
                        {settings.clientSecretFromEnv && (
                          <p className="text-xs text-muted-foreground">Set by BACKEND_CLIENT_SECRET on the server.</p>
                        )}
                      </div>
                    </>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <Button onClick={handleSaveNotifications} disabled={isSaving}>
                      {isSaving ? "Saving..." : "Save Notification Settings"}
                    </Button>
                    {settings.notificationsEnabled && (
                      <Button
                        variant="outline"
                        onClick={handleTestConnection}
                        disabled={isTestingConnection || !currentAdminEmail}
                      >
                        <Send className="h-4 w-4" />
                        {isTestingConnection ? "Sending..." : "Send test email to me"}
                      </Button>
                    )}
                    {settings.notificationsEnabled && (
                      <Badge variant="default" className="bg-emerald-600">Active</Badge>
                    )}
                  </div>

                  {/* V4 fix: Exchange RBAC setup in Collapsible */}
                  <Collapsible>
                    <CollapsibleTrigger asChild>
                      <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground">
                        <ChevronsUpDown className="h-3.5 w-3.5" />
                        Exchange Online RBAC Setup (PowerShell)
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className="mt-2 rounded-md border border-muted p-3 text-xs text-muted-foreground space-y-3">
                        <div>
                          <p className="font-medium text-foreground mb-1">Exchange Online RBAC Setup</p>
                          <p>
                            This app uses <span className="font-medium text-foreground">Exchange Online RBAC</span> instead
                            of the legacy <code>Mail.Send</code> application permission.
                          </p>
                        </div>
                        <div className="space-y-1.5">
                          <p className="font-medium text-foreground">Setup Steps</p>
                          <ol className="list-decimal list-inside space-y-1">
                            <li>
                              Create an Exchange Online Service Principal:
                              <code className="block mt-0.5 ml-4 text-[11px] bg-muted px-2 py-1 rounded">
                                New-ServicePrincipal -AppId &lt;ClientID&gt; -ObjectId &lt;SP-ObjectID&gt; -DisplayName &quot;IDemFlow&quot;
                              </code>
                            </li>
                            <li>
                              Grant Send As permission:
                              <code className="block mt-0.5 ml-4 text-[11px] bg-muted px-2 py-1 rounded">
                                Add-RecipientPermission -Identity &quot;{notifMailbox || "noreply@domain.com"}&quot; -Trustee &lt;ClientID&gt; -AccessRights SendAs
                              </code>
                            </li>
                            <li>Wait 15-30 minutes for permission propagation.</li>
                          </ol>
                        </div>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </>
              )}
            </CardContent>
          </Card>
                </>
              )}

              {notifSection === "appearance" && (
                <>
          <section className="section-container">
            <div className="space-y-1.5">
              <h3 className="section-title flex items-center gap-2">
                <Palette className="h-4 w-4 text-primary" />
                Customer Logo
              </h3>
              <p className="text-sm text-muted-foreground">
                Add your organization&apos;s logo to the GUI sidebar, login screen, and the footer
                of every notification email (signature-adjacent, intentionally subtle &mdash; not a
                banner). Use a logo with a transparent background and colors that contrast well on
                both light and dark backgrounds &mdash; the GUI uses a light background, but
                recipients&apos; mail clients may render in dark mode. The product mark is
                preserved next to your logo so admins can still identify the tool when contacting
                support.
              </p>
              <p className="text-sm text-muted-foreground">
                <strong>Tip:</strong> Logos with minimal padding around the mark work best. The
                footer is sized at {TARGET_LOGO_HEIGHT_PX}px tall, so any built-in whitespace in
                the file shrinks the visible mark proportionally &mdash; crop transparent or white
                margins out of the source before uploading.
              </p>
            </div>
              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="branding-logo-url">Logo URL</Label>
                <Input
                  id="branding-logo-url"
                  type="url"
                  placeholder="https://contoso.sharepoint.com/SiteAssets/logo.png"
                  value={logoUrl}
                  onChange={(e) => setLogoUrl(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Direct HTTPS URL to a transparent PNG. SharePoint Online&apos;s SiteAssets
                  library works without any extra setup &mdash; right-click the file in SharePoint
                  and choose &quot;Copy link&quot;. <code>http://</code> URLs are blocked by mail
                  clients and rejected here. Leave empty to disable branding.
                </p>
              </div>

              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="branding-logo-alt">Alt text (accessibility)</Label>
                <Input
                  id="branding-logo-alt"
                  type="text"
                  placeholder="Contoso logo"
                  value={logoAlt}
                  onChange={(e) => setLogoAlt(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Shown by screen readers and when the recipient&apos;s mail client blocks remote
                  images. Defaults to &quot;Customer logo&quot; if left empty.
                </p>
              </div>

              {/* Live status & preview — only renders once the user has entered a URL */}
              {logoUrl.trim() && (
                <div className="space-y-3">
                  {logoLoadStatus === "loading" && (
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      Loading image to measure dimensions…
                    </p>
                  )}

                  {logoLoadStatus === "error" && (
                    <Alert variant="destructive">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>Logo URL unreachable</AlertTitle>
                      <AlertDescription>
                        The browser could not load the image. Check that the URL is correct and
                        publicly accessible without a sign-in. If the file is on SharePoint, make
                        sure the link is set to &quot;Anyone with the link&quot; or the recipients
                        are inside the same tenant.
                      </AlertDescription>
                    </Alert>
                  )}

                  {logoLoadStatus === "loaded" && logoNaturalSize && logoRenderDimensions && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        Original size:{" "}
                        <code>{logoNaturalSize.width} × {logoNaturalSize.height}px</code>{" "}
                        &mdash; will be rendered at{" "}
                        <code>{logoRenderDimensions.width} × {logoRenderDimensions.height}px</code>{" "}
                        (proportionally scaled to {TARGET_LOGO_HEIGHT_PX}px height).
                      </p>

                      {/* Side-by-side preview on light + dark backgrounds so the
                          admin can spot a logo whose colors fail on either */}
                      <div className="grid gap-3 sm:grid-cols-2 sm:max-w-lg">
                        <div className="space-y-2">
                          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            Light background
                          </p>
                          <div className="flex items-center justify-center rounded-md border bg-white p-4">
                            <img
                              src={logoUrl.trim()}
                              alt={logoAlt.trim() || "Customer logo preview"}
                              width={logoRenderDimensions.width}
                              height={logoRenderDimensions.height}
                              style={{ display: "block" }}
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            Dark background
                          </p>
                          <div className="flex items-center justify-center rounded-md border bg-zinc-900 p-4">
                            <img
                              src={logoUrl.trim()}
                              alt={logoAlt.trim() || "Customer logo preview"}
                              width={logoRenderDimensions.width}
                              height={logoRenderDimensions.height}
                              style={{ display: "block" }}
                            />
                          </div>
                        </div>
                      </div>

                      {/* Footer placement preview — mimics the actual mail footer
                          layout (signature on the left, logo on the right) at the
                          real desktop and mobile proportions. Lets the admin see
                          how prominent the logo will actually be in context,
                          especially with built-in whitespace, before saving. */}
                      <div className="space-y-2">
                        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          Footer placement (as it appears in the mail)
                        </p>
                        <div className="grid gap-3 lg:grid-cols-2">
                          {/* Desktop mockup: signature left, logo right-aligned in
                              a ~200 px cell, all inside a 680 px card. */}
                          <div className="space-y-1.5">
                            <p className="text-[11px] text-muted-foreground">Desktop</p>
                            <div className="rounded-md border bg-white p-4">
                              <div className="border-t pt-3" style={{ borderColor: "#e5e7eb" }}>
                                <p className="m-0 text-[11px]" style={{ color: "#888" }}>
                                  If you have any questions or need help, feel free to contact us.
                                </p>
                                <div className="mt-3 flex items-end justify-between gap-3">
                                  <div
                                    className="text-[11px] leading-relaxed"
                                    style={{ color: "#888" }}
                                  >
                                    Thank you for your cooperation,
                                    <br />
                                    <b>IAM Team</b>
                                    <br />
                                    <br />
                                    Sent on 2026-05-27 from noreply@yourdomain.com
                                  </div>
                                  <img
                                    src={logoUrl.trim()}
                                    alt={logoAlt.trim() || "Customer logo preview"}
                                    width={logoRenderDimensions.width}
                                    height={logoRenderDimensions.height}
                                    style={{ display: "block", flexShrink: 0 }}
                                  />
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Mobile mockup: stacked layout — signature full width,
                              logo on its own row below, capped at 28 px tall.
                              Mirrors the production mail rendering on phones
                              (Outlook Mobile / Gmail with text-scaling), where
                              side-by-side at this viewport width forces the
                              "Sent on …" line to wrap mid-string. Frame width
                              ~320 px so the admin sees the actual proportions
                              on a phone-class viewport. */}
                          <div className="space-y-1.5">
                            <p className="text-[11px] text-muted-foreground">Mobile</p>
                            <div
                              className="rounded-md border bg-white p-3"
                              style={{ maxWidth: "320px" }}
                            >
                              <div className="border-t pt-3" style={{ borderColor: "#e5e7eb" }}>
                                <p className="m-0 text-[11px]" style={{ color: "#888" }}>
                                  If you have any questions or need help, feel free to contact us.
                                </p>
                                <div className="mt-3 space-y-2">
                                  <div
                                    className="text-[11px] leading-relaxed"
                                    style={{ color: "#888" }}
                                  >
                                    Thank you for your cooperation,
                                    <br />
                                    <b>IAM Team</b>
                                    <br />
                                    <br />
                                    Sent on 2026-05-27 from noreply@yourdomain.com
                                  </div>
                                  <div className="text-right">
                                    <img
                                      src={logoUrl.trim()}
                                      alt={logoAlt.trim() || "Customer logo preview"}
                                      style={{
                                        display: "inline-block",
                                        maxHeight: "28px",
                                        width: "auto",
                                        height: "auto",
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          If the logo looks oversized here relative to the signature, the source
                          file probably has built-in padding &mdash; crop it and re-upload.
                        </p>
                      </div>
                    </>
                  )}
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                The logo is rendered in the footer of every notification mail next to the IAM-team
                signature, via the <code>{`{{logoBlock}}`}</code> template variable. If you have
                customized a notification template before adding branding, add{" "}
                <code>{`{{logoBlock}}`}</code> manually where you want it to appear, or reset the
                template to the default to pick up the new placeholder.
              </p>
            {/* Save bar for the logo section. Blocked while the URL is
                still being probed — the render dimensions it persists
                are not known until the image has loaded. */}
            <div className="save-bar">
              <Button
                onClick={handleSaveLogo}
                disabled={!logoDirty || isSavingLogo || logoLoadStatus === "loading"}
              >
                {isSavingLogo ? "Saving..." : "Save changes"}
              </Button>
            </div>
          </section>

          {/* Mail Branding — colour/font/radius tokens applied to every
              notification template. Owns its own Save button. */}
          <MailBrandingCard />
                </>
              )}

              {notifSection === "content" && (
                <>
          {/* Email signature — placed first because it answers
              "who is signing this mail?", which is the identity the
              recipient sees in the closing. IT Service Contacts below
              answers the follow-up "where do I reach out?". */}
          <section className="section-container">
            <div className="space-y-1.5">
              <h3 className="section-title flex items-center gap-2">
                <Mail className="h-4 w-4 text-primary" />
                Email signature
              </h3>
              <p className="text-sm text-muted-foreground">
                Name of the team that signs the closing of every notification
                email (&quot;Thank you for your cooperation, &lt;team name&gt;&quot;)
                and that the shipped templates reference wherever they would
                otherwise say &quot;the IAM team&quot;. Leave blank to keep the
                default <span className="font-medium">IAM Team</span>.
              </p>
            </div>
              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="email-signature-team">Identity team name</Label>
                <Input
                  id="email-signature-team"
                  type="text"
                  maxLength={128}
                  placeholder="IAM Team"
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Examples: <span className="font-medium">Identity Operations</span>,{" "}
                  <span className="font-medium">Cloud Identity</span>,{" "}
                  <span className="font-medium">Workplace IT</span>. Power
                  users can also reference this value inside the email
                  template editor via <code>{`{{teamName}}`}</code>.
                </p>
              </div>
              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="idemflow-url">IDemFlow URL</Label>
                <Input
                  id="idemflow-url"
                  type="url"
                  placeholder="https://idemflow.contoso.com"
                  value={idemflowUrl}
                  onChange={(e) => setIdemflowUrl(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  The address this IDemFlow instance is reached at. The mails of the drift report,
                  the T0 Rights Watch, Permission Watch and App Owner Attestation, and the pages of
                  Tenant Documentation, link back to IDemFlow from it. Left empty, they go out
                  without those links, and a Live App Owner Attestation does not run: its owners
                  answer through that link.
                </p>
              </div>
          </section>

          <section className="section-container">
            <div className="space-y-1.5">
              <h3 className="section-title flex items-center gap-2">
                <Headset className="h-4 w-4 text-primary" />
                IT Service Contacts
              </h3>
              <p className="text-sm text-muted-foreground">
                Optional support channels rendered into the footer of every notification email
                (e.g. the &quot;Inactive App Notifications&quot; mail). Leave a field empty to hide
                that channel. Leave all empty to hide the entire block — the team-name signature
                above still appears.
              </p>
            </div>
              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="contact-itsm-incident">ITSM &mdash; Incident URL</Label>
                <Input
                  id="contact-itsm-incident"
                  type="url"
                  placeholder="https://itsm.contoso.com/incidents/new"
                  value={itsmIncident}
                  onChange={(e) => setItsmIncident(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Direct link to your IT Service Management portal&apos;s &quot;open incident&quot; form.
                  Recipients click this when something is broken.
                </p>
              </div>

              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="contact-itsm-change">ITSM &mdash; Change Request URL</Label>
                <Input
                  id="contact-itsm-change"
                  type="url"
                  placeholder="https://itsm.contoso.com/changes/new"
                  value={itsmChange}
                  onChange={(e) => setItsmChange(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Direct link to your ITSM change request form. Recipients click this for planned
                  modifications (e.g. reactivating an app permanently).
                </p>
              </div>

              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="contact-teams">Microsoft Teams Support Channel</Label>
                <Input
                  id="contact-teams"
                  type="url"
                  placeholder="https://teams.microsoft.com/l/channel/..."
                  value={teamsSupport}
                  onChange={(e) => setTeamsSupport(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Deep-link to your IAM/Identity support channel in Teams. Get this via &quot;Get link to
                  channel&quot; in the channel&apos;s context menu.
                </p>
              </div>

              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="contact-phone">Service Desk Phone</Label>
                <Input
                  id="contact-phone"
                  type="tel"
                  placeholder="+49 211 1234567"
                  value={serviceDesk}
                  onChange={(e) => setServiceDesk(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Service desk phone number. Rendered as a click-to-call <code>tel:</code> link
                  for mobile mail clients.
                </p>
              </div>

              <p className="text-xs text-muted-foreground">
                The configured channels are pre-rendered into a single{" "}
                <code>{`{{contactBlock}}`}</code> variable that the notification template uses.
                You can also reference the individual fields directly in the email template editor
                below: <code>{`{{itsmIncidentUrl}}`}</code>, <code>{`{{itsmChangeUrl}}`}</code>,{" "}
                <code>{`{{teamsSupportUrl}}`}</code>, <code>{`{{serviceDeskPhone}}`}</code>.
              </p>
          </section>

          {/* One bar for the two sections above: the signature and the
              contacts persist through the same PUT /api/config
              round-trip, so it sits outside both rather than inside one. */}
          <div className="save-bar">
            <Button
              onClick={handleSaveContacts}
              disabled={(!signatureDirty && !contactsDirty) || isSavingContacts}
            >
              {isSavingContacts ? "Saving..." : "Save changes"}
            </Button>
          </div>

          {/* Email Templates — owns its own Save button. */}
          <EmailTemplateEditor />
                </>
              )}

              {notifSection === "dry-run" && (
                <>
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <CalendarClock className="h-5 w-5 text-primary" />
                <CardTitle>Scheduled Automation Runs</CardTitle>
              </div>
              <CardDescription>
                Master switch for unattended runs. While it is off, the scheduler skips every
                enabled automation — even when backend credentials (app registration / managed
                identity) are configured, e.g. only for mail sending. Manually triggering an
                automation via &quot;Run Now&quot; always works regardless of this switch.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-3">
                <Switch
                  id="scheduler-enabled"
                  checked={settings.schedulerEnabled}
                  disabled={isSavingScheduler}
                  onCheckedChange={handleToggleScheduler}
                />
                <Label htmlFor="scheduler-enabled">
                  {settings.schedulerEnabled
                    ? "Scheduled runs are active"
                    : "Scheduled runs are off (manual trigger only)"}
                </Label>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <FlaskConical className="h-5 w-5 text-primary" />
                <CardTitle>Dry-Run Preview Recipients</CardTitle>
              </div>
              <CardDescription>
                When an automation runs in <b>Dry Run</b> mode with the &quot;Send preview mail&quot;
                option enabled, the engine rewires every notification mail to the addresses listed
                here instead of the real owners/sponsors. Each preview mail carries a{" "}
                <code>[DRY RUN PREVIEW]</code> subject prefix and a warning banner so it cannot be
                mistaken for a real production mail.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-2 sm:max-w-lg">
                <Label htmlFor="dryrun-recipients">Recipients</Label>
                <Textarea
                  id="dryrun-recipients"
                  rows={4}
                  className="font-mono text-xs"
                  placeholder={"iam-team@contoso.com\niam-governance@contoso.com"}
                  value={dryRunRecipients}
                  onChange={(e) => setDryRunRecipients(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  One address per line (commas and semicolons also work). Used in every auth mode —
                  primary path for app-registration and managed-identity setups where the scheduler
                  has no signed-in admin to target. In delegated mode the backend additionally
                  delivers the preview to the UPN of whoever clicked &quot;Run Now&quot;, so you do
                  not strictly need to fill this field for manual Dry Runs as yourself.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <Button onClick={handleSaveDryRunRecipients} disabled={isSavingDryRun}>
                  {isSavingDryRun ? "Saving..." : "Save Preview Recipients"}
                </Button>
                {settings.dryRunPreviewRecipients && (
                  <Badge variant="default" className="bg-emerald-600">
                    Active
                  </Badge>
                )}
              </div>
            </CardContent>
          </Card>
                </>
              )}
            </div>
          </div>
        </TabsContent>

        {/* ════════════════════════════════════════════════════════════════
            TAB 3: Governance
            ════════════════════════════════════════════════════════════════ */}
        <TabsContent value="governance" className="space-y-6">
          <NamingConventionsCard />
          <AdminOnboardingCard />
          <AppRegistrationGovernanceCard />
        </TabsContent>

        {/* ════════════════════════════════════════════════════════════════
            TAB 4: About — vendor info, version, legal links
            ════════════════════════════════════════════════════════════════ */}
        <TabsContent value="about" className="space-y-6">
          <AboutCard />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * Settings card for App Registration creation governance.
 * V5 fix: Owner toggle first with "Recommended" badge.
 *
 * Draft state stays local until Save (same pattern as AdminOnboardingCard),
 * then persists via PUT /api/config so the rules live in
 * notification-config.json — shared across browsers and portable when an
 * instance is migrated by copying the JSON files.
 */
function AppRegistrationGovernanceCard() {
  const { settings, saveNotificationConfig } = useSettings();

  const [requireOwner, setRequireOwner] = useState(settings.appRegRequireOwner);
  const [requirePurpose, setRequirePurpose] = useState(settings.appRegRequirePurpose);
  const [requireDescription, setRequireDescription] = useState(
    settings.appRegRequireDescription,
  );
  const [requireReference, setRequireReference] = useState(
    settings.appRegRequireServiceManagementReference,
  );
  const [requiredTags, setRequiredTags] = useState<RequiredTag[]>(
    settings.appRegRequiredTags,
  );
  const [isSaving, setIsSaving] = useState(false);

  // Sync the draft from the server config on load and after a save
  // round-trip — mirrors the other settings forms on this page.
  useEffect(() => {
    setRequireOwner(settings.appRegRequireOwner);
    setRequirePurpose(settings.appRegRequirePurpose);
    setRequireDescription(settings.appRegRequireDescription);
    setRequireReference(settings.appRegRequireServiceManagementReference);
    setRequiredTags(settings.appRegRequiredTags);
  }, [
    settings.appRegRequireOwner,
    settings.appRegRequirePurpose,
    settings.appRegRequireDescription,
    settings.appRegRequireServiceManagementReference,
    settings.appRegRequiredTags,
  ]);

  const dirty =
    requireOwner !== settings.appRegRequireOwner ||
    requirePurpose !== settings.appRegRequirePurpose ||
    requireDescription !== settings.appRegRequireDescription ||
    requireReference !== settings.appRegRequireServiceManagementReference ||
    JSON.stringify(requiredTags) !== JSON.stringify(settings.appRegRequiredTags);

  const handleAddRequiredTag = () =>
    setRequiredTags((prev) => [...prev, { key: "", allowedValues: [] }]);

  const handleUpdateTag = (index: number, patch: Partial<RequiredTag>) =>
    setRequiredTags((prev) =>
      prev.map((t, i) => (i === index ? { ...t, ...patch } : t)),
    );

  const handleRemoveTag = (index: number) =>
    setRequiredTags((prev) => prev.filter((_, i) => i !== index));

  async function handleSave() {
    // Drop tag rows the admin added but never filled in, and trim keys —
    // the server rejects empty or duplicate keys with a 400 otherwise.
    const tags = requiredTags
      .map((t) => ({ ...t, key: t.key.trim() }))
      .filter((t) => t.key !== "");
    if (new Set(tags.map((t) => t.key)).size !== tags.length) {
      toast.error("Required tag keys must be unique.");
      return;
    }
    setIsSaving(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        appRegRequirePurpose: requirePurpose,
        appRegRequireOwner: requireOwner,
        appRegRequireDescription: requireDescription,
        appRegRequireServiceManagementReference: requireReference,
        appRegRequiredTags: tags,
      });
      toast.success("App Registration governance saved");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to save. Is the server running?";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <AppWindow className="h-5 w-5 text-primary" />
          <CardTitle>App Registration Governance</CardTitle>
        </div>
        <CardDescription>
          Configure which fields are mandatory when creating new App Registrations.
          These rules are enforced in the creation dialog.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          <Label>Required Fields</Label>
          <div className="space-y-3">
            {/* V5 fix: Owner first with Recommended badge */}
            <div className="flex items-center justify-between rounded-md border p-3">
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium">Owner</p>
                  <Badge variant="outline" className="text-xs border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-400">
                    Recommended
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  At least one owner must be assigned. Required for automated notifications to application owners.
                </p>
              </div>
              <Switch
                checked={requireOwner}
                onCheckedChange={setRequireOwner}
              />
            </div>

            <div className="flex items-center justify-between rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">Purpose (Display Name)</p>
                <p className="text-xs text-muted-foreground">
                  A short, descriptive name for the application
                </p>
              </div>
              <Switch
                checked={requirePurpose}
                onCheckedChange={setRequirePurpose}
              />
            </div>

            <div className="flex items-center justify-between rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">Description</p>
                <p className="text-xs text-muted-foreground">
                  What the application does and which systems it integrates with
                </p>
              </div>
              <Switch
                checked={requireDescription}
                onCheckedChange={setRequireDescription}
              />
            </div>
            <div className="flex items-center justify-between rounded-md border p-3">
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium">Service Management Reference (CMDB)</p>
                  <Badge variant="outline" className="text-xs border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-400">
                    Recommended
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  The app&apos;s entry in your service or asset management database, so it keeps a
                  team contact when owners leave. While required, it can no longer be cleared in
                  the App Registrations list.
                </p>
              </div>
              <Switch
                checked={requireReference}
                onCheckedChange={setRequireReference}
                aria-label="Require a service management reference"
              />
            </div>
          </div>
        </div>

        {/* Required tags */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <Label>Required Tags</Label>
              <p className="text-xs text-muted-foreground">
                Tags that must be filled in during App Registration creation.
                Leave &quot;Allowed Values&quot; empty for free-text input, or provide a
                comma-separated list for a dropdown.
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={handleAddRequiredTag}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Add Tag
            </Button>
          </div>

          {requiredTags.length > 0 && (
            <div className="space-y-2">
              {requiredTags.map((tag, i) => (
                <div key={i} className="flex items-start gap-2 rounded-md border p-3">
                  <div className="flex-1 space-y-2">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <Label className="text-xs">Tag Key</Label>
                        <Input
                          value={tag.key}
                          onChange={(e) => handleUpdateTag(i, { key: e.target.value })}
                          placeholder="e.g., environment"
                          className="mt-1"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">
                          Allowed Values{" "}
                          <span className="text-muted-foreground font-normal">(comma-separated, empty = free text)</span>
                        </Label>
                        <Input
                          value={tag.allowedValues.join(", ")}
                          onChange={(e) =>
                            handleUpdateTag(i, {
                              allowedValues: e.target.value.split(",").map((v) => v.trim()).filter(Boolean),
                            })
                          }
                          placeholder="e.g., production, staging, development"
                          className="mt-1"
                        />
                      </div>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 mt-5"
                    onClick={() => handleRemoveTag(i)}
                    aria-label="Remove required tag"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          {requiredTags.length === 0 && (
            <p className="text-xs text-muted-foreground italic">
              No required tags configured. Users can optionally add tags during creation.
            </p>
          )}
        </div>

        <div className="flex justify-end border-t pt-4">
          <Button
            type="button"
            size="sm"
            disabled={!dirty || isSaving}
            onClick={handleSave}
          >
            {isSaving && <RefreshCw className="mr-2 h-3 w-3 animate-spin" />}
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
