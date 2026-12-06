import { Badge } from "@/components/ui/badge";
import type { AccountCategory } from "@/types/cloudUser";

/** Color scheme per account category */
const categoryStyles: Record<AccountCategory, string> = {
  "Admin Account": "bg-purple-100 text-purple-700 border-purple-200 hover:bg-purple-100",
  Guest: "bg-blue-100 text-blue-700 border-blue-200 hover:bg-blue-100",
  "Cloud Member": "bg-zinc-100 text-zinc-700 border-zinc-200 hover:bg-zinc-100",
  Unknown: "border-dashed text-muted-foreground",
};

/** Badge displaying the account category with a distinct color */
export function UserTypeBadge({ category }: { category: AccountCategory }) {
  return (
    <Badge
      variant="outline"
      className={`text-xs ${categoryStyles[category]}`}
      title={
        category === "Unknown"
          ? "Not known yet: the admin-account naming or who holds a T0 or T1 role has not been read, so admin accounts cannot be told apart from the rest."
          : undefined
      }
    >
      {category}
    </Badge>
  );
}
