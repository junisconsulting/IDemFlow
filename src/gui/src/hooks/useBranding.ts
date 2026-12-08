import { useQuery } from "@tanstack/react-query";

/** The part of GET /api/branding the sign-in splash and the sidebar show. */
export interface Branding {
  /** Short hash of the stored customer logo; "" when none is stored. */
  customerLogoHash?: string;
  customerLogoAltText?: string;
}

/**
 * The instance's customer branding, readable before sign-in.
 *
 * GET /api/branding is public and returns only an allowlist of branding
 * keys; the full instance config (GET /api/config) needs a signed-in user, so
 * the splash cannot read it. Plain `fetch`, not adminFetch: there is no ID
 * token yet. A failed read shows the splash without a customer logo — the
 * product mark carries the page on its own. Logo upload, removal and the
 * settings import invalidate the ["branding"] query, so the new hash shows at once.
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

/**
 * The image URL of the stored customer logo, or undefined when none is stored.
 * The hash in the query string changes with every upload, which lets the
 * route be cached for a year without ever showing an old logo.
 */
export function customerLogoSrc(hash: string | undefined): string | undefined {
  return hash ? `/api/branding/logo?v=${encodeURIComponent(hash)}` : undefined;
}
