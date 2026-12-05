import { useHomeAccount } from "@/hooks/useHomeAccount";
import { Sun, Moon, Monitor } from "lucide-react";
import { LoginButton } from "@/components/auth/LoginButton";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useTheme } from "@/contexts/ThemeContext";
import { TenantSwitcher } from "@/components/tenants/TenantSwitcher";

/** App header with logged-in user info and sign-out button (no app title -- sidebar has it) */
export function Header() {
  const account = useHomeAccount();
  const { theme, setTheme } = useTheme();

  const NEXT_THEME = { light: "dark", dark: "system", system: "light" } as const;
  const THEME_ICONS = { light: Sun, dark: Moon, system: Monitor };
  const IconComponent = THEME_ICONS[theme];

  return (
    <header className="border-b bg-background">
      <div className="flex h-16 items-center justify-end px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-4">
          {/* Active-tenant switcher — hides itself when only the home
              tenant is connected, so the single-tenant UI is unchanged. */}
          <TenantSwitcher />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setTheme(NEXT_THEME[theme])}
            title={`Switch to ${NEXT_THEME[theme]} mode`}
          >
            <IconComponent className="h-4 w-4" />
          </Button>
          {account && (
            <>
              <span className="hidden text-sm text-muted-foreground sm:inline">
                {account.name ?? account.username}
              </span>
              <Separator orientation="vertical" className="h-6" />
            </>
          )}
          <LoginButton />
        </div>
      </div>
    </header>
  );
}
