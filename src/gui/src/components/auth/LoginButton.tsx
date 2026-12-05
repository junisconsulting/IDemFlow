import { useMsal } from "@azure/msal-react";
import { Button } from "@/components/ui/button";
import { LogIn, LogOut } from "lucide-react";
import {
  ADMIN_ACCOUNT_READ_SCOPES,
  SELF_SERVICE_PATH,
  SELF_SERVICE_SIGN_IN_SCOPES,
  isSelfServicePath,
} from "@/config/authConfig";
import { signedInAccount } from "@/lib/adminApi";

/**
 * Login/Logout button that adapts to the current authentication state.
 * Signed in means what AuthGuard means: this shell's client holds the home
 * account's ID token, so the splash offers Sign in even while the other
 * shell's account is cached. Scopes and the sign-out landing page follow the
 * shell, which main.tsx picked from the same path test at page load: the
 * self-service registration holds only User.Read for sign-in, and its
 * registered redirect URI is `{origin}/me`.
 */
export function LoginButton() {
  const { instance } = useMsal();
  const isAuthenticated = signedInAccount(instance.getAllAccounts()) !== undefined;
  const selfService = isSelfServicePath(window.location.pathname);

  const handleLogin = () => {
    instance.loginRedirect({
      scopes: selfService ? SELF_SERVICE_SIGN_IN_SCOPES : ADMIN_ACCOUNT_READ_SCOPES,
      // Force the Microsoft account picker: on AAD-joined devices Entra
      // otherwise silently signs in the ambient workforce account, which
      // the enterprise app's assignment requirement then rejects.
      prompt: "select_account",
    });
  };

  const handleLogout = () => {
    instance.logoutRedirect({
      postLogoutRedirectUri: window.location.origin + (selfService ? SELF_SERVICE_PATH : ""),
    });
  };

  if (isAuthenticated) {
    return (
      <Button variant="outline" size="sm" onClick={handleLogout}>
        <LogOut className="mr-2 h-4 w-4" />
        Sign out
      </Button>
    );
  }

  return (
    <Button onClick={handleLogin}>
      <LogIn className="mr-2 h-4 w-4" />
      Sign in with Microsoft
    </Button>
  );
}
