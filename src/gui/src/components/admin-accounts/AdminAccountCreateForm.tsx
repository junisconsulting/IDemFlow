import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Mail, X, XCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { AsyncSearchCombobox } from "@/components/shared/AsyncSearchCombobox";
import { DisabledReason } from "@/components/shared/DisabledReason";
import {
  buildUpnLocal,
  validateUpnLocal,
  ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT,
} from "@/lib/upn";
import { useSettings } from "@/contexts/SettingsContext";
import { useTenantContext } from "@/contexts/TenantContext";
import { useAccountDomain } from "@/hooks/useTenantDomain";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { useUserSearch } from "@/hooks/useUserSearch";
import { useGroupSearch } from "@/hooks/useGroupSearch";
import { findAccountsByLocalPart, listUpns } from "@/lib/adminAccounts/existingAccounts";
import type {
  AdminAccountGroup,
  CreateAdminAccountPayload,
  ManagerInfo,
  ResendOnboardingPayload,
} from "@/types/adminAccountUser";

/** Name rule shared by both name fields — mirrors the directory's
 *  displayName constraints (letters incl. accents, spaces, hyphens). */
function validateName(value: string, label: string): string | null {
  if (value.trim().length === 0) return `${label} is required`;
  if (value.length > 64) return `${label} must be 64 characters or fewer`;
  if (!/^[a-zA-ZÀ-ÿ\s-]+$/.test(value)) return `${label} contains invalid characters`;
  return null;
}

interface AdminAccountCreateFormProps {
  onSubmit: (payload: CreateAdminAccountPayload) => Promise<void>;
  /** Called instead of onSubmit when the UPN is already taken — re-sends the
   *  onboarding mail of the existing account with a fresh Temporary Access
   *  Pass, for owners who burned the single-use one. */
  onResend: (payload: ResendOnboardingPayload) => Promise<void>;
  onCancel: () => void;
  isSubmitting: boolean;
  /** Live label of the current creation step, shown next to the spinner. */
  progress?: string | null;
}

/** Form for creating a new admin account with real-time UPN preview */
export function AdminAccountCreateForm({
  onSubmit,
  onResend,
  onCancel,
  isSubmitting,
  progress,
}: AdminAccountCreateFormProps) {
  // configHold: until the instance's settings are read, the suffix, the
  // external prefix, the TAP lifetime and the send path below are the shipped
  // defaults, so neither create nor re-send may run on them.
  const { settings, configHold } = useSettings();
  // The domain configured for admin accounts in Settings; `error` names why
  // none is usable, and then nothing can be created (fail closed).
  const accountDomain = useAccountDomain("adminAccount");
  const isAdmin = useIsIdemflowAdmin();
  const graphFetch = useGraphFetch();
  const { activeTenant } = useTenantContext();
  // Primary suffix drives new account creation; falls back to the generic
  // default only if the admin somehow saved an empty list (the Settings card
  // guards against that, but this keeps the form non-crashing in isolation).
  const primarySuffix =
    settings.namingConventions.adminAccount.suffixes[0] ??
    ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT;
  // External-employee marker. Empty string = not configured in Settings,
  // which disables the toggle below.
  const externalPrefix = settings.namingConventions.externalAccount.prefix;
  const [isExternal, setIsExternal] = useState(false);

  const [selectedManager, setSelectedManager] = useState<ManagerInfo | null>(
    null
  );
  const [managerError, setManagerError] = useState<string | null>(null);
  // Optional — zero, one or several groups the new account joins.
  const [selectedGroups, setSelectedGroups] = useState<AdminAccountGroup[]>([]);

  // Optional override for the onboarding-mail recipient — for managers
  // without a mailbox (common in non-prod tenants). Empty = manager's mail.
  const [notificationEmail, setNotificationEmail] = useState("");

  // Name fields — plain controlled inputs (validated on submit), which
  // also feed the live UPN/DisplayName preview below.
  const [givenName, setGivenName] = useState("");
  const [surname, setSurname] = useState("");
  const [givenNameError, setGivenNameError] = useState<string | null>(null);
  const [surnameError, setSurnameError] = useState<string | null>(null);

  // Derive the UPN and DisplayName in real-time using the sanitization
  // function. Only the UPN carries the external prefix — the DisplayName
  // stays identical for internal and external accounts.
  const activePrefix = isExternal ? externalPrefix : "";
  const upnLocal = buildUpnLocal(givenName, surname, primarySuffix, activePrefix);
  const previewUpn =
    upnLocal && accountDomain.domain ? `${upnLocal}@${accountDomain.domain}` : "";
  const previewDisplayName =
    givenName && surname ? `${givenName} ${surname}${primarySuffix}` : "";
  const upnError = validateUpnLocal(upnLocal, primarySuffix);

  // Live duplicate check on every verified domain (a moved account keeps its
  // local part) — only meaningful once the UPN is well-formed. Debounced so
  // typing a name does not fire one Graph read per keystroke.
  const lookupLocal = upnError ? "" : upnLocal;
  const [debouncedLocal, setDebouncedLocal] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedLocal(lookupLocal), 400);
    return () => clearTimeout(timer);
  }, [lookupLocal]);
  const existingQuery = useQuery({
    queryKey: ["existing-accounts", activeTenant?.id ?? "home", debouncedLocal],
    queryFn: () => findAccountsByLocalPart(graphFetch, debouncedLocal),
    enabled: Boolean(debouncedLocal),
    staleTime: 0,
    // Advisory: a failed read says so (never "Available") without a refusal
    // toast; the create core re-checks authoritatively at submit, where a
    // refusal does surface.
    meta: { silentRefusal: true },
  });
  const checking = lookupLocal !== debouncedLocal || existingQuery.isFetching;
  const existing = existingQuery.data ?? [];
  const exists = existing.length > 0;

  // A taken UPN is not a dead end: the owner may simply have burned the
  // single-use TAP before finishing setup. The form then offers a re-send of
  // the onboarding mail with a fresh pass instead of a blocked Create button.
  // The re-send needs no account domain: it finds the account on any domain.
  const canResend = Boolean(upnLocal) && !upnError && !checking && exists;
  const submitHold =
    configHold ??
    (canResend ? null : (accountDomain.error ?? (accountDomain.isLoading ? "Reading the account domain…" : null)));

  // Same rule as on creation: the override wins, else the Office user's
  // mailbox, else their UPN. Hoisted out of the submit handler so the re-send
  // hint below can name the exact address the mail will go to.
  const recipientEmail =
    notificationEmail.trim() ||
    (selectedManager?.mail ?? selectedManager?.userPrincipalName ?? "");

  const handleFormSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    // Validate the name fields.
    const gnError = validateName(givenName, "First name");
    const snError = validateName(surname, "Last name");
    setGivenNameError(gnError);
    setSurnameError(snError);
    let hasError = Boolean(gnError || snError);

    // Validate the manager selection (complex object). Groups are optional.
    if (!selectedManager) {
      setManagerError("A manager (Office user) must be selected");
      hasError = true;
    } else {
      setManagerError(null);
    }
    if (hasError || !selectedManager) {
      return;
    }

    // The account already exists: re-send its onboarding mail instead of
    // creating a duplicate. The re-send core verifies authoritatively that the
    // account really belongs to the selected Office user before it issues
    // anything.
    if (canResend) {
      await onResend({
        upnLocal,
        managerId: selectedManager.id,
        managerDisplayName: selectedManager.displayName,
        recipientEmail,
      });
      return;
    }

    // Validate UPN before submitting
    const localPart = buildUpnLocal(
      givenName,
      surname,
      primarySuffix,
      activePrefix,
    );
    const upnValidation = validateUpnLocal(localPart, primarySuffix);
    if (upnValidation) {
      return;
    }

    await onSubmit({
      givenName,
      surname,
      managerId: selectedManager.id,
      managerDisplayName: selectedManager.displayName,
      groups: selectedGroups,
      // The admin account has no mailbox — the TAP onboarding mail goes to
      // the notification override if set, else the owning Office user
      // (mail, or UPN as a fallback).
      recipientEmail,
      isExternal: isExternal && Boolean(externalPrefix),
    });
  };

  return (
    <form onSubmit={handleFormSubmit} className="space-y-4">
      {/* Manager (Office User) selection — comes first: picking the owner
          pre-fills the admin account's name fields below. */}
      <div className="space-y-2">
        <Label>Manager (corresponding Office User)</Label>
        <p className="text-xs text-muted-foreground">
          The Office user account that this admin account belongs to. Selecting
          a user fills in the name fields below.
        </p>
        <DisabledReason reason={configHold}>
          <AsyncSearchCombobox
            value={selectedManager}
            onChange={(manager) => {
              setSelectedManager(manager);
              if (manager) {
                setManagerError(null);
                // Pre-fill the admin account's name from the Office user. The
                // fields stay editable for corrections (titles, double names,
                // users without givenName/surname in the directory).
                setGivenName(manager.givenName ?? "");
                setSurname(manager.surname ?? "");
                setGivenNameError(null);
                setSurnameError(null);
              }
            }}
            useSearch={useUserSearch}
            // The search filters admin accounts out by the configured suffixes,
            // which are unknown while the settings are unread.
            disabled={isSubmitting || configHold !== null}
            placeholder="Search for an Office user..."
            inputPlaceholder="Type a name to search..."
            emptyText="No Office users found. Type at least 3 characters to search."
            itemDetail={(user) => user.userPrincipalName}
          />
        </DisabledReason>
        {managerError && (
          <p className="text-sm text-destructive">{managerError}</p>
        )}
      </div>

      {/* First Name */}
      <div className="space-y-2">
        <Label htmlFor="givenName">First Name</Label>
        <Input
          id="givenName"
          placeholder="e.g. Max"
          value={givenName}
          onChange={(e) => {
            setGivenName(e.target.value);
            setGivenNameError(null);
          }}
          disabled={isSubmitting}
        />
        {givenNameError && (
          <p className="text-sm text-destructive">{givenNameError}</p>
        )}
      </div>

      {/* Last Name */}
      <div className="space-y-2">
        <Label htmlFor="surname">Last Name</Label>
        <Input
          id="surname"
          placeholder="e.g. Mustermann"
          value={surname}
          onChange={(e) => {
            setSurname(e.target.value);
            setSurnameError(null);
          }}
          disabled={isSubmitting}
        />
        {surnameError && (
          <p className="text-sm text-destructive">{surnameError}</p>
        )}
      </div>

      {/* External employee marker — prepends the configured prefix to the
          UPN so external identities are recognisable at a glance. Disabled
          until an External Account Prefix exists in Settings. */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="isExternal" className="font-normal">
            External employee
          </Label>
          <Switch
            id="isExternal"
            checked={isExternal}
            onCheckedChange={setIsExternal}
            disabled={!externalPrefix || isSubmitting}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {externalPrefix
            ? `The sign-in name gets the prefix "${externalPrefix}." so the account is identifiable as belonging to an external employee.`
            : "Set an External Account Prefix in Settings → Governance → Naming Conventions to enable this."}
        </p>
      </div>

      {/* Live UPN/DisplayName preview. Shown without a usable domain too, so the
          availability check and the re-send stay reachable. */}
      {upnLocal && (
        <div className="rounded-md bg-muted p-3 space-y-1">
          <div className="text-xs text-muted-foreground">Preview:</div>
          <div className="text-sm">
            <span className="font-medium">DisplayName:</span>{" "}
            {previewDisplayName}
          </div>
          {/* break-all: the UPN is a single token with no spaces, so the
              default wrapping rules would let a long one overflow the dialog. */}
          <div className="text-sm font-mono break-all">
            <span className="font-medium font-sans">UPN:</span> {previewUpn || `${upnLocal}@…`}
          </div>
          <p className="text-xs text-muted-foreground">
            Domain from{" "}
            {isAdmin ? (
              <Link to="/settings" className="underline underline-offset-2">
                Settings → Admin Onboarding
              </Link>
            ) : (
              "Settings → Admin Onboarding"
            )}
          </p>
          {upnError && (
            <p className="text-sm text-destructive mt-1">{upnError}</p>
          )}
          {/* Live availability — green when free, red when the UPN is taken */}
          {!upnError && checking && (
            <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking
              availability…
            </p>
          )}
          {!upnError && !checking && exists && (
            <>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-destructive">
                <XCircle className="h-3.5 w-3.5 shrink-0" /> This name already
                exists as {listUpns(existing)}.
              </p>
              {/* The way out of the dead end: name what the re-send does and
                  where the mail lands, so the operator can see before clicking
                  that the pass goes to the right mailbox. */}
              <p className="mt-1 text-xs text-muted-foreground">
                Re-sending the onboarding mail issues a{" "}
                <strong className="font-medium">new</strong> Temporary Access
                Pass and invalidates the existing one.
                {recipientEmail
                  ? ` It is sent to ${recipientEmail}.`
                  : " Select the owning Office user to set the recipient."}
              </p>
            </>
          )}
          {!upnError && !checking && !exists && existingQuery.isError && (
            <p className="mt-1 text-sm text-amber-600 dark:text-amber-400">
              Availability could not be checked. Create checks again before it
              creates anything.
            </p>
          )}
          {!upnError && !checking && !exists && !existingQuery.isError && (
            <p className="mt-1 flex items-center gap-1.5 text-sm text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" /> Available
            </p>
          )}
        </div>
      )}
      {/* No usable domain: say why, and create stays disabled below (the
          re-send does not need one). */}
      {accountDomain.error && (
        <p className="text-sm text-destructive">{accountDomain.error}</p>
      )}

      <Separator />

      {/* Optional onboarding-mail recipient override */}
      <div className="space-y-2">
        <Label htmlFor="notificationEmail">Notification email (optional)</Label>
        <p className="text-xs text-muted-foreground">
          The onboarding mail with the Temporary Access Pass is sent to this
          address instead of the manager&apos;s mailbox. Use this when the
          manager has no mailbox (e.g. in non-production tenants). The address
          is also stored as the account&apos;s alternate email, so Microsoft
          admin notifications (billing, service, security) reach it.
        </p>
        <Input
          id="notificationEmail"
          type="email"
          placeholder={selectedManager?.mail ?? "e.g. iam-team@contoso.com"}
          value={notificationEmail}
          onChange={(e) => setNotificationEmail(e.target.value)}
          disabled={isSubmitting}
        />
      </div>

      <Separator />

      {/* Group selection (optional, multiple) — the account joins every
          selected group, typically the targeting handle that scopes it into
          the admin Conditional Access policies. The combobox acts as an
          "adder": it never holds a value, each pick is appended below. */}
      <div className="space-y-2">
        <Label>Groups (optional)</Label>
        <p className="text-xs text-muted-foreground">
          {canResend
            ? "Not used when re-sending an onboarding mail — the existing account keeps its group memberships."
            : "The new admin account is added to each selected security group, e.g. the one that scopes it into your admin Conditional Access policies (phishing-resistant sign-in). The owner sets up their security info on first sign-in with the Temporary Access Pass."}
        </p>
        {selectedGroups.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selectedGroups.map((group) => (
              <Badge key={group.id} variant="secondary" className="gap-1 pr-1">
                {group.displayName}
                {/* type="button": inside the form a bare button would submit it */}
                <button
                  type="button"
                  onClick={() =>
                    setSelectedGroups((prev) => prev.filter((g) => g.id !== group.id))
                  }
                  disabled={isSubmitting}
                  className="ml-0.5 rounded-sm p-0.5 hover:bg-muted"
                  aria-label={`Remove ${group.displayName}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}
        <AsyncSearchCombobox<AdminAccountGroup>
          value={null}
          onChange={(group) => {
            if (!group) return;
            setSelectedGroups((prev) =>
              prev.some((g) => g.id === group.id) ? prev : [...prev, group]
            );
          }}
          useSearch={useGroupSearch}
          disabled={isSubmitting}
          placeholder="Add a security group..."
          inputPlaceholder="Type a group name to search..."
          emptyText="No security groups found. Type at least 3 characters to search."
          itemBadge={(group) =>
            selectedGroups.some((g) => g.id === group.id) ? (
              <Badge variant="outline" className="text-xs">
                Added
              </Badge>
            ) : null
          }
        />
        {!canResend && selectedGroups.length === 0 && (
          <Alert>
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              No group selected. The account is only covered by admin
              Conditional Access policies that target it another way (for
              example a dynamic group on the admin UPN suffix).
            </AlertDescription>
          </Alert>
        )}
      </div>

      <Separator />

      {/* Live step indicator — a create can take a while (TAP issuance waits
          on directory replication), so show what's happening instead of a
          silent, hung-looking spinner. */}
      {isSubmitting && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          <span>{progress ?? "Working…"}</span>
        </div>
      )}

      {/* Form actions */}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          Cancel
        </Button>
        {/* Not disabled while the availability probe runs: submitting into a
            stale check lands in the create path, whose step-0 guard re-checks
            authoritatively and says the account already exists. */}
        <DisabledReason reason={submitHold}>
          <Button type="submit" disabled={isSubmitting || submitHold !== null}>
            {canResend ? (
              <>
                <Mail className="mr-2 h-4 w-4" />
                Resend Onboarding Mail
              </>
            ) : (
              "Create Admin Account"
            )}
          </Button>
        </DisabledReason>
      </div>
    </form>
  );
}
