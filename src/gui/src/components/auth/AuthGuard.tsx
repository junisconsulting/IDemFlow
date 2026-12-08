import { useMsal } from "@azure/msal-react";
import { InteractionStatus } from "@azure/msal-browser";
import { LoginButton } from "@/components/auth/LoginButton";
import { PRODUCT, VENDOR, copyrightLine } from "@/config/vendor";
import { customerLogoSrc, useBranding } from "@/hooks/useBranding";
import { signedInAccount } from "@/lib/adminApi";

/**
 * Wraps content so it only renders once THIS shell's MSAL client holds the
 * home account's ID token (`signedInAccount`), not merely when some account
 * is cached: msal-react's AuthenticatedTemplate counts an account the other
 * shell's client signed in, whose ID token this client cannot send. Otherwise
 * the splash, whose Sign in starts this shell's own sign-in. The account list
 * is read from the instance on every render, because msal-react's account
 * state ignores a newly cached ID token; `useMsal` re-renders on every
 * interaction change, which is how the shell appears after sign-in. Nothing
 * renders while MSAL starts up (the same rule as msal-react's templates), so
 * no route redirect can drop a redirect response before MSAL has read it.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { instance, inProgress } = useMsal();
  // Optional customer logo — rendered above the product mark on the
  // pre-auth splash so the deployment's customer is visible before login.
  // Falls back gracefully when no logo is stored (no hash until
  // /api/branding returns, which keeps the splash flicker-free).
  const branding = useBranding();
  const customerLogo = customerLogoSrc(branding.customerLogoHash);
  const customerLogoAlt = branding.customerLogoAltText || "Customer logo";

  if (inProgress === InteractionStatus.Startup) return null;
  if (signedInAccount(instance.getAllAccounts())) return <>{children}</>;
  if (inProgress === InteractionStatus.HandleRedirect) return null;

  return (
    <div className="relative flex min-h-screen items-center justify-center px-4">
      <div className="flex w-full max-w-md flex-col items-center gap-8 text-center">
        {/* Customer branding — small "Deployed for" affordance above the
            product mark. The product mark remains prominent so the user
            sees what tool they are about to authenticate into; the
            customer logo identifies the specific deployment. */}
        {customerLogo && (
          <div className="flex flex-col items-center gap-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Deployed for
            </p>
            <img
              src={customerLogo}
              alt={customerLogoAlt}
              className="max-h-12 w-auto max-w-[200px] object-contain"
            />
          </div>
        )}

        {/* Product identity — first thing a customer sees before login.
            The full logo carries the wordmark, so no separate <h1> is
            needed; the tagline stays as the secondary descriptor. The
            <h1> is preserved as a visually-hidden heading so screen
            readers still get a level-1 landmark on this splash. */}
        <div className="flex flex-col items-center gap-4">
          <img
            src={PRODUCT.logoFull}
            alt={PRODUCT.name}
            className="h-24 w-auto object-contain"
          />
          <h1 className="sr-only">{PRODUCT.name}</h1>
          <p className="text-sm text-muted-foreground">
            {PRODUCT.tagline}
          </p>
        </div>

        <div className="space-y-3">
          <LoginButton />
          <p className="text-xs text-muted-foreground">
            Sign in with your Microsoft work or school account
          </p>
        </div>
      </div>

      {/* Vendor / version footer — transparency about who built the
          software the customer is about to authenticate into. */}
      <footer className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-1 px-4 py-6 text-[11px] text-muted-foreground">
        <div>
          {copyrightLine()} ·{" "}
          <a
            href={VENDOR.website}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground hover:underline"
          >
            {VENDOR.website.replace(/^https?:\/\//, "")}
          </a>{" "}
          ·{" "}
          <span className="font-mono">v{PRODUCT.version}</span>
        </div>
      </footer>
    </div>
  );
}
