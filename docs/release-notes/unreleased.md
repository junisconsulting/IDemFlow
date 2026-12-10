# Unreleased

## Changed
- **App Credential Expiry Notifications mail each app's owners together.** Until now every owner got a mail of their own and did not know who else had one, so several could renew the same secret, or each could assume another one did. Now there is one mail per app, with all its owners who can be reached by mail in "To" and the app's name in the subject; the mail asks them to agree by Reply all who replaces the credential, and names the owners it could not reach. The mail for apps without a reachable owner goes to all fallback recipients together. If you edited the subject or texts of one of the two expiry templates, they stay as they are; `{{appName}}` is now available there.
