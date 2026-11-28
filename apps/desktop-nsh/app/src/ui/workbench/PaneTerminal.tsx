/**
 * A terminal tab: a head saying where the shell is and how it is, with Stop and 结束会话, over
 * NSH's own `Terminal` (`src/NshTerminal.tsx`; the macOS native view under `--terminal native`) on
 * the runtime's pty. The tab's own session when it names one, else a new shell in the workspace,
 * which the tab then remembers (`onBind`).
 *
 * Closing the tab, or the pane it is in, only takes the shell off the screen: it runs on, to be
 * reattached from Tools, + or an empty pane. 结束会话 is what ends it, behind a second press while
 * it is running; the runtime then forgets it and the workbench drops the tab. A shell that exits
 * keeps its tab, its last screen and how it ended showing; closing the tab then forgets it
 * (`ShellWorkbench.commitLayout`), since nothing is left running.
 *
 * No tab row of sessions and no search here; selecting and copying are the terminal's own.
 */
import { colorScheme, effect, signal, Text, untracked, View } from "nsh";
import type { Terminal as TerminalRow } from "@real-bot/protocol";
import { nativeTerminal } from "../../launch";
import { statusLabel } from "../../m/overlays/terminals.ts";
import { Terminal } from "../../native";
import { NshTerminal } from "../lazy-views";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { onGlassCard, SEAM_BORDER } from "../glass";
import { ui } from "../interface/hooks";
import { tip } from "../tip";

export function PaneTerminal(props: { terminalId: string | null; onBind: (id: string | null) => void }) {
  /** On a glass card (`glass.ts`) this leaves its ground to the card, so the terminal lets the glass through too. */
  const glassCard = onGlassCard();
  const error = signal<string | null>(null);
  const opening = signal(false);
  /** The session whose 结束会话 was pressed once while it ran; the second press ends it. */
  const arming = signal<string | null>(null);
  const workspace = () => runtime.snapshot.settings.workspace_path;
  const row = (): TerminalRow | null => {
    const id = props.terminalId;
    return id ? (runtime.terminals.find((candidate) => candidate.id === id) ?? null) : null;
  };

  effect(() => {
    const cwd = workspace();
    if (props.terminalId || !cwd || untracked(opening)) return;
    const client = runtime.client;
    if (!client) return;
    opening.set(true);
    client
      .openTerminal(cwd, 30, 100)
      .then((terminal) => {
        props.onBind(terminal.id);
        void runtime.refreshTerminals();
      })
      .catch((e: unknown) => error.set(String(e)))
      .finally(() => opening.set(false));
  });

  /** The shell ended: the runtime's event says how; reading the list again covers a missed one. */
  const exited = () => void runtime.refreshTerminals();

  const stop = (id: string) => {
    void runtime.client?.terminalSignal(id, "SIGINT").catch((e: unknown) => error.set(String(e)));
  };

  /** Ends the session: the runtime forgets it, and the workbench drops the tab with it. */
  const end = (id: string) => {
    arming.set(null);
    void runtime.endTerminal(id);
  };

  const head = (r: () => TerminalRow) => {
    const t = () => copy().terminal;
    return (
      <View testID="terminal-head" class={`flex-row items-center gap-2 px-2 py-[6px] border-b ${SEAM_BORDER}`}>
        {/* Where the shell is. The tab above names it; the path is what tells two apart. */}
        <View class="flex-1 shrink min-w-0 flex-row items-center gap-2">
          <Text testID="terminal-cwd" tooltip={tip(r().cwd)} class="shrink min-w-0 line-clamp-1 font-mono text-[12px] text-ink-muted">
            {r().cwd}
          </Text>
          <If when={statusLabel(r(), copy())}>{(label) => <Text testID="terminal-status" class="shrink-0 text-[11px] text-ink-muted opacity-75">{label()}</Text>}</If>
        </View>
        <View class="shrink-0 flex-row items-center gap-[6px]">
          <If when={r().status === "live"}>
            <Button size="sm" variant="secondary" testID="terminal-stop" onPress={() => stop(r().id)}>
              {t().stop}
            </Button>
          </If>
          <If
            when={arming() === r().id && r().status === "live"}
            else={
              <Button
                size="sm"
                variant="secondary"
                testID="terminal-end"
                onPress={() => {
                  if (r().status === "live") arming.set(r().id);
                  else end(r().id);
                }}
              >
                {t().end}
              </Button>
            }
          >
            <Text testID="terminal-end-note" class="shrink-0 text-[12px] text-ink-muted">
              {t().endConfirm}
            </Text>
            <Button size="sm" variant="danger-soft" testID="terminal-end-confirm" onPress={() => end(r().id)}>
              {t().end}
            </Button>
            <Button size="sm" variant="secondary" testID="terminal-end-cancel" onPress={() => arming.set(null)}>
              {copy().detail.cancel}
            </Button>
          </If>
        </View>
      </View>
    );
  };

  return (
    <View testID="pane-terminal" class={ui("terminal", `flex-1 min-h-0 ${glassCard() ? "" : "bg-pane"}`)}>
      <If when={row()}>{(r) => head(r)}</If>
      <If when={error() && props.terminalId}>
        <Text testID="terminal-error" class="px-3 py-1 text-[12px] text-danger-text">
          {error()}
        </Text>
      </If>
      <If
        when={props.terminalId}
        else={
          <Text class="m-auto p-6 text-[13px] text-ink-muted text-center">
            {error() ?? (workspace() ? copy().terminal.open : copy().terminal.needsWorkspace)}
          </Text>
        }
      >
        {(id) =>
          nativeTerminal ? (
            <Terminal
              terminalId={id()}
              fontSize={13}
              dark={colorScheme() === "dark"}
              onExit={exited}
              onError={(e: { message: string }) => error.set(e.message)}
              style={{ flex: 1 }}
            />
          ) : (
            <NshTerminal id={id()} onExit={exited} />
          )
        }
      </If>
    </View>
  );
}
