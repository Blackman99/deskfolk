import {
  isThinkingLevel,
  sortThinkingLevels,
  THINKING_LEVELS,
  type PatchProjectSessionRequest,
  type Provider,
} from "@real-bot/protocol";
import { thinkingLevelLabel, type Copy } from "../copy.ts";
import { endpointSource } from "../model-source.ts";
import type { TuneFocus, TuneLevel, TuneRow, TuneTree } from "./tune-picker.ts";

type Endpoint = Pick<Provider, "id" | "name" | "base_url" | "api_format" | "models" | "model_catalog" | "default_model">;

export type EndpointProjectTuneState = {
  providerId: string;
  model: string;
  effort: string;
};

export type EndpointProjectTuneSource = {
  readonly t: Copy;
  readonly current: EndpointProjectTuneState;
  readonly providers: readonly Endpoint[];
  readonly defaultProviderId?: string | null;
  onPick(change: PatchProjectSessionRequest): void;
};

/** Effective endpoint id for an endpoint project session (explicit or Settings' default). */
export function effectiveEndpointId(
  providerId: string,
  providers: readonly Endpoint[],
  defaultProviderId?: string | null,
): string {
  if (providerId && providers.some((p) => p.id === providerId)) return providerId;
  const fallback =
    (defaultProviderId ? providers.find((p) => p.id === defaultProviderId && p.models.length > 0) : null) ??
    providers.find((p) => p.models.length > 0);
  return fallback?.id ?? "";
}

/**
 * Cascading picker (`endpoint → model → thinking`) for an `endpoint` project session (and for
 * adding an endpoint consultant in the consultant panel).
 */
export function endpointProjectTuneTree(source: EndpointProjectTuneSource): TuneTree {
  const endpointLevel = (): TuneLevel => ({ key: "endpoint", heading: source.t.composer.tuneEndpoint, width: 220, details: true });
  const modelLevel = (): TuneLevel => ({ key: "model", heading: source.t.project.modelLabel, width: 280, details: true });
  const thinkingLevel = (): TuneLevel => ({ key: "thinking", heading: source.t.project.effortLabel, width: 150, leaf: true });

  const listing = () => source.providers.filter((p) => p.models.length > 0);
  const currentEndpoint = () => effectiveEndpointId(source.current.providerId, source.providers, source.defaultProviderId);
  const currentModel = () => source.current.model;
  const levelsOf = (epId: string, model: string): string[] => {
    if (!epId || !model) return [];
    const provider = source.providers.find((p) => p.id === epId);
    const entry = provider?.model_catalog.find((m) => m.name === model);
    if (!entry) return [...THINKING_LEVELS];
    return entry.thinking_levels.length > 0 ? sortThinkingLevels(entry.thinking_levels) : [];
  };

  const keptLevel = (epId: string, model: string): string => {
    if (epId === currentEndpoint() && model === currentModel()) return source.current.effort;
    const levels = levelsOf(epId, model);
    if (levels.length === 0) return "";
    if (source.current.effort && levels.includes(source.current.effort)) return source.current.effort;
    return levels[0]!;
  };

  function modelRows(epId: string): TuneRow[] {
    const provider = source.providers.find((p) => p.id === epId);
    const listed = provider?.models ?? [];
    const rows: TuneRow[] = listed.map((model) => ({ value: model, label: model }));
    if (epId === currentEndpoint() && currentModel() && !listed.includes(currentModel())) {
      rows.push({ value: currentModel(), label: currentModel(), detail: source.t.sidebar.botModelUnlisted });
    }
    return rows;
  }

  return {
    start: () => ({
      endpoint: currentEndpoint(),
      model: currentModel(),
      thinking: source.current.effort,
    }),
    levels: (focus: TuneFocus) =>
      [
        endpointLevel(),
        focus.endpoint ? modelLevel() : null,
        focus.endpoint && focus.model && levelsOf(focus.endpoint, focus.model).length > 0 ? thinkingLevel() : null,
      ].filter((l): l is TuneLevel => l !== null),
    room: () => [endpointLevel(), modelLevel(), thinkingLevel()],
    rows: (level, focus) => {
      if (level === "endpoint") {
        return listing().map((provider): TuneRow => ({
          value: provider.id,
          label: provider.name,
          mark: endpointSource(provider, source.t),
        }));
      }
      if (level === "model") return modelRows(focus.endpoint ?? "");
      return levelsOf(focus.endpoint ?? "", focus.model ?? "").map((value) => ({
        value,
        label: thinkingLevelLabel(source.t.sidebar.thinkingLevels, value),
      }));
    },
    checked: (level, focus) => {
      if (level === "endpoint") return currentEndpoint();
      if (level === "model") return focus.endpoint === currentEndpoint() ? currentModel() : "";
      return focus.endpoint === currentEndpoint() && focus.model === currentModel() ? source.current.effort : "";
    },
    opensMore: (level, value, focus) => {
      if (level === "endpoint") return Boolean(value);
      if (level === "model") return levelsOf(focus.endpoint ?? "", value).length > 0;
      return false;
    },
    focusAt: (level, value, focus) => {
      if (level === "endpoint") {
        if (value === focus.endpoint) return focus;
        const model = value === currentEndpoint() ? currentModel() : "";
        return { endpoint: value, model, thinking: model ? keptLevel(value, model) : "" };
      }
      if (level === "model") {
        return value === focus.model ? focus : { ...focus, model: value, thinking: keptLevel(focus.endpoint ?? "", value) };
      }
      return value === focus.thinking ? focus : { ...focus, thinking: value };
    },
    commit: (level, focus) => {
      const epId = focus.endpoint || "";
      const model = focus.model || "";
      if (!epId || !model) return;
      const rawThinking = level === "thinking" ? (focus.thinking ?? "") : keptLevel(epId, model);
      const effort = rawThinking && isThinkingLevel(rawThinking) ? rawThinking : null;
      source.onPick({ provider_id: epId, model, effort });
    },
  };
}

/** Closed trigger label for an endpoint project session's composer picker. */
export function endpointProjectClosedLabel(
  state: EndpointProjectTuneState,
  providers: readonly Endpoint[],
  t: Copy,
  defaultProviderId?: string | null,
): { primary: string; secondary: string | null } {
  const epId = effectiveEndpointId(state.providerId, providers, defaultProviderId);
  const provider = providers.find((p) => p.id === epId) ?? null;
  const model = state.model || provider?.default_model || provider?.models[0] || t.project.modelDefault;
  const level = state.effort ? thinkingLevelLabel(t.sidebar.thinkingLevels, state.effort) : null;
  return {
    primary: level ? `${model} · ${level}` : model,
    secondary: provider?.name ?? null,
  };
}
