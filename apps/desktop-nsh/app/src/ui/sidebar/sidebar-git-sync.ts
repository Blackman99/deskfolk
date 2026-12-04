/**
 * Keeps `projectGitStore` populated and fresh for project directories visible in the sidebar.
 * Fetches with bounded concurrency on mount/connection, refreshes when the window regains focus
 * or an agent edits/commits in a project, and runs a gentle idle poll on local connections only.
 */
import { cleanup, computed, effect, untracked } from "nsh";
import { projectGitStore } from "../../m/git/git-store.svelte";
import { dirSession, isLiveRun, type ProjectDirGroup } from "../../m/sidebar/project-groups";
import { lifecycle } from "../../platform/lifecycle";
import { runtime } from "../../runtime";

type DirTarget = { dir: string; sessionId: string };

const IDLE_POLL_MS = 25_000;
const NON_REPO_IDLE_TTL_MS = 60_000;
const TOOL_DEBOUNCE_MS = 600;

async function runBounded<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (index < items.length) {
        const current = items[index]!;
        index += 1;
        await fn(current);
      }
    }),
  );
}

export function useSidebarGitSync(opts: {
  groups: () => readonly ProjectDirGroup[];
  active: () => boolean;
  selectedId: () => string | null;
}): void {
  const targets = computed<DirTarget[]>(
    () => {
      if (!opts.active()) return [];
      const selected = opts.selectedId();
      return opts.groups().map((group) => ({
        dir: group.dir,
        sessionId: dirSession(group, selected).id,
      }));
    },
    {
      equals: (a, b) =>
        a.length === b.length && a.every((item, i) => item.dir === b[i]!.dir && item.sessionId === b[i]!.sessionId),
    },
  );

  const syncMany = (items: readonly DirTarget[], syncOpts: { force?: boolean; skipFreshNonRepo?: boolean } = {}) => {
    if (runtime.connection !== "connected") return;
    const api = runtime.client;
    if (!api || items.length === 0) return;
    const now = Date.now();
    const filtered = syncOpts.skipFreshNonRepo
      ? items.filter((item) => {
          const entry = projectGitStore.get(item.dir);
          if (entry?.summary && !entry.summary.is_repo && now - entry.fetchedAt < NON_REPO_IDLE_TTL_MS) {
            return false;
          }
          return true;
        })
      : items;
    if (filtered.length === 0) return;
    const concurrency = runtime.hosted ? 1 : 3;
    void runBounded(filtered, concurrency, async (item) => {
      if (runtime.connection !== "connected") return;
      await projectGitStore.ensure(api, item.sessionId, item.dir, {
        quick: true,
        force: syncOpts.force,
      });
    });
  };

  // Debounced per-directory refresh when a project agent writes files, runs git, or finishes a run.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const scheduleDirRefresh = (dir: string) => {
    const prev = timers.get(dir);
    if (prev) clearTimeout(prev);
    timers.set(
      dir,
      setTimeout(() => {
        timers.delete(dir);
        const match = targets().find((item) => item.dir === dir);
        if (match) syncMany([match], { force: true });
      }, TOOL_DEBOUNCE_MS),
    );
  };
  cleanup(() => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  });

  // Initial fetch and fetch whenever new project directories appear or connection becomes ready.
  effect(() => {
    const connected = runtime.connection === "connected";
    const list = targets();
    if (!connected || list.length === 0) return;
    untracked(() => syncMany(list));
  });

  // Refresh all visible project directories whenever the app window/page returns to foreground focus.
  let prevPhase = lifecycle();
  effect(() => {
    const phase = lifecycle();
    const regained = prevPhase !== "active" && phase === "active";
    prevPhase = phase;
    if (regained && runtime.connection === "connected") {
      untracked(() => syncMany(targets(), { force: true }));
    }
  });

  // Refresh the directory where an agent just executed a write/git tool call.
  let lastToolRev = runtime.agentCalls.revision;
  effect(() => {
    const rev = runtime.agentCalls.revision;
    if (rev === lastToolRev) return;
    lastToolRev = rev;
    untracked(() => {
      const calls = runtime.agentCalls.all();
      const latest = calls[calls.length - 1];
      if (!latest) return;
      const action = latest.info.action;
      if (action !== "write" && action !== "git" && latest.info.place.zone !== "git") return;
      const session = runtime.snapshot.sessions.find((s) => s.id === latest.sessionId);
      if (session?.kind === "project" && session.project_dir) {
        scheduleDirRefresh(session.project_dir);
      }
    });
  });

  // Refresh any project directory whose live agent run just finished.
  let prevLiveDirs = new Set<string>();
  effect(() => {
    const runs = runtime.snapshot.agentRuns;
    const nextLiveDirs = new Set<string>();
    for (const group of opts.groups()) {
      if (group.sessions.some((s) => isLiveRun(runs[s.id]))) {
        nextLiveDirs.add(group.dir);
      }
    }
    for (const dir of prevLiveDirs) {
      if (!nextLiveDirs.has(dir)) {
        untracked(() => scheduleDirRefresh(dir));
      }
    }
    prevLiveDirs = nextLiveDirs;
  });

  // Gentle idle poll on local connections only (remote links are single-flight serial).
  const poll = setInterval(() => {
    if (!runtime.hosted && lifecycle() !== "background" && runtime.connection === "connected") {
      syncMany(targets(), { skipFreshNonRepo: true });
    }
  }, IDLE_POLL_MS);
  cleanup(() => clearInterval(poll));
}
