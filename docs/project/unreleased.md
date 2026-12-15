# Unreleased changes

## Harness Conductor integration — candidate qualification in progress

- Add a dedicated chat entry for the unchanged, pinned MIT Harness engine,
  separate from generic Tasks and external MCP runs. Capture bounded analysis or
  implementation mandates and show actual workers, gate evidence and Arbiter outcomes.
- Require exact source/baseline consent after Gate C and preserve existing file-tool
  permissions. GO grants no external-action permission. Rust owns durable history,
  source lineage and cleanup; reading/reopening history never replays execution.
- Remove misleading builtin-to-specialist portrait aliases and unused role
  placeholders from ordinary Tasks without losing identities or resumed chains.
- Capture input material as the file's lines joined by LF instead of the host
  Read window (`[path#TAG]` header and `N:` prefixes), so critic excerpts for a
  cited line N show file line N. Malformed or empty windows are refused.
- Pin the released Harness rc.7 (`e7f3918e21`) instead of the earlier rc.7
  revision `879ab27bdd`. The vendored engine differs only by its host-plugin event
  declaration; gate behaviour and record format 5 are unchanged.
- Show each run's process from the engine's process model (D7): its steps,
  gate questions and expected deliverables (D4), deliverable kinds (D3) and
  rework routes. A step and its connector show as passed only with a recorded
  passing gate decision; the current step highlights the active role (#56).
- Start every run at The Conductor (D8): one tool-less call chooses entry,
  deliverable and sources from the pinned engine's intake contract, the engine's
  shared run-request validation admits it, and the owner's purpose cannot be
  changed. The run view shows the chosen entry, reason and exact response;
  older runs keep their fixed Detective entry.
- Pin the engine of the released Conductor plugin 0.1.0-rc.8 (`3756a4953d`).
  It adds read-only process exports and shared run-request validation that later
  changes use for the process view and The Conductor's own intake. Its packages
  keep version 0.1.0-rc.7; gate behaviour and record format 5 are unchanged.
- UI has nine locale catalogs. Local API-chain, real Docker verification,
  component/controller and isolated native whole-app checks pass. Final committed
  candidate/fork qualification remains required. No live-model acceptance is claimed.

## Internal Windows candidate 0.15.7-super.1 — awaiting user acceptance

- Permanent separate Windows identity, executable, NSIS/shortcut names and
  default profiles; no PI-Desktop or development-profile migration. macOS/Linux
  identifiers and data roots are unchanged.
- Fix mixed-separator fork attachment rewrites and native Windows browse-root
  containment; make test fixtures path-portable without weakening trust guards.
- Local unsigned NSIS preparation only: no public release, tags or updaterfeed.
  Guest install/upgrade/uninstall is blocked without an existing lawful image.
  Physical dictation/generated-pet quality remain unaccepted; mixed-monitor and
  disconnect acceptance is deferred. See [candidate record](windows-internal-release/README.md).


- Mini regression coverage now includes permission denial, a missing microphone,
  provider failure/retry, recording cancellation, Discard and Open draft over
  existing text plus a real imported attachment. The isolated native harness
  records screenshot hashes and attachment identity, waits for complete window
  snapshots and scrolls the provider picker into view before opening its menu.
  These boundary fixtures do not certify physical speech or generated pet quality.

- Subagents Settings now counts unique active user handles across owned/library
  definitions without charging builtins against the 16-user budget. Builtins
  remain independently toggleable; rejected activation updates roll back.
- Conductor preserves every independent Task, including repeated roles and
  unknown user agents, while resumed chains retain one current card. Detail
  transcripts show truthful outcomes even when a child fails before output.
  Terminal Task snapshots now survive host deduplication without rewriting
  original metadata, and renderer reload restores main-owned live turns without
  redispatch. Isolated Windows Electron/provider-fixture regressions cover
  native mouse/Enter/Space, failure, cancellation, reload and full app restart.


- Super-Desktop now has a native Mini and virtual pets settings page with
  bundled Hassan, explicit None, v1/v2 animation and gaze, safe previewed
  imports, and persisted selection. A single sandboxed transparent Mini uses
  real selected-session activity, configurable show/hide shortcut, position,
  size and topmost preferences. Dictation uses the configured speech provider
  and only opens an editable draft; it never sends automatically. AI-assisted
  creation starts a confirmed normal agent task; installation remains a
  separate reviewed import. No private ChatGPT pet APIs or builtin art are used.

- Google Gemini rows send requests again. A provider row on the native
  generative-AI endpoint no longer hands pi-ai's Google adapter the internal
  response-capture `fetch` it refuses before the request leaves, custom provider
  headers still reach Google, and an adapter refusal now fails the turn instead
  of spending all ten transient retries on it (issue #1072).

- Deleting a provider no longer leaves a dangling image-generation default.
  An image default or marked candidate whose provider row is gone is dropped
  on the next settings read or write, instead of staying stored as a binding
  every generation request rejects as an unavailable model.

- Subagent topology cards and their live process rows now follow the main
  conversation's responsive width behavior: long descriptions, paths,
  commands, and summaries wrap inside the dock instead of requiring repeated
  divider dragging to read them.

- Resuming a subagent no longer selects another definition's private model
  binding. On-demand delegation permissions are checked again on the next parent
  turn, so revoking automatic delegation takes effect without restarting the runtime.
- Trusted extension cancellation now retires SDK commands, tool updates,
  subprocesses and queued or visible prompts. Late hook payload mutations are
  isolated; legitimate long commands and tools retain their runtime budget.

- Copy individual Markdown tables, download them as CSV, or expand them for
  reading without leaving the conversation.

- A stored hosted web-search record that cannot be replayed no longer fails every
  later request in that conversation: the message continues without search replay,
  so histories written before the contract change stay usable.

- Hosted web search now has a complete replay and estimation contract, including
  tool/Task continuation and restart recovery. Context rebuilding preserves
  system-prefix semantics, and structured local preparation failures no longer
  masquerade as retryable provider failures. Existing search histories need no migration.

- Trusted extension startup, shutdown, and notification handlers now have
  bounded waits. Stop cancels pending hook waits before a model request, and
  disposal ignores late results and runs shutdown once. Deferred event
  registrations now appear in plugin diagnostics.

- The Composer reasoning slider now moves smoothly to clicked or
  keyboard-selected levels, follows dragging immediately, and respects
  reduced-motion settings. Rapid clicks redirect the animation; failed saves
  restore the confirmed selection. Opening the menu no longer leaves a
  press-animation offset that jumps on the first selection.
- The reasoning slider's filled track covers the entire starting dot, so
  its left cap no longer leaves a gray half-dot exposed.
- Hovering a reasoning stop or its label highlights the corresponding label.
  Only unfilled dots brighten and enlarge; filled dots and the current thumb
  keep their appearance.
- OpenAI Codex OAuth models can now opt into provider-hosted native web search.
  The feature remains off by default and search history is replayed only for
  the same Codex model.
