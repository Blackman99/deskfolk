# ADR 0122: Coalesced Streaming Partial Updates

- Status: Accepted
- Date: 2026-12-08

## Context

Project sessions driven over ACP (`project-runner-agy.ts`, `project-runner-grok.ts`) and external Bot runners (`engine/agent/external-runner.ts` for ACP and Codex) receive fine-grained text chunks (`agent_message_chunk` / `partial`) at 20–100+ chunks per second.

Previously, every chunk triggered one or two synchronous SQLite write transactions (`store.updateAgentRun(runId, { partial })`, or `store.touchTurn(turnId)` + `store.setTurnPartial(turnId, fullText)`), each emitting a sequenced `agent_run.upsert` or `turn.upsert` event carrying the entire accumulated reply into `EventStream` (2000 frames / 16 MiB). Under long replies this caused O(L²) serialized event bytes, excessive disk/WAL writes, EventStream ring pressure, and unnecessary QuickJS reactive passes in desktop windows and hosted phones.

## Decision

1. **Leading + trailing coalescing (`PARTIAL_FLUSH_MS = 120 ms`)**:
   - Implemented in `apps/daemon/src/stream-coalesce.ts` (`PartialCoalescer`).
   - The first chunk of a quiet window flushes immediately (0 ms added time-to-first-token).
   - Subsequent chunks arriving within 120 ms overwrite an in-memory pending value and schedule one trailing flush.
   - Any non-partial state transition (`status`, `activity`, `approval`, `tasks`, `asks`, `hop`, `result`, `stop`, or explicit `partial: null`) synchronously merges or cancels the pending partial so state ordering is never violated and no stale timer fires after completion.
2. **Activity touch throttling on external Bot streaming**:
   - In `external-runner.ts`, `"partial"` events throttle `store.touchTurn(turnId)` to at most once every 15 seconds (stall detection operates on minute timescales); non-partial events continue touching normally.
3. **Bounded streamed `partial_text` on external Bots**:
   - `live.partial` continues holding the full in-memory reply text, while the broadcasted/persisted `turns.partial_text` during streaming is clipped to `BOT_PARTIAL_MAX = 8000` code points (consistent with project sessions' `PARTIAL_MAX = 4000`), preventing O(L²) event bloat on very long replies. The final posted `messages` row still persists the full reply.

## Consequences

- **Performance & Memory**: Streaming 300 chunks drops from 300–600 SQLite transactions & full-text `EventStream` frames to ~1–15 coalesced frames depending on generation duration, eliminating O(L²) ring inflation and cutting desktop/phone event load by an order of magnitude.
- **Durability trade-off**: If the daemon crashes abruptly mid-stream, up to 120 ms of in-flight `partial` / `partial_text` not yet flushed to SQLite may be lost. All final messages, tool executions, approvals, status transitions, and hop boundaries remain synchronously persisted and unaffected.
