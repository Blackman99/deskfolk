/**
 * Places a project session's `LivePageRecord` entries under the agent's replies (matching
 * `m/chat/project-tasks.ts`'s timestamp rule): each live page hangs under the first agent reply
 * with `created_at >= shown_at`; while its run is still live and no reply has landed yet, it waits
 * in the working bubble; if its run finished without text, it lands in the tail slot.
 */
import type { LivePageRecord } from "@real-bot/protocol";

export type LivePagePlaces = {
  byLine: Map<string, LivePageRecord[]>;
  bubble: LivePageRecord[];
  end: LivePageRecord[];
};

export function placeProjectLivePages(
  pages: readonly LivePageRecord[],
  agentLines: ReadonlyArray<{ id: string; created_at: string }>,
  liveRunId: string | null,
  loadedFrom: string | null,
): LivePagePlaces {
  const places: LivePagePlaces = { byLine: new Map(), bubble: [], end: [] };
  for (const page of pages) {
    if (loadedFrom && page.shown_at < loadedFrom) continue;
    const line =
      agentLines.find((row) => row.created_at >= page.shown_at) ??
      (page.run_id && page.run_id === liveRunId ? null : agentLines.at(-1));
    if (line) places.byLine.set(line.id, [...(places.byLine.get(line.id) ?? []), page]);
    else if (page.run_id && page.run_id === liveRunId) places.bubble.push(page);
    else places.end.push(page);
  }
  return places;
}
