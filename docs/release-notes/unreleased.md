# Unreleased

## Added
- **Claude on Microsoft Foundry can draw the Tenant Documentation's pictures with a Foundry API key.** Under *Illustrations* → *Claude on Microsoft Foundry*, the job's new *Foundry authentication* chooses between *Backend identity* (as before, the default: a role on the Foundry resource, nothing stored) and *API key*, the resource's key stored under Settings → Connection → Claude for illustrations or set as `BACKEND_FOUNDRY_API_KEY`. The key is stored like the Anthropic API key: shown only as *Key stored*, left out of the settings export, locked when its environment variable is set.
- **The API permission picker names the leaner choice for three broad Graph application permissions.** Under `Group.Read.All`, `GroupMember.Read.All` and `User.Read.All` it says what each reads beyond `Group.ReadBasic.All`, `GroupMember.ReadBasic.All` and `User.ReadBasic.All`, and that the narrower one is enough if the app needs only that. `Group.Read.All` also reads the conversations of every Microsoft 365 group.

## Changed
- **Settings → Connection shows all three ways to Claude on one card.** The *Anthropic API* card is now *Claude for illustrations (tenant documentation)*: it names Foundry with the backend identity (nothing to store, with a link to the setup), Foundry with an API key and Anthropic with an API key, and holds the two key fields. Until now it looked as if an Anthropic key were required.
- **The baseline texts follow the writing rules of ASD-STE100 (Simplified Technical English).** The summaries and the "Why this posture" texts of every baseline area, on the Baselines and Drift Overview pages and in the Tenant Documentation, now use short sentences, one statement per sentence and one term for one thing ("Conditional Access policy", "Microsoft Entra admin center"). The settings and what they check are unchanged. The next Tenant Documentation run commits the changed pages once and, when pictures are switched on, redraws the pictures of the areas once, because a picture is redrawn when the text it explains changes.
- **A Conditional Access policy's page in the Tenant Documentation opens with a short sentence and a list.** The sentence says what the policy does to a sign-in ("This policy requires multifactor authentication."), the list says whom and what it covers: users and their exceptions, resources or user actions, each condition, and the session controls. The one long sentence before grew with every included or excluded object. The first run after the update commits once as *new page layout*.
- **The Tenant Documentation's run history names two Foundry causes it used to miss.** A backend identity without the role Cognitive Services User, which Foundry answers with 401 `PermissionDenied`, is now named as the missing role instead of a refused token. A 429 from Foundry now adds that a deployment refusing every run needs more capacity.

## Notes

- Permissions: No new delegated scopes or application permissions.
- Data: DATA_DIR and settings exports carry over unchanged; a job that names no Foundry authentication keeps signing in with the backend identity.
