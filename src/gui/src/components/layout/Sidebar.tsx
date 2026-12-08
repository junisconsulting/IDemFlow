import { NavLink, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  FolderClosed,
  AppWindow,
  Building2,
  Settings,
  Menu,
  X,
  Timer,
  ChevronDown,
  Shield,
  Layers,
  ListChecks,
  Lock,
  KeyRound,
  ScanEye,
  UserCheck,
  UserSearch,
  GitCompare,
  Library,
  Laptop,
  Network,
  ArrowLeftRight,
  Globe,
  SearchCheck,
  Eye,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useState } from "react";
import { PRODUCT, VENDOR, copyrightLine } from "@/config/vendor";
import { useSettings } from "@/contexts/SettingsContext";
import { customerLogoSrc, useBranding } from "@/hooks/useBranding";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";

/** A single navigation link */
interface NavItem {
  to: string;
  icon: LucideIcon;
  label: string;
}

/** A collapsible group of navigation links */
interface NavGroup {
  icon: LucideIcon;
  label: string;
  children: NavItem[];
}

/** Top-level entries, core areas first: apps, then identities, then the jobs
 *  that keep them clean. Guests and admin accounts are tabs of the Users list. */
const navItems: NavItem[] = [
  { to: "/", icon: LayoutDashboard, label: "Dashboard" },
  { to: "/app-registrations", icon: AppWindow, label: "App Registrations" },
  { to: "/enterprise-applications", icon: Building2, label: "Enterprise Apps" },
  { to: "/users", icon: Users, label: "Users" },
  { to: "/groups", icon: FolderClosed, label: "Groups" },
  { to: "/automations", icon: Timer, label: "Scheduled Jobs" },
];

/** Tiering nav group — how the tenant protects its T0 objects, then the tier data */
const tieringGroup: NavGroup = {
  icon: Shield,
  label: "Tiering",
  children: [
    { to: "/tiering/protection", icon: Lock, label: "T0 Protection" },
    { to: "/tiering/assignments", icon: UserCheck, label: "Role Assignments" },
    { to: "/tiering/roles", icon: ListChecks, label: "Role Classification" },
    { to: "/tiering", icon: Layers, label: "Overview" },
  ],
};

/** More tools — the frozen areas (CLAUDE.md "Product Focus"), collapsed by
 *  default so the core areas above lead the navigation. */
const moreToolsGroup: NavGroup = {
  icon: Wrench,
  label: "More tools",
  children: [
    { to: "/devices", icon: Laptop, label: "Devices" },
    { to: "/scim", icon: ArrowLeftRight, label: "SCIM" },
    { to: "/app-proxy", icon: Globe, label: "App Proxy" },
    { to: "/access", icon: UserSearch, label: "Access Analyzer" },
    { to: "/permission-check", icon: SearchCheck, label: "Permission Check" },
    { to: "/permission-watch", icon: Eye, label: "Permission Watch" },
    { to: "/configuration/baselines", icon: Library, label: "Baselines" },
    { to: "/configuration", icon: GitCompare, label: "Drift Overview" },
    { to: "/tiering/pim", icon: KeyRound, label: "PIM Overview" },
    { to: "/tiering/ca", icon: ScanEye, label: "CA Audit" },
  ],
};

/** Tenants — multi-tenant connector. Top-level entry because the active
 *  tenant is global context that every other page inherits. */
const tenantsItem: NavItem = {
  to: "/tenants",
  icon: Network,
  label: "Tenants",
};

/** Every link target in the sidebar, Settings included, for the active-link match */
const allTargets = [
  ...navItems,
  ...tieringGroup.children,
  ...moreToolsGroup.children,
  tenantsItem,
].map((item) => item.to).concat("/settings");

/** Left sidebar navigation with route-aware active highlighting */
export function Sidebar() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [tieringExpanded, setTieringExpanded] = useState(false);
  const [moreToolsExpanded, setMoreToolsExpanded] = useState(false);
  const location = useLocation();

  // Optional customer logo — when configured, it sits to the left of the
  // product mark with a vertical separator. Coexistence (not replacement)
  // is intentional: admins must still know which tool they're in when
  // contacting support, and the product mark is the visual cue for that.
  const { settings } = useSettings();
  // Instance-settings entries are for IDemFlow admins only — the domain
  // pages above stay open to every admin, Entra authorizes those.
  const isIdemflowAdmin = useIsIdemflowAdmin();
  // The hash comes from the public branding read, which upload and removal
  // invalidate, so a new logo shows without a reload.
  const customerLogo = customerLogoSrc(useBranding().customerLogoHash);
  const customerLogoAlt = settings.customerLogoAltText || "Customer logo";

  /** The link the current page belongs to: the longest target that matches the
   *  path, so Overview (/tiering) stays unlit on /tiering/pim under More tools */
  const activeTo = allTargets
    .filter(
      (to) =>
        location.pathname === to || location.pathname.startsWith(`${to}/`)
    )
    .reduce<string | undefined>(
      (best, to) => (!best || to.length > best.length ? to : best),
      undefined
    );

  /** Check if a given route is the currently active page */
  const isActive = (to: string) => to === activeTo;

  /** Check if any child in a nav group is active */
  const isGroupActive = (group: NavGroup) =>
    group.children.some((child) => isActive(child.to));

  /** Keep groups expanded when any child is active */
  const tieringGroupIsActive = isGroupActive(tieringGroup);
  const showTieringChildren = tieringExpanded || tieringGroupIsActive;

  const moreToolsGroupIsActive = isGroupActive(moreToolsGroup);
  const showMoreToolsChildren = moreToolsExpanded || moreToolsGroupIsActive;

  const linkClasses = (to: string) => {
    const active = isActive(to);
    return `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
      active
        ? "bg-primary/10 text-primary"
        : "text-foreground/75 hover:bg-muted hover:text-foreground"
    }`;
  };

  const groupHeaderClasses = (active: boolean) =>
    `flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors cursor-pointer select-none ${
      active
        ? "text-primary"
        : "text-foreground/75 hover:bg-muted hover:text-foreground"
    }`;

  const renderNavItem = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      onClick={() => setMobileOpen(false)}
      className={linkClasses(item.to)}
    >
      <item.icon className="h-4 w-4" />
      {item.label}
    </NavLink>
  );

  const vendorFooter = (
    <>
      <div className="font-medium text-foreground">
        {PRODUCT.name}{" "}
        <span className="font-mono text-muted-foreground">v{PRODUCT.version}</span>
      </div>
      <div className="truncate">{copyrightLine()}</div>
    </>
  );

  const navContent = (
    <>
      {/* Main navigation — scrollable so Settings stays pinned at bottom */}
      <nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-4">
        {navItems.map(renderNavItem)}

        {/* Separator before Tiering */}
        <Separator className="my-2" />

        {/* Tiering collapsible group */}
        <button
          type="button"
          className={groupHeaderClasses(tieringGroupIsActive)}
          onClick={() => setTieringExpanded((prev) => !prev)}
          aria-expanded={showTieringChildren}
        >
          <tieringGroup.icon className="h-4 w-4" />
          <span className="flex-1 text-left">{tieringGroup.label}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${
              showTieringChildren ? "rotate-0" : "-rotate-90"
            }`}
          />
        </button>

        {showTieringChildren && (
          <div className="ml-3 flex flex-col gap-1">
            {tieringGroup.children.map(renderNavItem)}
          </div>
        )}

        {/* Separator before More tools */}
        <Separator className="my-2" />

        {/* More tools collapsible group (frozen areas), collapsed by default */}
        <button
          type="button"
          className={groupHeaderClasses(moreToolsGroupIsActive)}
          onClick={() => setMoreToolsExpanded((prev) => !prev)}
          aria-expanded={showMoreToolsChildren}
        >
          <moreToolsGroup.icon className="h-4 w-4" />
          <span className="flex-1 text-left">{moreToolsGroup.label}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${
              showMoreToolsChildren ? "rotate-0" : "-rotate-90"
            }`}
          />
        </button>

        {showMoreToolsChildren && (
          <div className="ml-3 flex flex-col gap-1">
            {moreToolsGroup.children.map(renderNavItem)}
          </div>
        )}

        {/* Tenants — multi-tenant connector entry. Connecting a tenant is
            instance configuration; the tenant SWITCHER in the header stays
            available to everyone. */}
        {isIdemflowAdmin && renderNavItem(tenantsItem)}
      </nav>

      {/* Settings — pinned at the bottom for IDemFlow admins, never scrolls away */}
      {isIdemflowAdmin && (
        <div className="shrink-0 border-t px-3 py-3">
          <NavLink
            to="/settings"
            onClick={() => setMobileOpen(false)}
            className={linkClasses("/settings")}
          >
            <Settings className="h-4 w-4" />
            Settings
          </NavLink>
        </div>
      )}

      {/* Vendor / version footer — permanent product identity so admins and
          customers always know what they're running and who built it. For
          IDemFlow admins it clicks through to the About tab in Settings;
          everyone else gets the same block without a link they can't follow. */}
      {isIdemflowAdmin ? (
        <NavLink
          to="/settings"
          onClick={() => setMobileOpen(false)}
          className="shrink-0 border-t px-4 py-3 text-[11px] leading-tight text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={`${PRODUCT.name} v${PRODUCT.version} — ${VENDOR.legalName}`}
        >
          {vendorFooter}
        </NavLink>
      ) : (
        <div
          className="shrink-0 border-t px-4 py-3 text-[11px] leading-tight text-muted-foreground"
          title={`${PRODUCT.name} v${PRODUCT.version} — ${VENDOR.legalName}`}
        >
          {vendorFooter}
        </div>
      )}
    </>
  );

  return (
    <>
      {/* Mobile toggle button */}
      <Button
        variant="ghost"
        size="icon"
        className="fixed left-4 top-4 z-50 lg:hidden"
        onClick={() => setMobileOpen(!mobileOpen)}
      >
        {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
      </Button>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar panel */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r bg-sidebar transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {/* Logo / app title — customer logo (when configured) sits left of
            the product mark with a vertical separator. The product mark
            remains so admins always know which tool they're in. */}
        <div className="flex h-16 items-center gap-3 border-b px-5">
          {customerLogo && (
            <>
              {/* min-w-0 lets flexbox shrink the customer logo when the row
                  would overflow the fixed sidebar width — the product mark
                  and name keep their natural minimum, so the sidebar edge
                  never paints over them. */}
              <img
                src={customerLogo}
                alt={customerLogoAlt}
                className="min-w-0 max-h-7 w-auto max-w-[88px] object-contain"
              />
              <Separator orientation="vertical" className="h-6" />
            </>
          )}
          <img
            src={PRODUCT.logoMark}
            alt=""
            className="h-7 w-7 object-contain"
          />
          <span className="text-sm font-semibold">{PRODUCT.name}</span>
        </div>

        {navContent}
      </aside>
    </>
  );
}
