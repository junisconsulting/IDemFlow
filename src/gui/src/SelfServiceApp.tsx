import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { AppAttestationPage } from "@/pages/AppAttestationPage";

// The admin shell's query defaults (App.tsx) without its Graph refusal toast:
// the owner page reads only IDemFlow's own backend through React Query.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
  },
});

/**
 * The self-service shell, served on `/me` and `/me/…` with the IDemFlow
 * Self-Service MSAL client (main.tsx). Every user and guest of the home
 * tenant may sign in here; it carries only the owner page of App Owner
 * Attestation. No settings, no tenant registry and no sidebar: those read
 * instance stores behind the admin app. `/me` and every unknown `/me/…` path
 * lead to `/me/apps`. A link to the admin shell must be a full page load,
 * because the shell is chosen only at page load.
 */
export default function SelfServiceApp() {
  return (
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          {/* The answer buttons say why they are held (DisabledReason) */}
          <TooltipProvider>
            <AuthGuard>
              <Routes>
                <Route path="/me/apps" element={<AppAttestationPage />} />
                <Route path="*" element={<Navigate to="/me/apps" replace />} />
              </Routes>
            </AuthGuard>
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </BrowserRouter>
  );
}
