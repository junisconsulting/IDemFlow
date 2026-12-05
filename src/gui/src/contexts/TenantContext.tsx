import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  PublicClientApplication,
  type AccountInfo,
  type IPublicClientApplication,
} from "@azure/msal-browser";
import { useMsal } from "@azure/msal-react";
import { buildTenantMsalConfig } from "@/config/authConfig";
import { CLOUDS } from "@/config/clouds";
import { getAuthConfig } from "@/config/runtimeConfig";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import { useTenants } from "@/hooks/useTenants";
import type {
  ConnectedTenant,
  NewTenantInput,
  TenantUpdateInput,
} from "@/types/tenant";

/**
 * sessionStorage key for the active-tenant selection. sessionStorage
 * (not localStorage) per the admin-tool rule — the selection is
 * intentionally per-tab and cleared when the tab closes.
 */
const ACTIVE_TENANT_KEY = "entra-manager:active-tenant";

/** MSAL + endpoint session resolved for whichever tenant is currently active. */
export interface ActiveTenantSession {
  tenant: ConnectedTenant;
  /** The MSAL instance bound to this tenant's app registration. */
  instance: IPublicClientApplication;
  /** The signed-in account for this tenant, or null if not signed in. */
  account: AccountInfo | null;
  /** Cloud-specific Microsoft Graph base URL (Azure Global vs. China). */
  graphBaseUrl: string;
  /** Graph beta base URL of the same cloud. */
  graphBetaUrl: string;
  /** True for the home tenant (uses the root MsalProvider instance). */
  isHome: boolean;
}

interface TenantContextValue {
  /** All connected tenants from the backend registry. */
  tenants: ConnectedTenant[];
  /** The tenant whose objects/baseline the UI currently targets. */
  activeTenant: ConnectedTenant | null;
  isLoading: boolean;
  error: string | null;
  /** Switch the active tenant (persisted to sessionStorage). */
  setActiveTenantId: (id: string) => void;
  /** Reload the tenant list from the backend. */
  refreshTenants: () => Promise<void>;
  addTenant: (input: NewTenantInput) => Promise<ConnectedTenant>;
  updateTenant: (id: string, input: TenantUpdateInput) => Promise<ConnectedTenant>;
  removeTenant: (id: string) => Promise<void>;
  /** Interactive (popup) sign-in to an additional delegated tenant. */
  signInTenant: (tenantId: string) => Promise<void>;
  /** Whether the given tenant has a usable signed-in account right now. */
  isTenantSignedIn: (tenantId: string) => boolean;
  /**
   * Resolve the MSAL instance + account + Graph endpoint for the active
   * tenant. Consumed by useGraphFetch — every Graph call routes through it.
   */
  resolveActiveSession: () => Promise<ActiveTenantSession>;
}

const TenantContext = createContext<TenantContextValue | null>(null);

/** Access the multi-tenant context. Throws if used outside <TenantProvider>. */
export function useTenantContext(): TenantContextValue {
  const ctx = useContext(TenantContext);
  if (!ctx) {
    throw new Error("useTenantContext must be used within <TenantProvider>.");
  }
  return ctx;
}

/**
 * Stable cache-key segment for the active tenant, used to scope TanStack
 * Query keys per tenant (e.g. ["cloudUsers", tenantKey]). The list queries
 * cache their data for the whole session, so two tenants must never share
 * a cache entry — switching tenants switches the key and loads fresh data.
 *
 * While the backend tenant registry is still loading, `activeTenant` is
 * null and every Graph call falls back to the HOME tenant session (see
 * resolveActiveSession). The key mirrors that fallback: null and the home
 * tenant both map to "home", so the registry finishing its load does not
 * flip the key and trigger a duplicate full fetch.
 */
export function useActiveTenantKey(): string {
  const { activeTenant } = useTenantContext();
  return activeTenant && !activeTenant.isHomeTenant ? activeTenant.id : "home";
}

/**
 * The active tenant's real Entra tenant GUID — never the "home"
 * sentinel that `useActiveTenantKey` returns.
 *
 * Use this to key state that is stored per DIRECTORY rather than per
 * cache entry: the Conditional Access governance store holds policy
 * snapshots and break-glass account ids, which are meaningless in any
 * other tenant, so "home" would silently merge the home tenant's
 * configuration with a nameless bucket.
 *
 * While the registry is still loading (or if it failed), this is the
 * home tenant's id from the auth config — the same fallback
 * `resolveActiveSession` uses, so the id always names the directory the
 * Graph reads go to and per-tenant configuration is found on the first
 * render instead of reading as "not configured".
 */
export function useActiveTenantId(): string {
  const { activeTenant } = useTenantContext();
  return activeTenant?.id ?? homeTenantFallback().id;
}

/**
 * Synthetic home-tenant record, used as the fallback while the backend
 * tenant registry is still loading — or if it fails to load entirely. The home
 * tenant always exists (the app is signed into it) and always uses the
 * root MsalProvider instance + Azure Global, so its Graph access must
 * never depend on, or break because of, the /api/tenants round-trip.
 * Also used by the App Owner Attestation page, which stands outside the
 * provider.
 */
export function homeTenantFallback(): ConnectedTenant {
  let id = "";
  let clientId = "";
  try {
    const cfg = getAuthConfig();
    id = cfg.tenantId;
    clientId = cfg.clientId;
  } catch {
    /* auth config not resolved yet — still usable as the home marker */
  }
  return {
    id,
    displayName: "Home tenant",
    cloud: "global",
    clientId,
    isHomeTenant: true,
    enabled: true,
    createdAt: "",
  };
}

/**
 * Provides the connected-tenant registry, the active-tenant selection,
 * and a per-tenant MSAL instance registry.
 *
 * Each connected tenant has its own app registration (its own clientId),
 * so each gets its own PublicClientApplication. The HOME tenant reuses
 * the root instance main.tsx handed to <MsalProvider>; additional
 * tenants get lazily-created, separately-initialised instances.
 *
 * Must be rendered inside <MsalProvider> (it reads the home instance via
 * useMsal) and above anything that calls useGraphFetch.
 */
export function TenantProvider({ children }: { children: ReactNode }) {
  // The home tenant's MSAL instance is the one main.tsx created and
  // handed to <MsalProvider> — reuse it rather than building a second.
  const { instance: homeInstance } = useMsal();
  const homeAccount = useHomeAccount() ?? null;

  const {
    tenants,
    isLoading,
    error,
    refetch,
    addTenant,
    updateTenant,
    removeTenant,
  } = useTenants();

  // MSAL instances for ADDITIONAL tenants, keyed by tenant id. Refs:
  // instances must survive re-renders and never be re-created.
  const instancesRef = useRef<Map<string, IPublicClientApplication>>(new Map());
  const initPromisesRef = useRef<Map<string, Promise<IPublicClientApplication>>>(
    new Map(),
  );
  // Bumped after an interactive sign-in so consumers re-render and pick
  // up the freshly available account.
  const [signInTick, setSignInTick] = useState(0);

  const [activeTenantId, setActiveTenantIdState] = useState<string>(() => {
    try {
      return sessionStorage.getItem(ACTIVE_TENANT_KEY) ?? "";
    } catch {
      return "";
    }
  });

  const homeTenant = useMemo(
    () => tenants.find((t) => t.isHomeTenant) ?? null,
    [tenants],
  );

  // Synthetic home-tenant record (see homeTenantFallback).
  const homeFallback = useMemo(homeTenantFallback, []);

  // The active tenant is the persisted selection if it still exists,
  // otherwise the home tenant. Defaulting to home keeps the single-tenant
  // experience unchanged when no extra tenants are connected.
  const activeTenant = useMemo(() => {
    const selected = tenants.find((t) => t.id === activeTenantId);
    return selected ?? homeTenant;
  }, [tenants, activeTenantId, homeTenant]);

  const setActiveTenantId = useCallback((id: string) => {
    setActiveTenantIdState(id);
    try {
      sessionStorage.setItem(ACTIVE_TENANT_KEY, id);
    } catch {
      /* sessionStorage unavailable — the selection just won't persist */
    }
  }, []);

  /**
   * Lazily create and initialise the MSAL instance for a tenant. The
   * home tenant reuses the root MsalProvider instance; every other
   * tenant gets its own, built from its own app-registration clientId.
   * Initialisation runs once per tenant — concurrent callers share the
   * same in-flight promise.
   */
  const getOrCreateInstance = useCallback(
    async (tenant: ConnectedTenant): Promise<IPublicClientApplication> => {
      if (tenant.isHomeTenant) return homeInstance;
      const cached = instancesRef.current.get(tenant.id);
      if (cached) return cached;
      let pending = initPromisesRef.current.get(tenant.id);
      if (!pending) {
        pending = (async () => {
          const instance = new PublicClientApplication(
            buildTenantMsalConfig({
              clientId: tenant.clientId,
              tenantId: tenant.id,
              cloud: tenant.cloud,
            }),
          );
          await instance.initialize();
          instancesRef.current.set(tenant.id, instance);
          return instance;
        })();
        initPromisesRef.current.set(tenant.id, pending);
      }
      return pending;
    },
    [homeInstance],
  );

  const resolveActiveSession =
    useCallback(async (): Promise<ActiveTenantSession> => {
      const tenant = activeTenant;
      // Home tenant — and the fallback while the backend tenant registry
      // is still loading (activeTenant null) or if it failed to load.
      // The home tenant always uses the root MsalProvider instance and
      // Azure Global, so its Graph access never blocks on the registry.
      if (!tenant || tenant.isHomeTenant) {
        return {
          tenant: tenant ?? homeFallback,
          instance: homeInstance,
          account: homeAccount,
          graphBaseUrl: CLOUDS.global.graphBaseUrl,
          graphBetaUrl: CLOUDS.global.graphBetaUrl,
          isHome: true,
        };
      }
      // Additional tenants: each has its own browser MSAL instance,
      // built from its own app-registration clientId. All interactive
      // Graph access is delegated.
      const instance = await getOrCreateInstance(tenant);
      const account =
        instance.getActiveAccount() ?? instance.getAllAccounts()[0] ?? null;
      return {
        tenant,
        instance,
        account,
        graphBaseUrl: CLOUDS[tenant.cloud].graphBaseUrl,
        graphBetaUrl: CLOUDS[tenant.cloud].graphBetaUrl,
        isHome: false,
      };
      // signInTick: re-resolve after an interactive sign-in so a freshly
      // signed-in account is picked up by callers (useGraphFetch).
    }, [
      activeTenant,
      homeInstance,
      homeAccount,
      homeFallback,
      getOrCreateInstance,
      signInTick,
    ]);

  const signInTenant = useCallback(
    async (tenantId: string): Promise<void> => {
      const tenant = tenants.find((t) => t.id === tenantId);
      if (!tenant || tenant.isHomeTenant) return;
      const instance = await getOrCreateInstance(tenant);
      // User.Read is the minimal sign-in scope; feature scopes are
      // requested incrementally by acquireTokenSilent on first use.
      // select_account forces the account picker — without it Entra silently
      // reuses the device's ambient SSO account (usually the workforce user).
      const result = await instance.loginPopup({
        scopes: ["User.Read"],
        prompt: "select_account",
      });
      instance.setActiveAccount(result.account);
      setSignInTick((n) => n + 1);
    },
    [tenants, getOrCreateInstance],
  );

  const isTenantSignedIn = useCallback(
    (tenantId: string): boolean => {
      const tenant = tenants.find((t) => t.id === tenantId);
      if (!tenant) return false;
      if (tenant.isHomeTenant) return !!homeAccount;
      const instance = instancesRef.current.get(tenantId);
      if (!instance) return false;
      return instance.getAllAccounts().length > 0;
      // signInTick keeps this in sync after an interactive sign-in.
    },
    [tenants, homeAccount, signInTick],
  );

  // Pre-create MSAL instances for additional tenants so a later sign-in
  // / token call doesn't pay the initialise() cost inline.
  useEffect(() => {
    for (const tenant of tenants) {
      if (!tenant.isHomeTenant && tenant.enabled) {
        void getOrCreateInstance(tenant);
      }
    }
  }, [tenants, getOrCreateInstance]);

  const value = useMemo<TenantContextValue>(
    () => ({
      tenants,
      activeTenant,
      isLoading,
      error,
      setActiveTenantId,
      refreshTenants: refetch,
      addTenant,
      updateTenant,
      removeTenant,
      signInTenant,
      isTenantSignedIn,
      resolveActiveSession,
    }),
    [
      tenants,
      activeTenant,
      isLoading,
      error,
      setActiveTenantId,
      refetch,
      addTenant,
      updateTenant,
      removeTenant,
      signInTenant,
      isTenantSignedIn,
      resolveActiveSession,
    ],
  );

  return (
    <TenantContext.Provider value={value}>{children}</TenantContext.Provider>
  );
}
