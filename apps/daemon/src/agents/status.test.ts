/**
 * The agents' statuses as Settings › Agents asks for them (ADR 0079): an agent takes seconds to ask,
 * so one seen before is shown as it was and looked at again behind it, and what was seen is kept
 * across restarts. The agents themselves are stood in for.
 */
import { expect, test } from "bun:test";
import type { AgentStatus, BotRunner, CustomAgent } from "@real-bot/protocol";
import { createAgentProbe, type AgentStatusMemory } from "./status";

function status(runner: BotRunner, version: string): AgentStatus {
  return {
    runner, custom_id: null, label: runner, path: `/bin/${runner}`, source: "path", version, logged_in: true, auth: null,
    login_command: null, models: [], default_model: null, proxy: null, proxy_source: null, checked_at: "", error: null,
  };
}

function probe(options: { remembered?: AgentStatusMemory } = {}) {
  let clock = 1_000_000;
  let version = "1";
  const asked: string[] = [];
  const answers: Array<() => void> = [];
  let held = false;
  const saved: AgentStatusMemory[] = [];
  const agents = createAgentProbe({
    path: () => null,
    configDirs: () => [],
    customAgents: () => [] as CustomAgent[],
    now: () => clock,
    remembered: { load: () => options.remembered ?? {}, save: (memory) => saved.push(memory) },
    describe: async (runner) => {
      asked.push(runner);
      const answer = status(runner, version);
      if (held) await new Promise<void>((resolve) => answers.push(resolve));
      return answer;
    },
  });
  return {
    agents, asked, saved,
    later: (ms: number) => { clock += ms; },
    answerWith: (next: string) => { version = next; },
    hold: () => { held = true; },
    release: () => { held = false; for (const resolve of answers.splice(0)) resolve(); },
  };
}

test("the first look waits; one seen too long ago is shown as it was and looked at again behind it", async () => {
  const p = probe();
  const first = await p.agents.list();
  expect(first.refreshing).toBeUndefined();
  expect(first.items.find((item) => item.runner === "codex")?.version).toBe("1");
  const looks = p.asked.length;
  // Within a minute: nothing is asked again.
  p.later(30_000);
  expect((await p.agents.list()).refreshing).toBeUndefined();
  expect(p.asked).toHaveLength(looks);
  // Later: the old answer at once, a new look behind it, and `wait` has the new one.
  p.later(60_000);
  p.answerWith("2");
  p.hold();
  const stale = await p.agents.list();
  expect(stale.refreshing).toBe(true);
  expect(stale.items.find((item) => item.runner === "codex")?.version).toBe("1");
  expect(p.asked).toHaveLength(looks * 2);
  const waiting = p.agents.list(undefined, true);
  p.release();
  const fresh = await waiting;
  expect(fresh.refreshing).toBeUndefined();
  expect(fresh.items.find((item) => item.runner === "codex")?.version).toBe("2");
  // Waiting with nothing going asks nothing new.
  await p.agents.list(undefined, true);
  expect(p.asked).toHaveLength(looks * 2);
});

test("check again waits for every agent afresh", async () => {
  const p = probe();
  await p.agents.list();
  p.answerWith("3");
  const again = await p.agents.list(0);
  expect(again.items.every((item) => item.version === "3")).toBe(true);
});

test("what was seen is kept, and after a restart shown at once while it is looked at again", async () => {
  const first = probe();
  await first.agents.list();
  const kept = first.saved.at(-1)!;
  expect(Object.keys(kept).length).toBeGreaterThan(0);
  const restarted = probe({ remembered: kept });
  restarted.later(3_600_000);
  restarted.answerWith("4");
  restarted.hold();
  expect(restarted.agents.last("codex")?.version).toBe("1");
  const shown = await restarted.agents.list();
  expect(shown.refreshing).toBe(true);
  expect(shown.items.find((item) => item.runner === "codex")?.version).toBe("1");
  restarted.release();
});

test("an agy too old for `agy acp` is signed in and lists its models, yet its card says Antigravity Bots need a newer one", async () => {
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { describeAgent } = await import("./status");
  const dir = mkdtempSync(join(tmpdir(), "agy-status-"));
  const agy = join(dir, "agy");
  const fake = (version: string) => {
    writeFileSync(agy, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nprintf 'gemini-3.8-flash-high\\tGemini 3.8 Flash (High)\\n'\n`);
    chmodSync(agy, 0o755);
  };
  const deps = { path: () => agy, configDirs: () => [], customAgents: () => [] as CustomAgent[], env: { PATH: "/usr/bin:/bin" } };
  try {
    fake("1.4.2");
    const old = await describeAgent("antigravity", null, deps);
    expect(old.logged_in).toBe(true);
    expect(old.models.map((model) => model.id)).toEqual(["gemini-3.8-flash-high"]);
    expect(old.error).toBe("agy 1.4.2: Antigravity Bots need 1.5.4 or later");
    fake("1.5.6");
    expect((await describeAgent("antigravity", null, deps)).error).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Grok lists its accounts: the default first, then one per directory asked under its own GROK_HOME", async () => {
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { describeAgent } = await import("./status");
  const dir = mkdtempSync(join(tmpdir(), "grok-status-"));
  const grok = join(dir, "grok");
  // Signed in only where GROK_HOME names the "work" account; the default home is signed out.
  writeFileSync(grok, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "grok 1.0.89"; exit 0; fi
case "$GROK_HOME" in
  *work) printf 'Logged in with work@example.com.\\nDefault model: grok-build\\n- grok-build\\n- grok-fast\\n'; exit 0;;
  *) echo 'Not logged in. Run grok login.'; exit 1;;
esac
`);
  chmodSync(grok, 0o755);
  const work = join(dir, "grok work");
  try {
    const deps = { path: () => grok, configDirs: (runner: BotRunner) => (runner === "grok" ? [work] : []), customAgents: () => [] as CustomAgent[], env: { PATH: "/usr/bin:/bin" } };
    const result = await describeAgent("grok", null, deps);
    expect(result.logged_in).toBe(false);
    expect(result.accounts).toHaveLength(2);
    expect(result.accounts![0]).toMatchObject({ config_dir: null, logged_in: false, login_command: "grok login" });
    expect(result.accounts![1]).toMatchObject({ config_dir: work, logged_in: true, auth: "work@example.com", error: null });
    expect(result.accounts![1]!.login_command).toBe(`GROK_HOME='${work}' grok login`);
    // With no account listed there is no accounts list, as before.
    const plain = await describeAgent("grok", null, { ...deps, configDirs: () => [] });
    expect(plain.accounts).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
