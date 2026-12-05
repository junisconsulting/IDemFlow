import { refusalMessage } from "@/lib/adminApi";
import { getErrorMessage } from "@/lib/errors";

/**
 * Whether this instance's settings (GET /api/config) have been read.
 *
 * Unknown is never "none": until the backend has answered, the settings
 * context still holds the shipped defaults (the "_admin" suffix, the default
 * data scope, an 8-hour TAP, backend mode "none"). A create action that ran on
 * them would apply a governance the instance never chose, so every such
 * action holds until the state is `loaded`.
 */
export type ServerConfigState =
  | { status: "loading" }
  | { status: "loaded" }
  | { status: "unreadable"; message: string };

/**
 * Read GET /api/config's answer. Only a 2xx JSON object counts as the
 * config; a refusal or an unparsable body becomes `unreadable` with the
 * backend's own sentence, so an error body is never applied as settings.
 */
export async function readServerConfig<T>(
  load: () => Promise<Response>,
): Promise<{ ok: true; config: T } | { ok: false; message: string }> {
  try {
    const res = await load();
    if (!res.ok) return { ok: false, message: await refusalMessage(res) };
    const body: unknown = await res.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { ok: false, message: "The backend answered, but not with this instance's settings." };
    }
    return { ok: true, config: body as T };
  } catch (err) {
    // Network failure, or adminFetch refusing before it sent anything.
    return { ok: false, message: getErrorMessage(err) };
  }
}

/**
 * Why an action that applies the instance's governance must wait, or null
 * when it may run. Rendered as a disabled control's tooltip (DisabledReason).
 */
export function serverConfigHold(state: ServerConfigState): string | null {
  if (state.status === "loaded") return null;
  if (state.status === "loading") return "Reading this instance's settings…";
  return (
    "This instance's settings could not be read, so this waits instead of using the shipped defaults. " +
    state.message
  );
}
