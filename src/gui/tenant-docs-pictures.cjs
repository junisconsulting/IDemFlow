/**
 * Tenant Documentation — the pictures (spec decisions 19–28, ADR 0016).
 *
 * Claude, on the customer's Microsoft Foundry or at Anthropic, draws one explanatory SVG per
 * page from an allowlist of live design settings; this module asks for it,
 * refuses an SVG that could reach outside itself, and turns an accepted one
 * into a PNG with resvg-js and the bundled Roboto font. Whether a picture is
 * redrawn at all is decided by the engine from `pictureHash`. No I/O happens at
 * require time.
 */

const crypto = require("crypto");
const path = require("path");
const { Resvg } = require("@resvg/resvg-js");
const { NO_ANTHROPIC_KEY, NO_FOUNDRY_KEY } = require("./tenant-docs-publisher.cjs");

/** The only fonts the PNG renderer sees: system fonts stay off, so a render is the same on every host. */
const FONT_FILES = ["Roboto-Regular.ttf", "Roboto-Medium.ttf"].map((f) => path.join(__dirname, "fonts", f));

/** Width of the PNG in pixels: twice the prompt's 980-unit canvas, so text stays sharp in the wiki. */
const PNG_WIDTH = 1960;

/** Longest SVG text accepted; 16,000 output tokens stay well below it, so a longer answer is not a drawing. */
const MAX_SVG_LENGTH = 100_000;

/** Output budget per drawing; kept moderate so a non-streaming call does not run into an HTTP timeout. */
const MAX_TOKENS = 16_000;

/** Default time limit per drawing (decision 24: one picture after another, each with a limit). */
const DEFAULT_TIMEOUT_MS = 300_000;

/**
 * The system prompt of every drawing (decision 25): the junis readme graphics
 * guide's grammar with the colours of docs/design-system.md. It is part of
 * every picture's hash, so changing a word here redraws every picture once.
 */
const DRAWING_PROMPT = `You draw one explanatory illustration for a page of an organization's Microsoft Entra ID documentation. Identity administrators and auditors read the page; the page's tables carry the exact settings, the picture explains the design behind them at a glance.

INPUT
The user message names the page and gives the live design settings of that area as JSON, plus the rationale of the chosen security posture. Draw the live state exactly as given. Do not judge it, do not mark anything as drift or as missing, and do not add anything the input does not say.

WHAT TO SHOW
- Explain architecture and design: what is allowed and what is blocked, which kinds or methods are in use, how the parts relate, why the design was chosen and what it protects against (take the "why" from the rationale).
- Translate settings into what they mean for people, e.g. "Sign-in with phishing-resistant passkeys" rather than the name of a property.
- Never write configuration names, property names, JSON keys, setting or variable descriptions, policy names, group names, user names, tenant names, ids, GUIDs or e-mail addresses. Never invent any.
- No vendor logos or product icons: draw simple pictograms of your own from lines and basic shapes.
- All text in English. Short labels, one idea per element. End with one takeaway sentence centred under the drawing.

LAYOUT
- viewBox 980 wide, height as the content needs (at most 1200); width and height attributes equal to the viewBox.
- Outer rounded rectangle (rx 16) in the canvas colour with a border; the picture carries its own background.
- A header strip: a small kicker naming what the picture shows (13px, weight 500).
- Cards: white, rx 12, border; title 15px weight 500; subtitle 12px muted. Pills (rx half the height) for options and chips. Arrows between cards with one shared marker, stroke 2.
- A sequence goes left to right; options side by side; three cards are 290 wide, four 212.

COLOURS (only these, always written as #RRGGBB)
- canvas #f7f7f7, card #ffffff, border #b8b8b8, divider inside a card #ececec
- title #303030, body text #242424, muted text #6b6b6b
- accent for icons, arrows and numbers #1e40af, accent fill #dbeafe with border #93c5fd
- allowed / protected: text #047857, fill #d1fae5, border #a7f3d0
- caution: text #92400e, fill #fef3c7, border #fcd34d
- blocked / risk: text #991b1b, fill #fee2e2, border #fca5a5
- Where the page shows administrative tiers: Tier 0 uses the risk colours, Tier 1 the caution colours, Tier 2 the accent colours.
- Colour never carries meaning alone: pair it with a word (Allowed, Blocked, Caution).
- Text uses only Latin letters, digits and basic punctuation; ticks, crosses and arrows are drawn as shapes (paths), never as text characters.

TEXT
- font-family "Roboto, sans-serif", set once in a <style> block; weights 400 and 500 only.
- Nothing smaller than 12px. Text does not wrap: estimate 0.55 × font size per character, leave 10% slack, and use a second <text> element for a second line. Escape & < > in text.
- The first child of <svg> is a <title> with one full sentence describing the picture.

HARD RULES (an answer that breaks one is discarded)
- Answer with exactly one self-contained SVG document and nothing else: no prose, no code fence, no XML declaration.
- No <script>, no <foreignObject>, no <image>, no event-handler attributes (onload, onclick, …), no DOCTYPE or ENTITY.
- No external references of any kind: every href and every url(…) points to a fragment in the same document (#id), and no web fonts, no data: URIs.
- Keep the SVG under 30,000 characters.`;

/** A drawing that could not be made; its message is a sentence for the run history, never holding the token. */
class PictureError extends Error {
  constructor(message) {
    super(message);
    this.name = "PictureError";
  }
}

/** JSON with every object's keys sorted, so the same input gives the same text whatever order it was built in */
function canonicalJson(value) {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
      : v,
  );
}

/** The hash that decides whether a picture is redrawn: prompt and input together (decision 22) */
function pictureHash(input) {
  return crypto.createHash("sha256").update(DRAWING_PROMPT + canonicalJson(input)).digest("hex");
}

/**
 * Why an SVG from the LLM is refused, or null when it may be rendered
 * (decision 20a). This is a security boundary: resvg-js draws a local file
 * named by `<image href="/path">` into the PNG. The checks run on the raw text
 * and reject rather than strip, with or without a namespace prefix of any
 * name (XML allows non-ASCII prefixes such as `é:href`); a false positive
 * only costs the placeholder.
 */
function checkSvg(svg, maxLength = MAX_SVG_LENGTH) {
  if (typeof svg !== "string" || !/<(?:[\w.-]+:)?svg[\s>]/i.test(svg)) return "it holds no <svg> element";
  if (svg.length > maxLength) return `it is longer than ${maxLength} characters`;
  if (/<!DOCTYPE|<!ENTITY/i.test(svg)) return "it declares a DOCTYPE or an ENTITY";
  if (/<(?:[^\s=:<>"'/]+:)?script\b/i.test(svg)) return "it contains a <script> element";
  if (/<(?:[^\s=:<>"'/]+:)?foreignObject\b/i.test(svg)) return "it contains a <foreignObject> element";
  if (/\s(?:[^\s=:<>"'/]+:)?on[a-z]+\s*=/i.test(svg)) return "it contains an event-handler attribute";
  if (/\s(?:[^\s=:<>"'/]+:)?href\s*=\s*(["'])(?!#)/i.test(svg)) return "it references something outside the picture (href)";
  // CSS can reference outside the document too (url() in style); same rule as href
  if (/url\((?!\s*["']?#)/i.test(svg)) return "it references something outside the picture (url())";
  return null;
}

/**
 * Render an SVG to a PNG with the bundled Roboto font and no system fonts.
 * Refuses an SVG that fails checkSvg, so no caller can skip the security
 * check; throws on malformed XML (resvg is the parse gate, decision 28).
 * The diagrams drawn by code pass their own width and length cap (visuals
 * spec 28); every other check applies to them too.
 */
function svgToPng(svg, { width = PNG_WIDTH, maxLength = MAX_SVG_LENGTH } = {}) {
  const refused = checkSvg(svg, maxLength);
  if (refused) throw new PictureError(`The illustration was refused: ${refused}.`);
  const resvg = new Resvg(svg, {
    font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: "Roboto", sansSerifFamily: "Roboto" },
    fitTo: { mode: "width", value: width },
  });
  return resvg.render().asPng();
}

/**
 * The two places Claude runs (Anthropic key spec 1, 13): the name error
 * sentences start with, the Messages API address and the API version. An API
 * key goes on `x-api-key`, the form Anthropic's raw-HTTP examples use (its SDKs
 * send it as Bearer from API version 2026-10-21 on, which works too), on
 * Foundry as at Anthropic (Foundry key spec 12); a Foundry token goes as
 * Bearer. Anthropic is reached on its fixed host only, Foundry only on the
 * resource address every run checks first (validateTenantDocParameters), and
 * no redirect is followed, so neither credential can go anywhere else.
 */
const PROVIDERS = {
  foundry: {
    short: "Foundry",
    url: (endpoint) => new URL("/anthropic/v1/messages", endpoint),
    version: "2023-06-01",
  },
  anthropic: {
    short: "Anthropic",
    url: () => new URL("https://api.anthropic.com/v1/messages"),
    version: "2026-10-21",
  },
};

/** Where an admin stores both API keys (Foundry key spec 16) */
const KEY_SETTINGS = "Settings → Connection → Claude for illustrations";

/** The run-history sentence for a refused Foundry call, with the setup step for a setup error (decision 28); 401 and 403 name the way it signed in (Foundry key spec 13) */
function foundryErrorMessage(status, model, body, apiKey) {
  const setup = "see the setup page, section Tenant documentation";
  if (status === 401 && apiKey) return `401 from Foundry: the API key was refused; check that it belongs to the endpoint's resource, or replace it under ${KEY_SETTINGS}.`;
  if (status === 403 && apiKey) return `403 from Foundry: the resource refused the API key, for example because key access is turned off on it; ${setup}.`;
  // Without the role Foundry answers 401 PermissionDenied, not 403 (seen live 2026-12-11).
  if (status === 403 || (status === 401 && /"PermissionDenied"/.test(body))) {
    return `${status} from Foundry: the backend identity has no inference role on the Foundry resource (Cognitive Services User; after a refusal a new assignment took more than eight minutes to apply), ${setup}.`;
  }
  if (status === 401) return `401 from Foundry: the backend identity's token was refused; check the endpoint (https://<resource>.services.ai.azure.com), ${setup}.`;
  if (status === 404) return `404 from Foundry: no deployment named "${model}" at this endpoint, ${setup}.`;
  // A deployment at minimum capacity refused every picture with 429 (seen live 2026-12-11).
  if (status === 429) return "429 from Foundry: the rate limit was reached; the next run tries again. If every run gets it, raise the deployment's capacity in Foundry.";
  return `${status} from Foundry: ${body.slice(0, 300)}`;
}

/** The run-history sentence for a refused Anthropic call, read from its status and error body (Anthropic key spec 14, 15) */
function anthropicErrorMessage(status, model, body) {
  let error = {};
  try {
    error = JSON.parse(body)?.error ?? {};
  } catch {
    // Not JSON (a proxy's page): only the status and the text are left.
  }
  const message = String(error.message ?? "");
  const settings = KEY_SETTINGS;
  if (status === 401) return `401 from Anthropic: the API key was refused; replace it under ${settings}.`;
  if (status === 403) return "403 from Anthropic: the API key may not use this; check its workspace's settings in the Claude Console.";
  if (status === 404) return `404 from Anthropic: there is no model named "${model}", or it was retired; change the model in the job.`;
  if (status === 429 && error.details?.error_code === "enforced_spend_limit_reached") {
    return "429 from Anthropic: the organization's monthly spend limit is reached; runs draw again once it resets or is raised.";
  }
  if (status === 429) return "429 from Anthropic: the rate limit was reached; the next run tries again.";
  if (status === 400 && /usage limits/i.test(message)) return "400 from Anthropic: a spend limit set in the Claude Console is reached; runs draw again once it resets or is raised.";
  if (status === 400 && /not scoped to a workspace/i.test(message)) {
    return `400 from Anthropic: the API key is not scoped to one workspace; create a key for a single workspace and store it under ${settings}.`;
  }
  if (status === 529) return "529 from Anthropic: the service is overloaded; the next run tries again.";
  return `${status} from Anthropic: ${body.slice(0, 300)}`;
}

/**
 * Ask Claude (Messages API) for the picture of one page and return its SVG
 * text: on Microsoft Foundry with the backend identity's Entra token
 * (decision 26) or the Foundry API key from Settings (Foundry key spec 6), or
 * at Anthropic with the Anthropic API key from Settings (Anthropic key spec 13).
 * `apiKey` says whether `credential` is an API key; at Anthropic it always is.
 * `model` is the Foundry deployment or the Anthropic model. The SVG is NOT
 * checked here: the caller runs checkSvg and svgToPng. Every failure is a
 * PictureError whose message never carries the credential.
 */
async function drawPicture({ provider = "foundry", apiKey = provider === "anthropic", endpoint, model, credential, title, input, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const { short, url, version } = PROVIDERS[provider];
  /** Text with the credential cut out: an error body, and a fetch error that quotes a refused header value (Anthropic key spec 16) */
  const masked = (text) => String(text).split(credential).join(apiKey ? "[key]" : "[token]");
  if (!credential) {
    throw new PictureError(
      provider === "anthropic"
        ? NO_ANTHROPIC_KEY
        : apiKey
          ? NO_FOUNDRY_KEY
          : "No token for Foundry: the backend identity could not get one, see the setup page, section Tenant documentation.",
    );
  }
  let response;
  try {
    response = await fetchImpl(url(endpoint), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { "x-api-key": credential } : { Authorization: `Bearer ${credential}` }),
        "anthropic-version": version,
      },
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        system: DRAWING_PROMPT,
        messages: [{ role: "user", content: `Page: ${title}\n\nLive design settings and posture rationale (JSON):\n${canonicalJson(input)}` }],
      }),
      // A redirect would carry x-api-key to its target (fetch strips only Authorization); neither API redirects.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err && err.name === "TimeoutError") throw new PictureError(`${short} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
    // fetch says only "fetch failed"; the reason (a refused redirect, DNS, TLS) is in err.cause.
    throw new PictureError(`${short} could not be reached: ${masked(err?.cause?.message || err?.message || err)}`);
  }
  if (!response.ok) {
    const body = masked(await response.text().catch(() => ""));
    throw new PictureError((provider === "anthropic" ? anthropicErrorMessage : foundryErrorMessage)(response.status, model, body, apiKey));
  }
  const answer = await response.json().catch(() => null);
  if (!answer || !Array.isArray(answer.content)) throw new PictureError(`${short} answered without a message.`);
  if (answer.stop_reason === "max_tokens") throw new PictureError("The illustration was cut off at the output limit.");
  if (answer.stop_reason === "refusal") throw new PictureError("The model declined to draw the illustration.");
  // Only text blocks: a thinking block may come first
  const text = answer.content.filter((b) => b && b.type === "text").map((b) => b.text).join("");
  const start = text.search(/<svg[\s>]/i);
  const end = text.lastIndexOf("</svg>");
  if (start < 0 || end < start) throw new PictureError("The answer holds no SVG.");
  return text.slice(start, end + "</svg>".length);
}

module.exports = { DRAWING_PROMPT, PictureError, pictureHash, checkSvg, svgToPng, drawPicture };
