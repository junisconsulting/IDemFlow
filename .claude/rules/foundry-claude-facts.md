---
paths:
  - "src/gui/tenant-docs-pictures.cjs"
  - "src/gui/tenant-docs-publisher.cjs"
  - "docs/setup/backend-identity.md"
---
Claude on Microsoft Foundry, seen live in DEV on 2026-12-11 (AIServices resource, Claude Haiku 4.5, `/anthropic/v1/messages`):

- The Anthropic route takes a Foundry key only in `x-api-key`. `api-key`, the Azure OpenAI header, answers 401 even with the right key.
- An app-only token without Cognitive Services User answers **401 `PermissionDenied`**, not 403. The message names the data action `Microsoft.CognitiveServices/accounts/AIServices/providers/action`.
- With the role assigned before the first call, the token passed at once. After a refusal, the new assignment was still refused after more than eight minutes.
- At deployment capacity 1, every picture call answered 429. One call is about 1,100 input tokens with `max_tokens` 16,000. At capacity 50, pictures were drawn.
- To deploy Claude by ARM for a live test:
  - Use api-version `2025-10-01-preview` with `properties.modelProviderData {organizationName, countryCode, industry}`. The industry is lower case, for example `technology`. `2025-06-01` drops the block and answers 400 `InvalidModelProviderData`.
  - A Private Marketplace that has not approved the offer answers 400 `UserError`.
  - Haiku 4.5 version 2 (Hosted on Azure) deploys; version 1 answers `DeploymentModelNotSupported`.
  - `Get-AzCognitiveServicesAccountModel` lists no Anthropic models.
