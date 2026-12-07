import { TRANSLATE_TEXT_MAX, type TranslateResponse } from "@real-bot/protocol";
import { HttpError } from "../../errors";
import { jsonResponse } from "../../http";
import type { RouteCtx } from "../route-ctx";

/** Local API route for translating words you selected (ADR 0121). */
export function translateRoutes(ctx: RouteCtx): Response | Promise<Response> | null {
  const { store, method, path, input, request, engine } = ctx;

  // No receipt (see isNonReceiptPath): it stores nothing but its spend, and a repeat only translates again.
  if (method === "POST" && path === "/v1/translate") {
    const body = (input.body ?? {}) as { text?: unknown; session_id?: unknown };
    if (typeof body.text !== "string" || body.text.trim().length === 0) throw new HttpError(422, "invalid_args", "text is required");
    if (body.text.length > TRANSLATE_TEXT_MAX) throw new HttpError(413, "translate_too_long", `text must be at most ${TRANSLATE_TEXT_MAX} characters`);
    if (typeof body.session_id !== "string") throw new HttpError(422, "invalid_args", "session_id is required");
    store.getSession(body.session_id);
    const text = body.text;
    const sessionId = body.session_id;
    return (async () => {
      const result = await engine.translate(text, sessionId, request.signal);
      ctx.scope?.guard?.();
      return jsonResponse(result satisfies TranslateResponse, 200, null);
    })();
  }

  return null;
}
