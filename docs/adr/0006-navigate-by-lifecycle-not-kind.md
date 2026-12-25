# Navigate by lifecycle, not by Kind; derive Assistant context from one relation graph

Status: Proposed

DotCode started as a single user's tool, and its top-level views follow that user's needs: Library, Services, Models, Unmanaged. These tabs mix three axes: origin (Library vs Unmanaged), lifecycle (Services), and one specific Kind (Models). If every new Kind gets its own tab, the UI and backend grow with each Kind, and Models means nothing to users who do not run local LLMs.

## Decision

- **Two top-level views.** *Library* lists every installed or observed Component, whatever its Kind. *Services* lists running units. Models and Unmanaged become Library filters (`kind:model`, `origin:unmanaged`), not tabs.
- **A Service is a runtime facet of a Library Component, not a peer category.** ADR 0004 already says a service references a `cli` and may reference Models. A Library Card shows its Services; a Service row links back to its Card.
- **There is one relation graph and no hand-written pairwise links.** The edges are `Service --runs--> Component` and `Service --uses--> Component[]` (Models, files, ports). DotCode derives them from Receipts and unit identity, never from AI guesses. Removal guards ("cannot uninstall while a service depends on it") query the same graph.
- **Assistant context is a generic graph walk.** Attaching any item sends that node plus its neighbours one hop away, rendered the same way for every Kind (name, Kind, state, management rights). Adding a Kind changes no context code.

## Alternatives considered

- **Keep one tab per Kind.** This is simple for one user but grows linearly with Kinds. Cross-links between them grow with the square of the number of Kinds, which makes them hard to maintain.
- **Merge Services into Library entirely.** Running state changes faster than installation state, and users often want to scan "what is running" across all Components, so Services stays a separate view.

## Consequences

- The current UI keeps working until open-sourcing. Do this migration before the first public release.
- The Models backend (registration in `DOTCODE_MODELS`) stays as it is. Only its navigation changes.
- GLOSSARY needs a short entry for "relation graph" once this ADR is accepted.
