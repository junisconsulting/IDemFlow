import { GraphApiError } from "@/lib/errors";

/** The three account writes on the Users list. */
export type UserWrite = "disable" | "enable" | "delete";

/** Who may act on whom, per Microsoft's "Who can perform sensitive actions" table and its restricted management AU page. */
const TARGET_NOTE =
  "User Administrator reaches only some accounts: one that holds a higher admin role, or is a member or owner of a role-assignable group, takes Privileged Authentication Administrator or Global Administrator, and one in a restricted management administrative unit takes a role assigned on that unit.";

/**
 * What the admin reads when Graph refuses an account write. The generic mapping
 * points at admin consent, but User.ReadWrite.All is consented here: the usual
 * cause is the admin's own directory right, or a target that right does not reach.
 * Named as the right, not a role, because a custom role can carry it too.
 */
export const USER_WRITE_DENIED: Record<UserWrite, string> = {
  disable: `Disabling needs the directory permission microsoft.directory/users/disable, for example through the User Administrator role; if it is eligible for you in PIM, activate it first. ${TARGET_NOTE}`,
  enable: `Enabling needs the directory permission microsoft.directory/users/enable, for example through the User Administrator role; if it is eligible for you in PIM, activate it first. ${TARGET_NOTE}`,
  delete: `Deleting needs the directory permission microsoft.directory/users/delete, for example through the User Administrator role; if it is eligible for you in PIM, activate it first. ${TARGET_NOTE} Microsoft also documents that deleting an account with a privileged admin role through an app needs Directory.AccessAsUser.All, which IDemFlow does not request: delete such an account in the Microsoft Entra admin center.`,
};

/** The error to rethrow: a refusal (403 Authorization_RequestDenied) becomes its sentence, anything else stays as it was. */
export function userWriteError(err: unknown, write: UserWrite): unknown {
  return err instanceof GraphApiError && err.status === 403 && err.body?.error?.code === "Authorization_RequestDenied"
    ? new Error(USER_WRITE_DENIED[write])
    : err;
}
