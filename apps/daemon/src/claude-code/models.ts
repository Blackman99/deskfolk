/**
 * The models your Claude Code offers, per account, as its own `/model` lists them (ADR 0095): a
 * session started without a prompt answers the Agent SDK's `supportedModels` and is closed again,
 * as the usage probe does (`usage.ts`) — nothing goes to a model. The list is the account's (a plan
 * offers what it offers), so each account is asked on its own and the answer kept for a while: a
 * project session's composer opening asks at most once per `CLAUDE_MODELS_MAX_AGE_MS`, or sooner
 * once Claude Code says another account signed in under that directory.
 */
import { tmpdir } from "node:os";
import { isClaudeEffort, type ClaudeCodeModel, type ClaudeCodeModelList, type ClaudeCodeStatus } from "@real-bot/protocol";
import type { ClaudeCodeProbe } from "./probe";
import { withSystemProxy } from "./proxy";
import { accountOf, claudeChildEnv } from "./status";
import { withWireProbe } from "./wire-session";

/** How long an account's list is kept before the next ask starts `claude` again. */
export const CLAUDE_MODELS_MAX_AGE_MS = 10 * 60_000;
const ASK_TIMEOUT_MS = 30_000;

/** The part of the SDK's `ModelInfo` read here. */
export type ModelAnswer = Array<{
  value?: unknown;
  displayName?: unknown;
  description?: unknown;
  resolvedModel?: unknown;
  supportsEffort?: unknown;
  supportedEffortLevels?: unknown;
}>;

/** Starts `executable` without a prompt, asks it for its models, and closes it. */
export type AskModels = (launch: { executable: string; env: Record<string, string>; cwd: string }) => Promise<ModelAnswer>;

export type ClaudeModelList = {
  /** The account's list, kept while younger than `CLAUDE_MODELS_MAX_AGE_MS`; null is the daemon's own environment. */
  list(configDir: string | null): Promise<ClaudeCodeModelList>;
};

export function readModels(answer: ModelAnswer): ClaudeCodeModel[] {
  const models: ClaudeCodeModel[] = [];
  for (const row of Array.isArray(answer) ? answer : []) {
    if (typeof row?.value !== "string" || !row.value.trim()) continue;
    const efforts = row.supportsEffort === false || !Array.isArray(row.supportedEffortLevels) ? [] : row.supportedEffortLevels.filter(isClaudeEffort);
    models.push({
      value: row.value,
      display_name: typeof row.displayName === "string" && row.displayName.trim() ? row.displayName : row.value,
      description: typeof row.description === "string" ? row.description : "",
      resolved_model: typeof row.resolvedModel === "string" && row.resolvedModel ? row.resolvedModel : null,
      efforts,
    });
  }
  return models;
}

/**
 * Who is signed in under a directory as Claude Code last said: the same directory signed in as
 * someone else, or on another plan, may offer other models. Null when it does not say who (an API
 * key, an account it could not ask).
 */
export function signedInAs(status: ClaudeCodeStatus | null, configDir: string | null): string | null {
  if (!status) return null;
  const account = accountOf(status, configDir);
  const email = account?.email ?? (configDir === null ? (status.email ?? null) : null);
  return email ? JSON.stringify([email, account?.auth_method ?? null, account?.subscription_type ?? null]) : null;
}

export function createClaudeModelList(deps: {
  claudeCode: ClaudeCodeProbe;
  ask?: AskModels;
  env?: Record<string, string | undefined>;
  now?: () => number;
}): ClaudeModelList {
  const now = deps.now ?? Date.now;
  const ask = deps.ask ?? askWithSdk;
  const kept = new Map<string, { list: ClaudeCodeModelList; at: number; who: string | null }>();
  const inFlight = new Map<string, Promise<ClaudeCodeModelList>>();

  async function fresh(configDir: string | null, key: string): Promise<ClaudeCodeModelList> {
    const checkedAt = () => new Date(now()).toISOString();
    try {
      const status = await deps.claudeCode.current();
      if (!status.path) return { config_dir: configDir, models: [], checked_at: checkedAt(), error: "claude_not_found" };
      const env = withSystemProxy(claudeChildEnv(deps.env ?? process.env, configDir), status);
      const models = readModels(await ask({ executable: status.path, env, cwd: tmpdir() }));
      const list = { config_dir: configDir, models, checked_at: checkedAt(), error: models.length ? null : "no_models" };
      if (models.length) kept.set(key, { list, at: now(), who: signedInAs(status, configDir) });
      return list;
    } catch (error) {
      // A list asked for before still serves, with what went wrong this time.
      const message = error instanceof Error ? error.message : String(error);
      const old = kept.get(key);
      return old ? { ...old.list, error: message } : { config_dir: configDir, models: [], checked_at: checkedAt(), error: message };
    }
  }

  return {
    list(configDir) {
      const key = configDir ?? "";
      const old = kept.get(key);
      const who = signedInAs(deps.claudeCode.last(), configDir);
      const sameAccount = who === null || old?.who === null || who === old?.who;
      if (old && now() - old.at < CLAUDE_MODELS_MAX_AGE_MS && sameAccount) return Promise.resolve(old.list);
      const pending = inFlight.get(key);
      if (pending) return pending;
      const asking = fresh(configDir, key).finally(() => inFlight.delete(key));
      inFlight.set(key, asking);
      return asking;
    },
  };
}

/** The real ask: zero-dep Claude Code wire session without loading `@anthropic-ai/claude-agent-sdk`. */
async function askWithSdk(launch: { executable: string; env: Record<string, string>; cwd: string }): Promise<ModelAnswer> {
  return withWireProbe(
    {
      executable: launch.executable,
      cwd: launch.cwd,
      env: launch.env,
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      tools: [],
    },
    ASK_TIMEOUT_MS,
    `claude gave no models within ${ASK_TIMEOUT_MS / 1000} s`,
    (session) => session.supportedModels() as Promise<ModelAnswer>,
  );
}
