/**
 * Translating words you selected (ADR 0121): a right click on a selection in a conversation offers
 * 翻译, and the app sends the words to the model chosen for that call in Settings › Models ›
 * Translation (the `translate` built-in call, ADR 0077), or to the default model when none is
 * chosen. Nothing is stored but the call's spend.
 */

/**
 * `POST /v1/translate`: the words, and the conversation they were selected in, which the spend is
 * billed to. No request receipt (see `isNonReceiptPath`): a repeat only translates again.
 */
export type TranslateRequest = {
  text: string;
  session_id: string;
};

/**
 * The translation, and the model it ran on as Settings names it. `truncated`: the answer stopped at
 * its length cap, so only the start of the words is translated.
 */
export type TranslateResponse = {
  text: string;
  model: string | null;
  truncated: boolean;
};

/**
 * Why a translation came back with none, as the error's `code`: `translate_no_model` (no model is
 * chosen for it and there is no default to follow), `translate_failed` (the model was reached and
 * gave no translation, or could not be reached).
 */
export type TranslateErrorCode = "translate_no_model" | "translate_failed";

/** The most a selection sent to translate may hold, in UTF-16 units: pages of text, well inside the remote link's one megabyte message. */
export const TRANSLATE_TEXT_MAX = 20_000;
