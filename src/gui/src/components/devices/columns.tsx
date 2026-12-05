import { createColumnHelper } from "@tanstack/react-table";
import type { Row } from "@tanstack/react-table";
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Ban,
  Play,
  Trash2,
  ExternalLink,
  RotateCcw,
  Loader2,
  Monitor,
  Smartphone,
  Laptop,
  Terminal,
  Cpu,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LifecycleStatusBadge } from "@/components/shared/LifecycleStatusBadge";
import { formatDate, formatRelativeTime, daysSince } from "@/lib/dateUtils";
import {
  enumFilterFn,
  dateRangeFilterFn,
  textContainsFilterFn,
  createSelectColumn,
} from "@/components/data-table";
import type { Device } from "@/types/device";

// ── Helpers ──────────────────────────────────────────────────────────────

function getOSLabel(os: string | null): "Windows" | "macOS" | "iOS" | "Android" | "Linux" | "Other" {
  if (!os) return "Other";
  const lower = os.toLowerCase();
  if (lower.includes("windows")) return "Windows";
  if (lower.includes("macos") || lower.includes("mac os")) return "macOS";
  if (lower === "ios") return "iOS";
  if (lower === "android") return "Android";
  if (lower === "linux") return "Linux";
  return "Other";
}

function getOSIcon(os: string | null) {
  const label = getOSLabel(os);
  switch (label) {
    case "Windows":
      return <Monitor className="h-4 w-4" />;
    case "macOS":
      return <Laptop className="h-4 w-4" />;
    case "iOS":
    case "Android":
      return <Smartphone className="h-4 w-4" />;
    case "Linux":
      return <Terminal className="h-4 w-4" />;
    default:
      return <Cpu className="h-4 w-4" />;
  }
}

export function getTrustTypeLabel(
  trustType: string | null
): "Azure AD Joined" | "Hybrid Joined" | "Registered" | "Unknown" {
  if (trustType === "AzureAd") return "Azure AD Joined";
  if (trustType === "ServerAd") return "Hybrid Joined";
  if (trustType === "Workplace") return "Registered";
  return "Unknown";
}

function getComplianceLabel(isCompliant: boolean | null): string {
  if (isCompliant === true) return "Compliant";
  if (isCompliant === false) return "Non-compliant";
  return "N/A";
}

function getComplianceColor(isCompliant: boolean | null): string {
  if (isCompliant === true) return "text-emerald-600";
  if (isCompliant === false) return "text-red-600";
  return "text-muted-foreground";
}

/**
 * Wrap plain string values as { label, value } option objects, the shape
 * the DataTable enum filter (`ColumnFilterMeta`) expects.
 */
function toOptions(values: string[]): { label: string; value: string }[] {
  return values.map((v) => ({ label: v, value: v }));
}

export function renderExpandedDeviceRow(row: Row<Device>) {
  const device = row.original;
  return (
    <div className="space-y-4 p-6 bg-muted/40">
      <div className="grid grid-cols-2 gap-6">
        {/* Left column: Hardware info */}
        <div className="space-y-4">
          <div>
            <p className="text-sm font-semibold text-muted-foreground">Operating System</p>
            <p className="text-sm">{device.operatingSystem ?? "Unknown"}</p>
            {device.operatingSystemVersion && (
              <p className="text-xs text-muted-foreground">{device.operatingSystemVersion}</p>
            )}
          </div>
          {device.manufacturer && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Manufacturer</p>
              <p className="text-sm">{device.manufacturer}</p>
            </div>
          )}
          {device.model && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Model</p>
              <p className="text-sm">{device.model}</p>
            </div>
          )}
          {device.enrollmentType && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Enrollment Type</p>
              <p className="text-sm">{device.enrollmentType}</p>
            </div>
          )}
          {device.profileType && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Profile Type</p>
              <p className="text-sm">{device.profileType}</p>
            </div>
          )}
        </div>

        {/* Right column: Status & Owners */}
        <div className="space-y-4">
          <div>
            <p className="text-sm font-semibold text-muted-foreground">Compliance</p>
            <p className="text-sm">{getComplianceLabel(device.isCompliant)}</p>
          </div>
          {device.isManaged !== null && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Managed by Intune</p>
              <p className="text-sm">{device.isManaged ? "Yes" : "No"}</p>
            </div>
          )}
          {device.registeredOwners.length > 0 && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Registered Owners</p>
              <div className="space-y-1">
                {device.registeredOwners.map((owner) => (
                  <div key={owner.id} className="text-sm">
                    {owner.displayName}
                    <span className="block text-xs font-mono text-muted-foreground">
                      {owner.userPrincipalName}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {device.registrationDateTime && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Registered</p>
              <p className="text-sm">{formatDate(device.registrationDateTime)}</p>
            </div>
          )}
          {device.deletedDateTime && (
            <div>
              <p className="text-sm font-semibold text-muted-foreground">Deleted</p>
              <p className="text-sm">{formatDate(device.deletedDateTime)}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function deviceGlobalFilterFn(
  row: Row<Device>,
  _columnId: string,
  filterValue: string
): boolean {
  const lc = filterValue.toLowerCase();
  const device = row.original;

  const searchableFields = [
    device.displayName,
    device.deviceId,
    device.operatingSystem,
    device.manufacturer,
    device.model,
    ...device.registeredOwners.map((o) => o.displayName),
    ...device.registeredOwners.map((o) => o.userPrincipalName),
  ];

  return searchableFields.some((field) => field && field.toLowerCase().includes(lc));
}

// ── Column definitions ───────────────────────────────────────────────────

const columnHelper = createColumnHelper<Device>();

export interface DeviceActionCallbacks {
  onDisable: (device: Device) => void | Promise<void>;
  onEnable: (device: Device) => void | Promise<void>;
  /** `alreadyConfirmed` is set by the bulk path, which prompts once for
   *  the whole selection — without it every device prompts again. */
  onDelete: (device: Device, options?: { alreadyConfirmed?: boolean }) => void;
  onRestore: (device: Device) => void;
  onDisableAndNotify: (device: Device) => void;
  onDeleteAndNotify: (device: Device) => void;
}

export function getDeviceColumns(
  actions?: DeviceActionCallbacks,
  pendingDeviceIds?: ReadonlySet<string>
) {
  return [
    createSelectColumn<Device>((r) => r.displayName),

    columnHelper.display({
      id: "expand",
      header: () => null,
      enableHiding: false,
      cell: ({ row }) => (
        <button
          type="button"
          className="p-0"
          onClick={(e) => {
            e.stopPropagation();
            row.toggleExpanded();
          }}
          aria-label={row.getIsExpanded() ? "Collapse row" : "Expand row"}
        >
          {row.getIsExpanded() ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      ),
      enableSorting: false,
      enableColumnFilter: false,
    }),

    columnHelper.accessor("displayName", {
      header: "Display Name",
      enableHiding: false,
      cell: ({ row }) => (
        <div>
          {row.original.displayName}
          <span className="block text-xs font-mono text-muted-foreground truncate max-w-[220px]">
            {row.original.deviceId}
          </span>
        </div>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Display Name",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    columnHelper.accessor("operatingSystem", {
      header: "OS",
      cell: ({ row }) => {
        const osLabel = getOSLabel(row.original.operatingSystem);
        return (
          <div className="flex items-center gap-2">
            {getOSIcon(row.original.operatingSystem)}
            <span className="text-sm">{osLabel}</span>
          </div>
        );
      },
      filterFn: enumFilterFn,
      sortingFn: "text",
      meta: {
        displayName: "OS",
        filterMeta: {
          filterVariant: "enum" as const,
          options: toOptions(["Windows", "macOS", "iOS", "Android", "Linux", "Other"]),
        },
      },
    }),

    columnHelper.accessor("trustType", {
      header: "Trust Type",
      cell: ({ row }) => (
        <span className="text-sm">{getTrustTypeLabel(row.original.trustType)}</span>
      ),
      filterFn: (row, _columnId, filterValue: string) => {
        const trustLabel = getTrustTypeLabel(row.original.trustType);
        return trustLabel.toLowerCase() === filterValue.toLowerCase();
      },
      sortingFn: "text",
      meta: {
        displayName: "Trust Type",
        filterMeta: {
          filterVariant: "enum" as const,
          options: toOptions(["Azure AD Joined", "Hybrid Joined", "Registered", "Unknown"]),
        },
      },
    }),

    columnHelper.accessor("deviceOwnership", {
      header: "Ownership",
      cell: ({ row }) => {
        const ownership = row.original.deviceOwnership;
        if (ownership === "Company")
          return <Badge variant="secondary" className="bg-blue-100 text-blue-900">Company</Badge>;
        if (ownership === "Personal")
          return <Badge variant="outline">Personal</Badge>;
        return <span className="text-sm text-muted-foreground">–</span>;
      },
      filterFn: enumFilterFn,
      meta: {
        displayName: "Ownership",
        filterMeta: {
          filterVariant: "enum" as const,
          options: toOptions(["Company", "Personal"]),
        },
      },
    }),

    columnHelper.accessor("status", {
      header: "Status",
      cell: ({ row }) => {
        const isPending = pendingDeviceIds?.has(row.original.id);
        if (isPending) {
          return (
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              <span className="text-sm text-muted-foreground">Updating...</span>
            </div>
          );
        }
        const { id, status, trustType, deletedDateTime } = row.original;
        // A device without a trust type is hard-deleted at once: no recycle bin, no purge date.
        const hardDeleted = status === "deleted" && !trustType;
        return (
          <LifecycleStatusBadge
            status={status}
            since={hardDeleted ? undefined : { objectId: id, kind: "device", deletedDateTime }}
          />
        );
      },
      filterFn: enumFilterFn,
      meta: {
        displayName: "Status",
        filterMeta: {
          filterVariant: "enum" as const,
          options: toOptions(["enabled", "disabled", "deleted"]),
        },
      },
    }),

    columnHelper.accessor("isCompliant", {
      header: "Compliance",
      cell: ({ row }) => (
        <span className={`text-sm font-medium ${getComplianceColor(row.original.isCompliant)}`}>
          {getComplianceLabel(row.original.isCompliant)}
        </span>
      ),
      filterFn: (row, _columnId, filterValue: string) => {
        const label = getComplianceLabel(row.original.isCompliant);
        return label.toLowerCase() === filterValue.toLowerCase();
      },
      meta: {
        displayName: "Compliance",
        filterMeta: {
          filterVariant: "enum" as const,
          options: toOptions(["Compliant", "Non-compliant", "N/A"]),
        },
      },
    }),

    columnHelper.accessor("registrationDateTime", {
      header: "Registered",
      cell: ({ row }) =>
        row.original.registrationDateTime ? (
          <span className="text-sm">{formatDate(row.original.registrationDateTime)}</span>
        ) : (
          <span className="text-sm text-muted-foreground">–</span>
        ),
      filterFn: dateRangeFilterFn,
      sortingFn: "datetime",
      meta: {
        displayName: "Registered",
        filterMeta: { filterVariant: "date-range" as const, includeNever: false },
      },
    }),

    columnHelper.accessor("approximateLastSignInDateTime", {
      header: "Last Seen",
      cell: ({ row }) => {
        const dt = row.original.approximateLastSignInDateTime;
        if (!dt) {
          return <Badge variant="outline">Never</Badge>;
        }
        const days = daysSince(dt);
        const color = days === null ? "text-muted-foreground" : days > 180 ? "text-red-600" : days > 90 ? "text-amber-600" : "text-emerald-600";
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={`text-sm font-medium ${color}`}>
                {formatRelativeTime(dt)}
              </span>
            </TooltipTrigger>
            <TooltipContent>{formatDate(dt)}</TooltipContent>
          </Tooltip>
        );
      },
      filterFn: dateRangeFilterFn,
      sortingFn: "datetime",
      meta: {
        displayName: "Last Seen",
        filterMeta: { filterVariant: "date-range" as const, includeNever: true },
      },
    }),

    columnHelper.accessor((row) => row.registeredOwners.length, {
      id: "ownerCount",
      header: "Registered Owner",
      cell: ({ row }) => {
        const owners = row.original.registeredOwners;
        if (row.original.status === "deleted") {
          return <span className="text-sm text-muted-foreground">(deleted)</span>;
        }
        if (owners.length === 0) {
          return <Badge variant="outline" className="bg-amber-50 border-amber-200">No Owner</Badge>;
        }
        if (owners.length === 1) {
          return <span className="text-sm">{owners[0].displayName}</span>;
        }
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-sm">{owners[0].displayName}</span>
            </TooltipTrigger>
            <TooltipContent>
              <div className="space-y-1">
                {owners.map((o) => (
                  <div key={o.id}>
                    <p className="font-medium">{o.displayName}</p>
                    <p className="text-xs text-muted-foreground">{o.userPrincipalName}</p>
                  </div>
                ))}
              </div>
            </TooltipContent>
          </Tooltip>
        );
      },
      filterFn: textContainsFilterFn,
      sortingFn: "basic",
      meta: {
        displayName: "Registered Owner",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    columnHelper.display({
      id: "actions",
      header: () => null,
      cell: ({ row }) => {
        if (!actions) return null;
        const device = row.original;
        const isPending = pendingDeviceIds?.has(device.id);

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" disabled={isPending} aria-label={`Actions for ${device.displayName}`}>
                {isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <MoreHorizontal className="h-4 w-4" />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {device.status === "enabled" && (
                <>
                  <DropdownMenuItem onClick={() => actions.onDisable(device)}>
                    <Ban className="mr-2 h-4 w-4" />
                    Disable
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => actions.onDisableAndNotify(device)}>
                    <Ban className="mr-2 h-4 w-4" />
                    Disable & Notify
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => actions.onDelete(device)}
                    className="text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                  {/* The owner mail promises 30 days in the recycle bin, which a device without a trust type never reaches. */}
                  <DropdownMenuItem
                    disabled={!device.trustType}
                    onClick={() => actions.onDeleteAndNotify(device)}
                    className="text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete & Notify
                  </DropdownMenuItem>
                </>
              )}

              {device.status === "disabled" && (
                <>
                  <DropdownMenuItem onClick={() => actions.onEnable(device)}>
                    <Play className="mr-2 h-4 w-4" />
                    Enable
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => actions.onDelete(device)}
                    className="text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                  {/* The owner mail promises 30 days in the recycle bin, which a device without a trust type never reaches. */}
                  <DropdownMenuItem
                    disabled={!device.trustType}
                    onClick={() => actions.onDeleteAndNotify(device)}
                    className="text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete & Notify
                  </DropdownMenuItem>
                </>
              )}

              {/* A device without a trust type was hard-deleted: nothing to restore. */}
              {device.status === "deleted" && device.trustType && (
                <DropdownMenuItem onClick={() => actions.onRestore(device)}>
                  <RotateCcw className="mr-2 h-4 w-4" />
                  Restore
                </DropdownMenuItem>
              )}

              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  const url = `https://entra.microsoft.com/#view/Microsoft_AAD_Devices/DeviceDetailsMenuBlade/~/Overview/objectId/${device.id}`;
                  window.open(url, "_blank");
                }}
              >
                <ExternalLink className="mr-2 h-4 w-4" />
                Open in Entra Portal
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
      enableSorting: false,
      enableColumnFilter: false,
      enableHiding: false,
    }),
  ];
}
