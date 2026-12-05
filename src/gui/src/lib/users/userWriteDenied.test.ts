import { describe, expect, it } from "vitest";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { USER_WRITE_DENIED, userWriteError } from "@/lib/users/userWriteDenied";

const denied = new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "Insufficient privileges to complete the operation." } });

describe("userWriteError", () => {
  it("names the directory right instead of admin consent for a refused write", () => {
    for (const write of ["disable", "enable", "delete"] as const) {
      const msg = getErrorMessage(userWriteError(denied, write));
      expect(msg).toBe(USER_WRITE_DENIED[write]);
      expect(msg).toContain(`microsoft.directory/users/${write}`);
      expect(msg).not.toMatch(/consent/i);
    }
  });

  it("leaves every other error as it was", () => {
    const notFound = new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "" } });
    const otherForbidden = new GraphApiError(403, { error: { code: "Authentication_RequestFromUnsupportedUserRole", message: "" } });
    expect(userWriteError(notFound, "disable")).toBe(notFound);
    expect(userWriteError(otherForbidden, "delete")).toBe(otherForbidden);
  });
});
