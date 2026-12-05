# Optional customer registry, built from a checkout by the deployment script

2026-11-17 · Accepted 2026-11-19 · amends 0007

ADR 0007 makes the public GHCR image the one artifact every instance runs, and rejected building
per customer. That leaves no way to deploy before an image is public, or into a tenant whose policy
admits only its own registry. `Deploy-IdemFlowWebApp.ps1` therefore gains an optional second
source: with `-AcrName` the web app pulls `<registry>/idemflow:<tag>` from an Azure Container
Registry in its own subscription with its system-assigned managed identity. GHCR stays the default;
a later run without the parameter keeps the registry the web app already pulls from.

When the tag is missing from that registry, the script offers, in its one question before the first
write, to build it from the checkout it sits in with local Docker and push it. The tag is `X.Y.Z`
when HEAD is the release tag `vX.Y.Z`, else `X.Y.Z-<commit>`, and the script refuses to build from
uncommitted or untracked changes under `LICENSE`, `.dockerignore` or `src/gui`, so a tag always
names the code it holds; `-Version` accepts such a commit tag for a redeploy or rollback. It never
rebuilds or overwrites a tag. A missing registry is created (Basic, the web app's
region, RBAC-only mode, admin user off). The script assigns the web app's
identity the pull role (AcrPull, or Container Registry Repository Reader on an ABAC registry), but
never grants push rights, and refuses a network-restricted registry. It stops before the first write
when Docker does not run, when the caller may not push, or when the pull role is missing and the
caller may not assign it (it then prints the assignment for someone who may).

Considered and rejected:

- **ACR Tasks instead of local Docker.** No Docker on the admin's machine, but the script would have
  to pack the build context itself, re-implementing the `.dockerignore` allowlist that keeps token
  caches and local customer material away from any builder; Tasks are also paused on free-credit
  subscriptions and need the caller's identity on ABAC registries.
- **Pulling a private GHCR image with stored credentials, or an ACR artifact cache on GHCR.** Either
  puts a GitHub token (classic PAT, which cannot be limited to one package) into the customer's web
  app or Key Vault, and ties every new version to junis's GitHub access.
- **A free `-Image` reference.** The registry lets the script read its login server, mode and
  policies, create it, and assign the pull role; a bare image name allows none of that.
- **The registry's resource id, or a lookup by name across subscriptions (Resource Graph).** Either
  reaches a central registry in another subscription, but the id is long to type, and the index
  lags minutes behind a registry just created. The name is looked up in the web app's subscription.

Consequences: an image built this way is a different artifact from the release image, so the
release smoke does not cover it. An ABAC registry is assigned Repository Reader although App
Service documents only the AcrPull family for managed-identity pulls; the script warns, and the
health wait shows whether the pull works. Seen live 2026-12-02: a web app's system-assigned identity
pulled from an ABAC registry with Repository Reader alone.
