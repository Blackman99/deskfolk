import { LIVE_PAGE_STATES, type LivePageState, type LivePageStateResponse } from "@real-bot/protocol";
import { HttpError } from "../../errors";
import { jsonResponse } from "../../http";
import type { RouteCtx } from "../route-ctx";

/** How many pages one call may move: 清空已关闭 sends every closed page at once. */
const IDS_MAX = 500;

/**
 * Local API route for a live page's place on the desktop's lists (ADR 0120, addendum 1): 结束
 * closes it, 移除 takes it off the lists, opening it again makes it open. The list itself rides on
 * the runtime snapshot (`livePageList`) and `live_page.upsert`. Not open to the phone, which has
 * no lists of its own.
 */
export function livePageRoutes(ctx: RouteCtx): Response | Promise<Response> | null {
  const { store, method, path, input } = ctx;

  if (method === "POST" && path === "/v1/live-pages/state") {
    const body = (input.body ?? {}) as { ids?: unknown; state?: unknown };
    if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > IDS_MAX || !body.ids.every((id) => typeof id === "string" && id.length > 0)) {
      throw new HttpError(422, "invalid_args", `ids must be 1–${IDS_MAX} live page ids`);
    }
    if (!LIVE_PAGE_STATES.includes(body.state as LivePageState)) {
      throw new HttpError(422, "invalid_args", `state must be one of ${LIVE_PAGE_STATES.join(", ")}`);
    }
    const items = store.setLivePageState(body.ids as string[], body.state as LivePageState);
    if (items.length === 0) throw new HttpError(404, "not_found", "no such live page");
    return jsonResponse({ items } satisfies LivePageStateResponse, 200, null);
  }

  return null;
}
