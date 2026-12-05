import { describe, it, expect, vi, beforeEach } from "vitest";
import { GraphApiError } from "@/lib/errors";

const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }));

const { notifyGraphRefusal } = await import("@/lib/graphErrorToast");

/** Build a GraphApiError the way executeGraphFetch does. */
function graphError(status: number, code: string, message = "") {
  return new GraphApiError(status, { error: { code, message } });
}

beforeEach(() => toastError.mockClear());

describe("notifyGraphRefusal", () => {
  it("shows a 403 as a permission problem", () => {
    notifyGraphRefusal(graphError(403, "Authorization_RequestDenied"));

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0][0]).toBe("Permission denied");
  });

  it("names the DIRECTORY ROLE when that is the actual cause", () => {
    // Both causes are 403 and look identical from outside, but need opposite
    // fixes — activating a PIM role vs granting admin consent. Sending the
    // admin to the wrong screen is the failure this title prevents.
    notifyGraphRefusal(
      graphError(403, "Authentication_RequestFromUnsupportedUserRole", "User is not in the allowed roles"),
    );

    expect(toastError.mock.calls[0][0]).toBe("Directory role required");
  });

  it("shows a 401 as an expired session, not a permission problem", () => {
    notifyGraphRefusal(graphError(401, "InvalidAuthenticationToken"));

    expect(toastError.mock.calls[0][0]).toBe("Session expired");
  });

  it("stays silent for errors that are not refusals", () => {
    // A 404 or a 500 is a broken thing, already rendered as an error state by
    // the page. Toasting it too would be noise.
    notifyGraphRefusal(graphError(404, "Request_ResourceNotFound"));
    notifyGraphRefusal(graphError(500, "ServiceNotAvailable"));
    notifyGraphRefusal(graphError(429, "TooManyRequests"));

    expect(toastError).not.toHaveBeenCalled();
  });

  it("ignores anything that is not a Graph error", () => {
    notifyGraphRefusal(new Error("network down"));
    notifyGraphRefusal("boom");
    notifyGraphRefusal(undefined);

    expect(toastError).not.toHaveBeenCalled();
  });

  it("collapses identical refusals onto one toast id", () => {
    // Opening a page fires several queries at once; one missing consent must
    // not produce a stack of identical popups.
    notifyGraphRefusal(graphError(403, "Authorization_RequestDenied"));
    notifyGraphRefusal(graphError(403, "Authorization_RequestDenied"));

    const [first, second] = toastError.mock.calls;
    expect(first[1].id).toBe(second[1].id);
  });

  it("keeps distinct problems on distinct toasts", () => {
    notifyGraphRefusal(graphError(403, "Authorization_RequestDenied"));
    notifyGraphRefusal(graphError(401, "InvalidAuthenticationToken"));

    expect(toastError.mock.calls[0][1].id).not.toBe(toastError.mock.calls[1][1].id);
  });

  it("carries the actionable message as the description", () => {
    notifyGraphRefusal(
      graphError(403, "Authentication_RequestFromUnsupportedUserRole", "User is not in the allowed roles"),
    );

    expect(toastError.mock.calls[0][1].description).toContain("NOT a missing API permission");
  });
});
