# The LLM draws illustrations only in the tenant documentation

2026-11-25 · Accepted

Amended 2026-11-27: the Anthropic API (`api.anthropic.com`, fixed host) can draw the
illustrations instead of Foundry, chosen per job. Its key is the one stored API key: in Settings
like the GitHub App key (masked, the environment wins, left out of exports), one per instance.
Choosing it is the opt-in to a new third party: the design settings may then be processed
outside the EU (the API offers only global or US processing) and kept up to 30 days, which the
job's field says. Foundry with an API key and the OpenAI and Gemini APIs were not added: the
first serves no case the Anthropic API does not, the others need their own adapter and a prompt
proven on their models (backlog I30).

Amended 2026-12-11: Foundry with an API key is added after all, as a second way to Foundry
beside the backend identity, chosen per job. Most enterprise customers already run Claude on
Foundry, under their Azure contract and billing, and not every one can or will give the backend
identity an Azure role on the resource; the Anthropic API is a new third party to them, which
Foundry is not. The key is stored like the Anthropic key (once per instance, masked, the
environment wins, left out of exports) and goes only to a `*.services.ai.azure.com` host, since
the endpoint is typed per job.

The tenant documentation ([ADR 0015](0015-tenant-documentation-published-through-plain-git.md))
renders its pages from the baseline verify snapshot with fixed templates: per category the desired
state, the live state, the drift and the posture's rationale. Those tables are the documentation
of record. An optional LLM adds one illustration per category page and one for the home page. An
illustration explains architecture and design (which authentication methods are allowed, which
kinds of passkeys, why and what they protect against), not configuration detail: no policy, group
or setting names, no variable descriptions.

Three rules keep the illustrations from undermining the record:

- **Redrawn only when their input changed.** An LLM draws a different picture on every call, so
  redrawing on every run would make every run a commit and the history worthless as evidence.
  Each picture is stored with a hash of its input, and a run redraws only where the hash differs.
- **Marked as AI-generated**, with the tables named as authoritative, because a picture can be wrong.
- **No identities leave the tenant.** The LLM receives an allowlist of design settings per
  category (which methods are on, which grant controls are used), plus the posture rationale:
  never names, ids, UPNs or free text, because verify's own finding texts can carry UPNs and a
  scrub would miss what nobody thought of.

A picture shows the live state, not the desired one: drift is marked in the tables and a page
banner, not in the picture. When the LLM fails, is not set up correctly, or returns an SVG that
does not convert or carries script, event handlers or links, the tables are committed anyway, the
outdated picture is replaced by a placeholder and the run ends `partial`; the next run retries
because the hash still differs.

The LLM answers in SVG, which the backend converts to PNG (resvg-js, with a bundled font so the
text renders on any host) before committing: neither Azure DevOps wikis nor GitHub wikis document
SVG as an image format, while PNG works on both. The SVG is committed next to it as the source. The first
supported endpoint is the Claude Messages API on Microsoft Foundry, called with the backend
identity's Entra token (scope `https://ai.azure.com/.default`), so no API key is stored. The LLM is
off unless configured; without it the documentation is tables only.

## Considered options

- **The LLM writes the whole documentation from a tenant dump.** Rejected: prose that changes on
  every run makes every run a diff, an invented or omitted policy is a liability in a document
  auditors rely on, and a large tenant does not fit in one context window.
- **The LLM compares the new documentation with the existing one.** Rejected: Git already gives an
  exact diff.
- **Deterministic Mermaid diagrams instead of an LLM.** Not chosen: they show structure, but cannot
  explain design intent, which is what the illustrations are for. Also the fallback that was
  considered if SVG did not render; PNG made it unnecessary. Facts are drawn by code since
  [ADR 0019](0019-static-diagrams-show-facts-in-tenant-documentation.md), beside the
  illustrations, not instead of them.
- **Pseudonymised names in the pictures** ("break-glass account 1"). Superseded by leaving
  configuration names out of the pictures altogether.
