/**
 * Translating words you selected (ADR 0121): a right click on a selection offers 翻译, and the words
 * go to the model chosen for that call (ADR 0077) — an endpoint's, or a model of one of your local
 * agents. With none chosen it runs on the default endpoint's default model, thinking as little as it
 * can; set up on a local agent alone (ADR 0078, ADR 0079), with no endpoint, on the model lines are
 * read on. Nothing is posted to any conversation and nothing is stored but the call's spend, billed
 * to the conversation the words were selected in.
 */
import type { TranslateResponse } from "@real-bot/protocol";
import type { ClaudeJudge } from "../claude-code/reading";
import type { CompletionsClient } from "../completions";
import { HttpError } from "../errors";
import { promptPage } from "../prompts/book";
import type { Store } from "../store";
import { recordSideSpend, sideJudge, spentOf, type BuiltinTarget, type BuiltinTargetOf } from "./builtin-models";
import type { SpendTracker } from "./spend";
import type { Creds, EndpointTarget } from "./types";

export type TranslatorDeps = {
  store: Store;
  completions: CompletionsClient;
  credentials: () => Promise<Creds | null>;
  /** The default endpoint's default model, as a turn with nothing chosen runs on. */
  routingTarget: (creds: Creds) => EndpointTarget | null;
  spend: Pick<SpendTracker, "callOf" | "recordResponseSpend" | "recordClaudeSpend" | "spendOwner">;
  builtinTarget: BuiltinTargetOf;
  claudeJudge?: ClaudeJudge | null;
};

export type Translator = {
  translate: (text: string, sessionId: string, signal?: AbortSignal) => Promise<TranslateResponse>;
};

/** The answer's room: about as many tokens as the words, which a translation roughly keeps, within what most models allow. */
const TRANSLATE_MIN_TOKENS = 1024;
const TRANSLATE_MAX_TOKENS = 8192;

export function translationTokens(text: string): number {
  return Math.min(TRANSLATE_MAX_TOKENS, Math.max(TRANSLATE_MIN_TOKENS, Math.ceil(text.length * 1.5)));
}

/** A minute to start, and room to write the whole answer at a slow 25 tokens a second. */
const TRANSLATE_START_MS = 60_000;
const TRANSLATE_MS_PER_TOKEN = 40;

/**
 * How long the call may take. A built-in call is not streamed, so the endpoint's limit covers the
 * whole answer, not its first byte: a long selection needs the time to write its translation out.
 * A Claude model gets more on top (`sideJudge`). Closing the card ends it sooner.
 */
export function translationTimeMs(tokens: number): number {
  return TRANSLATE_START_MS + tokens * TRANSLATE_MS_PER_TOKEN;
}

export function createTranslator(deps: TranslatorDeps): Translator {
  const { store } = deps;

  async function targetFor(): Promise<BuiltinTarget | null> {
    const chosen = await deps.builtinTarget("translate").catch(() => null);
    if (chosen) return chosen;
    const creds = await deps.credentials().catch(() => null);
    const routed = creds ? deps.routingTarget(creds) : null;
    if (routed) return { ...routed, thinkingLevel: store.lightestThinkingLevelFor(routed.model, routed.providerId) };
    // Set up on a local agent alone: the model lines are read on is the one the app runs its calls on.
    const reader = store.settingsCached().builtin_models?.reader ?? null;
    return reader ? deps.builtinTarget("translate", { modelOverride: reader }).catch(() => null) : null;
  }

  async function translate(text: string, sessionId: string, signal: AbortSignal = new AbortController().signal): Promise<TranslateResponse> {
    const owner = deps.spend.spendOwner(sessionId, null);
    const target = await targetFor();
    if (!target) throw new HttpError(409, "translate_no_model", "no model to translate with: choose one in Settings › Models › Translation");
    const locale = store.settingsCached().locale === "en" ? "en" : "zh";
    const prompt = promptPage(store, locale).resolve("call.translate");
    const tokens = translationTokens(text);
    const result = await sideJudge({ completions: deps.completions, claudeJudge: deps.claudeJudge }, target, {
      prompt: prompt.ref,
      messages: [
        { role: "system", content: prompt.text },
        { role: "user", content: text },
      ],
      signal,
      timeoutMs: translationTimeMs(tokens),
      maxTokens: tokens,
    });
    // A body that came back was paid for, whether or not anyone still waits on it.
    try {
      recordSideSpend(
        { callOf: deps.spend.callOf, recordResponseSpend: deps.spend.recordResponseSpend, recordClaudeSpend: deps.spend.recordClaudeSpend },
        { kind: "composer_suggest", purpose: "translate", owner, target, ...spentOf(result) },
      );
    } catch {
      // the ledger is best effort
    }
    const translated = result.content?.trim() ?? "";
    // Cut off at its cap (`truncated`), the start is still worth showing; a failure has nothing to show.
    if (!translated || result.hadToolCalls || result.failKind) {
      throw new HttpError(502, "translate_failed", `the model gave no translation (${result.failKind ?? "empty"})`);
    }
    return {
      text: translated,
      model: target.model,
      truncated: Boolean(result.truncated),
    };
  }

  return { translate };
}
