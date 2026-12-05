# One public container image on GHCR, pulled directly by Azure App Service

2026-11-16 · Accepted

Until now every operator built their own image from a checkout, because the client and tenant
ids used to be baked into the web app at build time. The web app takes them from the backend at
start since `GET /api/auth-config` (B1), so one image fits every instance. IDemFlow now publishes
that image to `ghcr.io/junisconsulting/idemflow:X.Y.Z` from the release tag, and the Azure App
Service deployment script points a Linux web app at it. The web app pulls a public image
anonymously: no registry of the customer's own, no pull credentials, no role assignment, and an
update is a tag change. Every customer runs the same artifact the release smoke checked.

Publishing an image conveys the program under AGPL § 4, so the image carries `LICENSE` from the
first push on.

Accepted risk: a GHCR tag can be pushed again. The workflow refuses to, but a push by hand or with a
leaked token reaches every web app on that tag at its next restart, platform maintenance included,
and the deployment script's version check does not notice. The fix is pinning `linuxFxVersion` to
the digest GHCR returns for the tag, once a run in a test tenant shows App Service accepts
`image@sha256:…`.

Rejected: building the image per customer in an Azure Container Registry, through ACR Tasks from
PowerShell or `az acr build` (an extra resource and a build in every customer subscription, and
every customer's image is a different artifact); deploying the code without a container onto App
Service's Node runtime (no registry at all, but a second runtime path the release smoke does not
cover, and Node on the operator's machine). A customer whose policy admits only its own registry
mirrors the public image with `Import-AzContainerRegistryImage`; the script does not build for it.
ADR 0011 amends this: the script deploys from a customer's registry and builds into it from a
checkout, as an option beside the public image.
