/**
 * Moving live pages between states (ADR 0120, addendum 1) from the window: 结束 in a page's head,
 * 移除 and 清空已关闭 on the lists, and opening one again. The runtime's `live_page.upsert` brings the
 * change back to every list; this only asks for it, and says so when it cannot be done — an older
 * runtime has no states, and a write can fail.
 */
import { livePageStateOf, type LivePageRecord, type LivePageState } from "@real-bot/protocol";
import type { Copy } from "../copy.ts";
import type { MessengerApi } from "../messenger-api.ts";

export type LivePageStateDeps = {
  api: MessengerApi | null;
  /** Whether the runtime keeps the lists (`Snapshot.livePageListOn`). */
  listOn: boolean;
  t: Copy["livepage"];
  /** Says why it could not be done (the window's toast). */
  say: (text: string) => void;
};

/**
 * Put the pages not already there in `state`. `quiet` leaves an older runtime unmentioned: opening
 * a page from its chip must not complain that nothing could be listed. True once the runtime has
 * them in that state (or nothing had to change).
 */
export async function setLivePagesState(
  deps: LivePageStateDeps,
  records: readonly LivePageRecord[],
  state: LivePageState,
  opts: { quiet?: boolean } = {},
): Promise<boolean> {
  const ids = records.filter((row) => livePageStateOf(row) !== state).map((row) => row.id);
  if (ids.length === 0) return true;
  if (!deps.listOn || !deps.api) {
    if (!opts.quiet) deps.say(deps.t.oldRuntime);
    return false;
  }
  try {
    await deps.api.setLivePageState(ids, state);
    return true;
  } catch (error) {
    if (!opts.quiet) deps.say(deps.t.stateFailed(error instanceof Error ? error.message : String(error)));
    return false;
  }
}
