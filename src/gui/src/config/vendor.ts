/**
 * Vendor & product identity — single source of truth for company info,
 * product branding, legal URLs, and support contacts shown in the UI.
 *
 * Centralised here so that future white-label / customer-specific builds
 * only need to touch this file (not the components that render the info).
 *
 * Legal links point to junis.de; update here if the URL structure on the
 * corporate website changes.
 */

// Product logos imported via Vite's asset pipeline so the bundler can
// hash + version them for cache-busting. The mark-only variant is used
// in compact UI chrome (sidebar header) where the product name appears
// as adjacent text; the full variant carries the wordmark itself and is
// used in the pre-auth splash where it stands alone as the hero element.
import logoMarkUrl from "@/assets/IDemFlow_logo_wo_name.png";
import logoFullUrl from "@/assets/IDemFlow_logo.png";

export interface VendorAddress {
  street: string;
  zip: string;
  city: string;
  country: string;
}

export interface VendorContacts {
  /** General support inbox — shown to admins on the About page */
  support: string;
  /** Sales / commercial inbox — used for purchase / licensing questions */
  sales?: string;
  /** Security / responsible disclosure contact */
  security?: string;
  /** Data protection / GDPR contact */
  privacy?: string;
}

export interface VendorLegalLinks {
  /** §5 DDG "Impressum" (mandatory) */
  imprint: string;
  /** DSGVO privacy notice */
  privacyPolicy: string;
  /** AGB / Terms (optional — leave empty to hide) */
  terms?: string;
  /** Data Processing Agreement template (optional) */
  dpa?: string;
}

export interface VendorInfo {
  /** Legal company name incl. "GmbH", "AG", … */
  legalName: string;
  /** Short display name shown in UI chrome */
  shortName: string;
  /** Company website (root URL) */
  website: string;
  address: VendorAddress;
  /** Commercial register entry (Handelsregister) */
  registrationCourt: string;
  registrationNumber: string;
  /** VAT identification number (§27a UStG) */
  vatId: string;
  /** Authorised representatives (Geschäftsführung) */
  managingDirectors: string[];
  contacts: VendorContacts;
  legal: VendorLegalLinks;
}

export interface ProductInfo {
  /** Customer-facing product name */
  name: string;
  /** Short tagline shown on login screen & about page */
  tagline: string;
  /** SemVer — injected at build time from package.json */
  version: string;
  /** Build date (ISO 8601) — injected at build time */
  buildDate: string;
  /** Short git commit hash — injected at build time, may be "dev" locally */
  commitHash: string;
  /** SPDX identifier of the open-source license the sources are published under */
  licenseSpdx: string;
  /** Public source repository (GitHub) */
  repository: string;
  /** Mark-only logo (no wordmark) — used next to the product name in the sidebar */
  logoMark: string;
  /** Full logo with wordmark — stands alone on the pre-auth splash */
  logoFull: string;
}

/** junis GmbH — vendor identity for the IDemFlow product */
export const VENDOR: VendorInfo = {
  legalName: "junis GmbH",
  shortName: "junis",
  website: "https://junis.de",
  address: {
    street: "Auf der Reide 53",
    zip: "40468",
    city: "Düsseldorf",
    country: "Deutschland",
  },
  registrationCourt: "Amtsgericht Düsseldorf",
  registrationNumber: "HRB 100239",
  vatId: "DE361747776",
  managingDirectors: [
    "Daniel Hepe",
    "Thaddäus Ebert",
    "Lukas Lohrsträter",
  ],
  contacts: {
    support: "support@junis.de",
  },
  legal: {
    imprint: "https://www.junis.de/pages/impressum.html",
    privacyPolicy: "https://www.junis.de/pages/datenschutz.html",
  },
};

/**
 * Product metadata. Version & build info are replaced at build time via
 * Vite `define` (see vite.config.ts) — do NOT hardcode them here.
 */
export const PRODUCT: ProductInfo = {
  name: "IDemFlow",
  tagline: "The Entra admin center shows you everything. IDemFlow shows you what matters.",
  version: __APP_VERSION__,
  buildDate: __BUILD_DATE__,
  commitHash: __COMMIT_HASH__,
  // IDemFlow is published as open source. Changing the license means changing
  // it HERE, in the LICENSE file at the repo root, in the "license" field of
  // src/gui/package.json and in the badge in README.md — nowhere else.
  licenseSpdx: "AGPL-3.0-only",
  repository: "https://github.com/junisconsulting/IDemFlow",
  logoMark: logoMarkUrl,
  logoFull: logoFullUrl,
};

/** Convenience: formatted copyright line, e.g. "© 2026 junis GmbH" */
export function copyrightLine(): string {
  return `© ${new Date().getFullYear()} ${VENDOR.legalName}`;
}

/** Convenience: one-line address used in compact contexts */
export function formatAddress(): string {
  const { street, zip, city, country } = VENDOR.address;
  return `${street}, ${zip} ${city}, ${country}`;
}
