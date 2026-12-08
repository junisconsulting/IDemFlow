import { Header } from "@/components/layout/Header";
import { PauseBanner } from "@/components/layout/PauseBanner";
import { Sidebar } from "@/components/layout/Sidebar";
import { Toaster } from "@/components/ui/sonner";
import { useRedirectFailureToast } from "@/lib/redirectFailure";

/** Top-level layout shell: sidebar + header + main content area + toast container */
export function AppShell({ children }: { children: React.ReactNode }) {
  useRedirectFailureToast();
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      {/* min-w-0: a wide table scrolls inside its own container instead of widening the page and squeezing the sidebar */}
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <PauseBanner className="mb-6" />
          {children}
        </main>
      </div>
      <Toaster richColors closeButton />
    </div>
  );
}
