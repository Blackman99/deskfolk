import { state } from "../../lib/reactive";
import type { Settings, TranslateRequest, TranslateResponse } from "@real-bot/protocol";
import { ApiError } from "../api.ts";
import type { Copy } from "../copy.ts";

/**
 * Translating words you selected (ADR 0121): a right click on a selection in a conversation offers
 * 翻译, and a card opens where the menu was, saying it is working, then showing the translation (or
 * why there is none). Closing the card drops the request; nothing is posted to the conversation.
 */

/**
 * Whether the Mac this window talks to translates: one older than ADR 0121 lists no `translate` among
 * its built-in calls and has no such route, so neither the menu row nor its setting is offered.
 */
export function translationOffered(settings: Pick<Settings, "builtin_models"> | null | undefined): boolean {
  return Boolean(settings?.builtin_models && "translate" in settings.builtin_models);
}

/** What the menu sends: the selection as it was, unless there is none but white space. */
export function wordsToTranslate(selected: string | null | undefined): string | null {
  return selected && selected.trim() ? selected : null;
}

/** What to say for a failed translation, from the daemon's error code (`engine/translate.ts` there). */
export function translateFailureText(error: unknown, t: Copy): string {
  const s = t.translate;
  if (error instanceof ApiError) {
    switch (error.code) {
      case "translate_no_model":
        return s.noModel;
      case "translate_too_long":
        return s.tooLong;
      case "translate_failed":
        return s.failed;
      // The request never came back: the runtime is not there.
      case "request_unknown":
        return s.offline;
    }
    return `${s.failed} (${error.message})`;
  }
  return `${s.failed} (${error instanceof Error ? error.message : String(error)})`;
}

export type TranslateClient = { translate(body: TranslateRequest, signal?: AbortSignal): Promise<TranslateResponse> };

export type TranslationPhase = "working" | "done" | "failed";

/** One card's request: started at once, again on Retry, dropped on close. */
export class Translation {
  readonly words: string;
  readonly sessionId: string;
  #client: () => TranslateClient | null;
  #copy: () => Copy;
  #aborter: AbortController | null = null;
  #run = 0;

  #phase$s = state<TranslationPhase>("working");
  get phase(): TranslationPhase { return this.#phase$s.get(); }
  #result$s = state<TranslateResponse | null>(null);
  get result(): TranslateResponse | null { return this.#result$s.get(); }
  #failure$s = state<string | null>(null);
  /** Why there is no translation, in words. */
  get failure(): string | null { return this.#failure$s.get(); }

  constructor(input: { words: string; sessionId: string; client: () => TranslateClient | null; copy: () => Copy }) {
    this.words = input.words;
    this.sessionId = input.sessionId;
    this.#client = input.client;
    this.#copy = input.copy;
  }

  start(): void {
    this.#aborter?.abort();
    const run = ++this.#run;
    this.#phase$s.set("working");
    this.#result$s.set(null);
    this.#failure$s.set(null);
    const client = this.#client();
    if (!client) {
      this.#failure$s.set(this.#copy().translate.offline);
      this.#phase$s.set("failed");
      return;
    }
    const aborter = new AbortController();
    this.#aborter = aborter;
    void client.translate({ text: this.words, session_id: this.sessionId }, aborter.signal).then(
      (result) => {
        if (run !== this.#run || aborter.signal.aborted) return;
        this.#result$s.set(result);
        this.#phase$s.set("done");
      },
      (error: unknown) => {
        if (run !== this.#run || aborter.signal.aborted) return;
        this.#failure$s.set(translateFailureText(error, this.#copy()));
        this.#phase$s.set("failed");
      },
    );
  }

  /** The card closed: its answer is no longer wanted. */
  close(): void {
    this.#run++;
    this.#aborter?.abort();
    this.#aborter = null;
  }
}
