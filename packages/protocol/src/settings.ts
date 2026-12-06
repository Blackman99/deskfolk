import type { Locale, Theme } from "./constants.ts";
import type { BuiltinModelRole, BuiltinModels, EndpointModel, EndpointModelInput, ReaderEndpointModel, ReaderModel } from "./models.ts";
import type { PermissionMode } from "./permissions.ts";
import type { SpeechSettings } from "./speech.ts";

export type Settings = {
  settings_rev?: number;
  workspace_path: string | null;
  endpoint_base_url: string | null;
  endpoint_key_set: boolean;
  endpoint_models: string[];
  endpoint_model_catalog: EndpointModel[];
  endpoint_default_model: string | null;
  default_provider_id: string | null;
  /**
   * The model that reads each line for what the app acts on (读句, ADR 0055); null follows the
   * default endpoint's default model. Null as well once the endpoint is gone or no longer lists it;
   * absent from a daemon older than that ADR.
   */
  reader_model?: ReaderModel | null;
  /**
   * The model that organizes the board, trace and plan (ADR 0075): the organizer, the scribe and the
   * pictures judged against a sample or between parts. An endpoint's model only; null follows the
   * default endpoint's default model. Null as well once the endpoint is gone or no longer lists it;
   * absent from a daemon older than that ADR.
   */
  organizer_model?: ReaderEndpointModel | null;
  /**
   * Every built-in call's model (ADR 0077), `reader` and `organizer` included: an endpoint's model or
   * a Claude model of yours, null to run it as before. `reader_model` and `organizer_model` above
   * stay for older windows (`organizer_model` is null when the organizer runs on a Claude model).
   * Absent from a daemon older than that ADR.
   */
  builtin_models?: BuiltinModels;
  /**
   * The speech endpoint the composer's microphone sends to (ADR 0073), changed through
   * `PATCH /v1/speech`; null until one is set up, absent from a daemon older than that ADR.
   */
  speech?: SpeechSettings | null;
  /**
   * The engine a conversation runs unless it names its own (ADR 0085): a built-in's id or a custom
   * engine's. Absent from a daemon older than that ADR.
   */
  default_playbook?: string;
  /**
   * The day's spend cap in USD (ADR 0088): once the calls made since local midnight cost this much,
   * reported or estimated, the app stops every Bot. Null is no cap; absent from a daemon older than
   * that ADR.
   */
  spend_cap_usd?: number | null;
  /**
   * The permission mode every Bot without its own runs in (ADR 0092). Absent from a daemon older
   * than that ADR.
   */
  permission_mode?: PermissionMode;
  /**
   * Whether `show_page` may accept isolated single-file `.html` live pages (ADR 0120). Off by
   * default; only changeable locally on the Mac, never via `edit_interface` or remote access.
   * Absent from a daemon older than ADR 0120.
   */
  live_page_html_enabled?: boolean;
  launch_at_login: boolean;
  locale: Locale;
  theme: Theme;
  wizard_complete: boolean;
};

export type SettingsPatch = {
  workspace_path?: string;
  endpoint_base_url?: string;
  endpoint_api_key?: string;
  endpoint_models?: EndpointModelInput[];
  endpoint_default_model?: string;
  default_provider_id?: string | null;
  /** Null follows the default model again. */
  reader_model?: ReaderModel | null;
  /** Null follows the default model again. */
  organizer_model?: ReaderEndpointModel | null;
  /** The calls named are set; null runs one as before you chose (ADR 0077). */
  builtin_models?: Partial<Record<BuiltinModelRole, ReaderModel | null>>;
  /** The engine conversations run unless they name one (ADR 0085). */
  default_playbook?: string;
  /** A positive number of USD, or null for no cap (ADR 0088). */
  spend_cap_usd?: number | null;
  /** The app's permission mode (ADR 0092); only you set it. */
  permission_mode?: PermissionMode;
  /** Opt-in isolated `.html` live pages (ADR 0120); local Mac only. */
  live_page_html_enabled?: boolean;
  launch_at_login?: boolean;
  locale?: Locale;
  theme?: Theme;
};
