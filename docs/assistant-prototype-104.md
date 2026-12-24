# Live Assistant workspace prototype · #104

**Mode: Operate.** This is a throwaway design comparison, not a runtime or permissions specification. Run `direnv exec . npm run prototype:assistant` and open `http://127.0.0.1:4173/?variant=A`. Use the floating switcher or ←/→ outside editable controls. Switches retain fixture state; reloads reset it. The regular app and original sample workspace are unchanged.

## Direction contract

- **Thesis:** An environment repair is a goal with evidence and decisions, not a transcript of commands that happened to exit successfully.
- **Visual language:** Reuse DotCode’s neutral desktop shell and bundled sans and mono faces. Separate surfaces with tone and use blue for actions, amber for pending decisions, red for failures and green for verified outcomes. Reserve monospace for commands, output and event time.
- **Story:** Start with a user goal; distinguish the failed attempt from the alternate remedy; authorize only its explicit effects; verify the original outcome.
- **First viewport:** A puts the proposal under the assistant reply, B anchors it in an event ledger with a separate inspector, C gives it a dedicated phase within a case record. Keep current action, effective configuration, stop and the approval shortcut in reach.
- **Form:** Three requested runnable studies, no selected world or permanent tokens. No design selection implied by the default URL.
- **Finish:** Inspect at desktop size and exercise decisions, recovery and scrolling before handoff. No shipping assets or design-system changes.

## Try the same tasks in each variant

1. Start with Orca at **Approval needed**. Expand the failed built-in repair. Find what stays unchanged. Open the diff, compare **Exact action** and **Bounded goal**, and approve or reject. Confirm that applying the change and verifying the launcher and fresh-shell CLI are separate events.
2. Switch to **9router service failure**. An open port responds for the wrong service. Approve the bounded foreground/loopback remedy, then use **Session settings → Simulate disconnect** before verification finishes. Switch back to Orca and return. **Reconnect** must reconcile missed updates without replaying actions or broadening permission. Confirm repeated checks identify the expected service, not just a listener.
3. Create a new fixture session. Change agent, model and effort. Look for why Native access, Auto, Full access and some model/effort choices are unavailable. Try **Read only**, then use **Stop** to cancel with the goal still unresolved. Attach context with the keyboard without sending it.

## Design tradeoffs

| Variant | What stays most legible | What it costs |
| --- | --- | --- |
| A · Conversation | Cause, recovery, approval and outcome read in one conversational sequence. Evidence is inline and collapsed. | A long transcript buries older decisions and makes the jump to current work important. |
| B · Run log | Chronological evidence stays in place while a single selected output fills the inspector. Session tabs make parallel activity easy to compare. | The side pane alternates between evidence and conversation; narrow widths reduce room for both. |
| C · Case file | Stable goal, target and ownership anchor explicit diagnosis, decision, and verification phases. Best at answering what remains unproven. | Phases flatten some chronology; follow-up chat is a separate destination. |

## Validation

Inspected all three layouts in Chromium at 1440×900 and 1280×720, with expanded evidence, open diffs and 16 long follow-up exchanges per layout. Checked both verified outcomes, disconnect/reconnect with missed updates, the read-only approval gate, rejection, Stop, keyboard switching and attachment. The review shortcut keeps a pending decision reachable after scrolling; the outcome shortcut does the same after verification. Case file repeats the reason for the remedy beside the decision so review does not require switching phases.

## Decision

The user selected **A · Conversation** as the interaction reference. The production Assistant remains a right-side panel alongside the existing app views; the full-screen prototype is not the production layout. The prototype code is a reference, not production code. [#105](https://github.com/t1end4t/dotcode/issues/105) covers the transition from the current Assistant without reopening the variant choice.

The prototype uses fixtures only: no backend, agent calls, credentials, execution, durable history or ownership changes.
