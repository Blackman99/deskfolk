/**
 * External dataset loader for a mounted live page.
 *
 * Reads referenced `.json` / `.jsonl` files relative to the live page's path through the existing
 * `getWorkspaceFileBlob` and `fileStat` APIs (which work for workspace files, project-directory
 * absolute paths, and over the phone's encrypted remote channel). Polls at most one external file
 * per tick on a shared timer to stay gentle on the relay, and preserves the last valid rows if a
 * file is caught mid-write.
 */
import {
  parseLivePageDatasetText,
  resolveLivePageRelativePath,
  type LivePageDataset,
  type LivePageRow,
} from "@real-bot/protocol";
import { state } from "../../lib/reactive.ts";
import type { MessengerApi } from "../messenger-api.ts";

export type ResolvedDatasetState = {
  rows: LivePageRow[];
  keyField: string;
  loading: boolean;
  error: string | null;
  file?: string;
};

type ExternalEntry = {
  name: string;
  file: string;
  resolvedPath: string;
  keyField: string;
  hash: string | null;
};

const POLL_MS = 3000;

export function createLivePageDatasetLoader() {
  const datasets = state<Readonly<Record<string, ResolvedDatasetState>>>({});
  let apiRef: MessengerApi | null = null;
  let externals: ExternalEntry[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let pollCursor = 0;
  let generation = 0;
  let polling = false;

  function stopTimer() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function updateOne(name: string, next: ResolvedDatasetState) {
    datasets.set({ ...datasets.get(), [name]: next });
  }

  async function fetchExternal(entry: ExternalEntry, gen: number, isReload: boolean): Promise<void> {
    const api = apiRef;
    if (!api) return;
    try {
      const blob = await api.getWorkspaceFileBlob(entry.resolvedPath);
      const text = await blob.text();
      if (gen !== generation) return;
      const parsed = parseLivePageDatasetText(text, entry.file, { keyField: entry.keyField });
      if (parsed.ok) {
        updateOne(entry.name, {
          rows: parsed.rows,
          keyField: parsed.keyField,
          loading: false,
          error: null,
          file: entry.file,
        });
      } else {
        const prev = datasets.get()[entry.name];
        const msg = parsed.problems[0]?.message ?? "Invalid dataset";
        updateOne(entry.name, {
          rows: isReload && prev ? prev.rows : [],
          keyField: entry.keyField,
          loading: false,
          error: msg,
          file: entry.file,
        });
      }
    } catch {
      if (gen !== generation) return;
      const prev = datasets.get()[entry.name];
      updateOne(entry.name, {
        rows: isReload && prev ? prev.rows : [],
        keyField: entry.keyField,
        loading: false,
        error: "Could not read dataset file",
        file: entry.file,
      });
    }
  }

  async function tickPoll() {
    if (polling || externals.length === 0 || !apiRef) return;
    polling = true;
    const gen = generation;
    const entry = externals[pollCursor % externals.length]!;
    pollCursor = (pollCursor + 1) % externals.length;
    try {
      const stat = await apiRef.fileStat({ path: entry.resolvedPath });
      if (gen !== generation) return;
      const nextHash = stat?.etag ?? null;
      if (nextHash && nextHash !== entry.hash) {
        entry.hash = nextHash;
        await fetchExternal(entry, gen, true);
      }
    } catch {
      // Transient stat error; try again on next tick.
    } finally {
      polling = false;
    }
  }

  function sync(opts: {
    api: MessengerApi | null;
    pagePath: string;
    specs: Readonly<Record<string, LivePageDataset>> | undefined;
  }) {
    generation += 1;
    const gen = generation;
    stopTimer();
    apiRef = opts.api;
    pollCursor = 0;

    const specs = opts.specs ?? {};
    const prev = datasets.get();
    const nextMap: Record<string, ResolvedDatasetState> = {};
    const nextExternals: ExternalEntry[] = [];

    for (const [name, def] of Object.entries(specs)) {
      const keyField = def.key?.trim() || "id";
      if ("rows" in def) {
        nextMap[name] = {
          rows: def.rows,
          keyField,
          loading: false,
          error: null,
        };
      } else {
        const resolved = resolveLivePageRelativePath(opts.pagePath, def.file);
        if (!resolved) {
          nextMap[name] = {
            rows: [],
            keyField,
            loading: false,
            error: `Invalid dataset path "${def.file}"`,
            file: def.file,
          };
          continue;
        }
        const kept = prev[name];
        nextMap[name] = {
          rows: kept?.file === def.file ? kept.rows : [],
          keyField,
          loading: Boolean(opts.api),
          error: null,
          file: def.file,
        };
        nextExternals.push({ name, file: def.file, resolvedPath: resolved, keyField, hash: null });
      }
    }

    datasets.set(nextMap);
    externals = nextExternals;

    if (opts.api && nextExternals.length > 0) {
      for (const entry of nextExternals) {
        void (async () => {
          try {
            const stat = await opts.api!.fileStat({ path: entry.resolvedPath });
            if (gen === generation) entry.hash = stat?.etag ?? null;
          } catch {
            // Proceed to fetch even if stat is unavailable.
          }
          if (gen === generation) await fetchExternal(entry, gen, false);
        })();
      }
      timer = setInterval(() => void tickPoll(), POLL_MS);
    }
  }

  function dispose() {
    generation += 1;
    stopTimer();
    externals = [];
    apiRef = null;
  }

  return {
    get datasets() {
      return datasets.get();
    },
    sync,
    dispose,
  };
}
