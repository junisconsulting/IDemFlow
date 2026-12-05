import { CheckCircle, Circle, PauseCircle, XCircle, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { AutomationStatus } from "@/types/automation";

interface AutomationStatusBadgeProps {
  status: AutomationStatus;
}

/** Visual style map for each automation status — icon, label, and color classes */
const STATUS_CONFIG: Record<
  AutomationStatus,
  { icon: React.ReactNode; label: string; className: string }
> = {
  enabled: {
    icon: <CheckCircle className="mr-1 h-3 w-3" />,
    label: "Enabled",
    className: "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200",
  },
  disabled: {
    icon: <PauseCircle className="mr-1 h-3 w-3" />,
    label: "Disabled",
    className: "bg-amber-100 text-amber-700 hover:bg-amber-100 border-amber-200",
  },
  failed: {
    icon: <XCircle className="mr-1 h-3 w-3" />,
    label: "Failed",
    className: "bg-red-100 text-red-700 hover:bg-red-100 border-red-200",
  },
  running: {
    icon: <Loader2 className="mr-1 h-3 w-3 animate-spin" />,
    label: "Running",
    className: "bg-blue-100 text-blue-700 hover:bg-blue-100 border-blue-200",
  },
  not_configured: {
    icon: <Circle className="mr-1 h-3 w-3" />,
    label: "Not Configured",
    className: "bg-zinc-100 text-zinc-500 hover:bg-zinc-100 border-dashed border-zinc-300",
  },
};

/** Color-coded badge showing the current status of an automation workflow */
export function AutomationStatusBadge({ status }: AutomationStatusBadgeProps) {
  const config = STATUS_CONFIG[status];

  return (
    <Badge className={config.className}>
      {config.icon}
      {config.label}
    </Badge>
  );
}
