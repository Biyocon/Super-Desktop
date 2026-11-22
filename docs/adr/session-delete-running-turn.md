# ADR: Refuse session deletion during a running turn

- Status: Implemented candidate
- Related: upstream `f75d2c27e`, spec 03-runtime/01 and 03-runtime/06

## Context

A running turn or manual compaction can still write to its session. The Desktop row
action, batch action, direct host RPC, and prompt startup can overlap. A UI
check alone cannot prevent a turn from starting before deletion reaches the
host, and the host previously deleted the session row and transcript even when
its turns table still recorded a running turn.

## Decision

The host refuses `session.delete` with `CONFLICT` while the session has a
running turn. The check and deletion hold the same host RPC lock. Electron
holds the per-session operation from its active-turn check through host
deletion and sidecar disposal, and refuses a manual compaction mark before
deleting. It maps a host `CONFLICT` to `AGENT_BUSY`.
Electron also refuses project removal while any manual compaction mark is
active and prevents a new compaction from entering while a project removal is
in flight. This conservative process-wide guard covers the host's project
cascade, which has no durable manual-compaction marker.
Plugin-owned session deletion checks ownership before refusing a running turn
with `CONFLICT`. Desktop Main also applies the process-wide compaction guard
to plugin `trash` and `purge` calls.
The remote Desktop adapter maps a RACP `CONFLICT` from `session/delete` to the
same `AGENT_BUSY` renderer result.
The renderer warns before a known running session is sent for deletion; it
retains any session the host refuses and navigates away only after a
successful delete.

## Alternatives

Disabling only the sidebar action would leave direct RPC callers and the
startup race able to delete a live transcript. Automatically stopping the
turn before deletion would make the delete action terminate ongoing work.

## Consequences

Callers of `session.delete` must handle `CONFLICT` and retry only after the
turn ends. Electron also refuses deletion until a manual compaction settles;
the direct host RPC has no sidecar compaction mark. Direct `projects.remove`
also relies on its durable running-turn check; the manual-compaction guard
applies to Desktop's project-removal and plugin-session APIs. An idle session keeps the existing `{ ok: boolean }` result, and
an unknown id still returns `{ ok: false }`. No storage migration or new
wire field is required. The remote host serializes deletion with prompt and
compaction admission; its runtime busy mark also covers an in-flight manual
compaction. A lost compaction reply keeps the mark until a later sidecar status
read confirms the session is idle, so a transport timeout cannot expose its
transcript to deletion. The RACP network path still requires acceptance against
a running remote turn.
