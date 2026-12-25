# Navigate by lifecycle, not by Kind; derive Assistant context from one relation graph

Status: Accepted

DotCode started as a single user's tool, and its top-level views follow that user's needs: Library, Services, Models, Unmanaged. These tabs mix three axes: origin (Library vs Unmanaged), lifecycle (Services), and one specific Kind (Models). If every new Kind gets its own tab, the UI and backend grow with each Kind, and Models means nothing to users who do not run local LLMs.

## Decision

- **Two top-level views.** *Library* shows saved Cards and offers a filtered view of detected Unmanaged installations. Detection does not create a Card or transfer ownership. *Services* lists all known Services, including stopped and observation-only units. Running state is a filter, not a requirement for appearing in Services. Available actions depend on whether DotCode manages, has adopted, or only observes the Service. Within Library, add an *Unmanaged* tab alongside *All repositories*, *Installed*, and *Not installed*. Unmanaged is not a top-level view. Model management is removed rather than moved into Library.
- **Model management is outside DotCode's scope.** A separate app can own Model discovery, registration, downloads, and testing. DotCode can still manage tools and Services that run Models. DotCode reads Model references only as evidence for Service diagnosis. It does not maintain a Model catalog or offer standalone Model attachment. This replaces the standalone Model attachment in Assistant spec #111.
- **A Service is a background workload with its own identity, not a Component Kind.** Its identity does not depend on whether it is running, whether DotCode manages it, or whether it can be linked to a Library Component. For a Service created by DotCode, setting up the unit is Activation. In v1, DotCode recognizes and manages Services at the systemd user-unit level only; it does not manage Docker containers directly.
- **There is one relation graph and no hand-written pairwise links.** The edges are `Service --runs--> Component` and `Service --uses--> Component` when the corresponding relationship is verified. Receipts and unit configuration can provide evidence; unit identity alone cannot. A Model reference is Service diagnostic evidence, not a graph node. DotCode does not infer edges from AI guesses. Removal guards query the same graph and block uninstall when a verified Service depends on the Component, even if the Service is stopped. If specific evidence suggests an unverified dependency, show that uncertainty before the user decides. An unrelated unit with unknown dependencies is not a blocker.
- **Assistant context is a generic graph walk.** Attaching an item selects context without sending a message or running an action. On send, initial context includes the attached node and its verified neighbours at most one hop away, subject to the Session's disclosure policy. Render name, Kind where applicable, state, and management rights. Read logs and Model paths only when needed for diagnosis; do not attach them automatically.

## Alternatives considered

- **Keep one tab per Kind.** This is simple for one user but grows linearly with Kinds. Cross-links between them grow with the square of the number of Kinds, which makes them hard to maintain.
- **Merge Services into Library entirely.** Running state changes faster than installation state, and users often want to scan "what is running" across all Components, so Services stays a separate view.

## Consequences

- Change navigation before the first public release. Navigation and the relation graph can ship separately.
- This changes the Model management scope in ADR 0004. Removing Model management must not delete existing Model files or break configured Services.
