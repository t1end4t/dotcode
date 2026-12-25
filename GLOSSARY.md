# DotCode

A local dashboard for finding, installing, and managing GitHub repositories that provide CLIs, desktop apps, skills, plugins, subagents, and MCP servers for coding agents. It also manages Services, including those that run local Models. Model management is outside DotCode’s scope. Nix manages the base system; that is outside DotCode’s scope.

## Library

**Library**:
The set of Cards the user has added.
_Avoid_: catalog (use only for the storage file), collection

**Badge Library**:
A label for a repository that contains a package intended for use in other projects and has no standalone entry point. Badge Library is not a Kind; a Card with this badge can still be saved in the Library.

**Hook**:
A label for a repository that contains only standalone hooks (Git hooks or coding agent hooks), supporting scripts, and documentation. Hook is not a Kind; DotCode does not suggest a Recipe or an Install for a Card with this label.

**Card**:
A GitHub repository in the Library, including its metadata and the user’s notes. A Card is not an installation: adding or removing a Card does not install or uninstall anything.
_Avoid_: item, tool entry

**Component**:
An installable part of the repository a Card points to, with exactly one Kind. A repository can have multiple Components, such as a desktop app and a CLI.
_Avoid_: part, module, package

**Kind**:
The classification of a Component: `cli`, `desktop-app`, `skill`, `mcp`, `plugin`, or `subagent`. Hook and library are not Kinds: DotCode recognizes them but does not install them.
_Avoid_: type, category (categories are used to organize Cards)

## Installation

**Recipe**:
A description, expressed as data, of how to obtain, prepare, and make a Component available for use. It includes the source, Requirements, and the information needed to create Activation.
_Avoid_: install plan, install script

**Detector**:
The part of DotCode that examines a repository and information about the machine, then returns ranked Recipe candidates.
_Avoid_: analyzer, scanner

**Requirement**:
A program needed to install or run a Component, such as Node.js or Python. DotCode provides it for that Component without adding it to the user’s PATH.
_Avoid_: runtime, dependency

**Store**:
The location that holds installations. Each version of a Component has its own location and is not modified after installation.
_Avoid_: install dir, library (the Library is the set of Cards)

**Activation**:
What DotCode puts in place outside the Store to make an installation usable: a wrapper on PATH, a launcher, a link to a skill or subagent, an MCP configuration entry, a plugin registered with an agent, or a systemd unit for a service. A Component is **enabled** when it has Activation.
_Avoid_: deployment, link (a link is only one form of Activation)

**Receipt**:
DotCode’s record of an installed Component: the Recipe used, the exact version installed, its location in the Store, and the Activations created. A Receipt records what happened; it does not prove that what is currently on disk belongs to DotCode.
_Avoid_: install record, inventory entry

**Plan**:
A change that DotCode has prepared. The user must approve any Plan proposed by AI; AI cannot approve Plans.
_Avoid_: proposal, pending action

**Pin**:
Locks a Recipe to a specific version so DotCode does not update that Component.
_Avoid_: lock, freeze

## Local Machine

**Service**:
A background workload with its own identity, even when stopped. A Service is neither a running process nor a Component Kind. DotCode can observe a Service without managing it or knowing which Component it runs.

**Relation graph**:
The set of verified relationships that identify which Components a Service runs or uses.

**Model**:
A local LLM weights file and any companion files, such as `mmproj`, that a tool or Service can use. A Model is not a Card or a Component.
_Avoid_: weights, checkpoint

**Unmanaged**:
An existing installation that DotCode does not own. Detection alone does not make it a managed **Component**.
_Avoid_: external, foreign, legacy

**Migration**:
A deliberate transition from an **Unmanaged** installation to a **Component** installed and managed by DotCode, with an explicit decision about what happens to the original installation.
_Avoid_: import, takeover in place

**Service adoption**:
Registering an existing running **Service** in DotCode without replacing its installation or taking ownership of its configuration. Unregistering it returns it to **Unmanaged** without stopping it.

## Assistant

**Assistant pairing token**:
A secret token stored in `DOTCODE_HOME/assistant-token` (`0600`) that the user pastes into the page to access Assistant chat. The token is kept only in the page’s memory and cannot be used with `/mcp`; Codex receives a separate MCP bearer token.
_Avoid_: API key, MCP token (`mcp-token` is the token for external MCP clients)
