# ADR: Isolate oversized Host replies

- Status: Accepted
- Date: 2026-12-08

## Context

Paged session restore limits the amount of history requested at once. A single
stored record can still produce a reply larger than the JavaScript engine can
assemble. An exception while decoding the reply can interrupt the Host
connection shared by all sessions.

## Decision

Apply the engine's string ceiling to Host stdout. Count decoded UTF-16 code
units until LF. If a reply exceeds the ceiling, release its buffered content
and drain to the next LF. Use the leading Host envelope to reject the matching
request with a scoped error. Diagnostics contain lengths, and the next frame
uses the existing connection. Keep the saved transcript and existing paging.

## Consequences

A reply beyond the engine's ceiling fails without blocking other sessions.
Valid frames still carry complete content, including multibyte Unicode.
The same reader protects Desktop main and the headless Host bridge.
