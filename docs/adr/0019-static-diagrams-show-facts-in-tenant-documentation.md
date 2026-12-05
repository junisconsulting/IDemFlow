# Static diagrams show facts in the tenant documentation

2026-11-26 · Accepted

The tenant documentation ([ADR 0015](0015-tenant-documentation-published-through-plain-git.md))
shows facts as tables, and an optional LLM adds illustrations of design intent
([ADR 0016](0016-llm-draws-illustrations-only-in-tenant-documentation.md)). Admins grasp a
Conditional Access policy faster as a picture than as a seven-column row, so facts whose meaning
lies in a relationship or a flow are now also drawn: by code, from the snapshot, without an LLM.
The same state gives the same bytes, so a picture changes in Git only when the tenant did.

The first two are one diagram per Conditional Access policy (who and what it covers, under which
conditions, with which grant and session controls, include and exclude side by side) and one
direction diagram for the cross-tenant access defaults. The policy diagram is a port of junis's
own Conditional Access visualizer browser extension: its model and layout code is plain
JavaScript without a DOM, so it runs headless; junis holds its copyright, so it is relicensed
under IDemFlow's licence, and the Fluent icons it carries keep their MIT notice.

A diagram is drawn as SVG and committed as PNG through the pipeline the illustrations already use
(resvg-js with the bundled Roboto): Azure DevOps wikis do not list SVG as an image format, an SVG
renders with whatever fonts the reader has, and the PDF needs a raster image anyway. Tenant text
enters the SVG only as escaped text nodes.

What gets drawn follows one rule: draw a relationship, flow or structure a table can only list,
or a pattern a dense table hides, and only when it can be drawn deterministically from the model.
Never redraw a small table, never draw what changes on every run (counts, dates, member numbers),
never draw what needs a browser or sends names to an LLM. Every picture keeps a text twin on the
same page, because a PNG cannot be searched, read aloud or diffed.

## Considered options

- **Mermaid.** Rejected: the PDF is built without a browser and could not show it; the Azure
  DevOps wiki supports only part of Mermaid and each host draws with its own version; tenant
  names inside diagram source widen the injection surface.
- **The LLM draws the policy diagrams.** Rejected: ADR 0016 keeps names away from the LLM, and a
  policy diagram without its excluded accounts has lost its point; a large tenant would need
  hundreds of calls whose pictures differ on every call; a wrong picture misstates security.
- **SVG committed as the picture.** Rejected for the reasons above; the SVG stays an intermediate.
- **Sharing one module between the extension and IDemFlow.** Not possible today: the extension
  has no build step and cannot import a package, so the code is copied and the copies may drift
  (backlog).
