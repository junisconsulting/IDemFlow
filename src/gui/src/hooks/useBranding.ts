import { useQuery } from "@tanstack/react-query";

/** The part of GET /api/branding the sign-in splash shows. */
export interface Branding {
  customerLogoUrl?: string;
  customerLogoAltText?: string;
}

/**
 * The instance's customer branding, readable before sign-in.
 *
 * GET /api/branding is public and returns only an allowlist of branding
 * keys; the full instance config (GET /api/config) needs a signed-in user, so
 * the splash cannot read it. Plain `fetch`, not adminFetch: there is no ID
 * token yet. A failed read shows the splash without a customer logo — the
 * product mark carries the page on its own.
 */
export function useBranding(): Branding {
  const { data } = useQuery({
    queryKey: ["branding"],
    queryFn: async (): Promise<Branding> => {
      const res = await fetch("/api/branding");
      if (!res.ok) throw new Error(`GET /api/branding answered ${res.status}`);
      return (await res.json()) as Branding;
    },
    staleTime: Infinity,
  });
  return data ?? {};
}
