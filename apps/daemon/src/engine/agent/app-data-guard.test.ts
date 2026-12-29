import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideAgentCall } from "../../claude-code/policy";
import { decideEndpointTool } from "../../project-api-tools";
import { APP_DATA_REFUSAL, isProtectedAppDataPath, registerAppDataDir, touchesProtectedAppData } from "./app-data-guard";
import { decideAction } from "./policy";

const HOME = "/Users/tester";
const DATA = `${HOME}/Library/Application Support/real-bot`;

function commandsFor(data: string, rel: string, caseFold: boolean): { refused: string[]; open: string[] } {
  const escaped = rel.replace(/ /g, "\\ ");
  const refused = [
    `cat "${data}/local-api.json"`,
    `cat ~/${escaped}/mail.sqlite`,
    `cat "$HOME/${rel}"/mail.sqlite`,
    `cat "$HOME"/${escaped}/local-api.json`,
    `sqlite3 "file:${data}/mail.sqlite?mode=ro" "select 1"`,
    `sqlite3 "${data}/mail.sqlite-wal" .dump`,
    `cat "${data}/inbox/../local-api.json"`,
    `cat "${data}/inbox/a b/../../local-api.json"`,
    `cat "${data}"/loc*`,
    `cat "${data}/$NAME"`,
    `cp -r "${data}" /tmp/x`,
    `rg token "${data}"`,
    `cd "${data}" && cat state.sqlite`,
    `ls "${data}/mail-cache"`,
    `python3 -c "import os;print(open(os.path.expanduser('~/${rel}/local-api.json')).read())"`,
  ];
  if (caseFold) refused.push(`cat "${data.toLowerCase()}/LOCAL-API.JSON"`);
  const open = [
    `sqlite3 "file:${data}/state.sqlite?mode=ro" ".backup /tmp/x.sqlite"`,
    `sqlite3 "file:$HOME/${rel}/state.sqlite?mode=ro" "select count(*) from turns"`,
    `cp "${data}"/state.sqlite* /tmp/`,
    `tail -50 "${data}/daemon.log"`,
    `cat "${data}/inbox/a b.txt"`,
    `rg "mail.sqlite|local-api.json" apps/daemon/src`,
    `cat apps/daemon/src/mail/cache-db.ts`,
    `ls "${data}-other"`,
  ];
  return { refused, open };
}

const DARWIN_COMMANDS = commandsFor(DATA, "Library/Application Support/real-bot", true);

describe("Deskfolk's own token and mail", () => {
  test("a command naming them, or the data folder as a whole, is refused; its other files are read", () => {
    for (const command of DARWIN_COMMANDS.refused) expect([command, touchesProtectedAppData(command, HOME, "darwin")]).toEqual([command, true]);
    for (const command of DARWIN_COMMANDS.open) expect([command, touchesProtectedAppData(command, HOME, "darwin")]).toEqual([command, false]);
    const linuxRel = ".local/share/real-bot";
    const linux = commandsFor(`${HOME}/${linuxRel}`, linuxRel, false);
    for (const command of linux.refused) expect([command, touchesProtectedAppData(command, HOME, "linux")]).toEqual([command, true]);
    for (const command of linux.open) expect([command, touchesProtectedAppData(command, HOME, "linux")]).toEqual([command, false]);
  });

  test("every agent's own rules refuse them, in every permission mode", () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "df-ws-")));
    const cwd = workspace;
    const hostRel = process.platform === "linux" ? ".local/share/real-bot" : "Library/Application Support/real-bot";
    const hostData = `${HOME}/${hostRel}`;
    const { refused, open } = commandsFor(hostData, hostRel, process.platform !== "linux");
    for (const permission of ["auto", "allow_all"] as const) {
      const shell = (command: string) => [
        decideAgentCall({ tool: "Bash", input: { command }, cwd, mode: "work", workspace, home: HOME, permission }),
        decideAction({ appName: "shell", vendorTool: "shell", command, cwd, paths: [] }, { mode: "work", workspace, home: HOME, permission }),
        // Antigravity's: its own folders open to it, the call already run.
        decideAction({ appName: "shell", vendorTool: "shell", command, cwd, paths: [] }, { mode: "work", workspace, home: HOME, permission, ownAgentDirs: [`${HOME}/.x`], ran: true }),
        decideEndpointTool({ action: { appName: "shell", vendorTool: "shell", command, cwd, paths: [] }, projectDir: workspace, permission, readOnly: false, configDirs: [], home: HOME }),
      ];
      for (const command of refused) for (const one of shell(command)) expect(one).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
      for (const command of open) for (const one of shell(command)) expect([command, one.kind]).toEqual([command, "allow"]);
      const path = `${hostData}/mail.sqlite`;
      expect(decideAgentCall({ tool: "Read", input: { file_path: path }, cwd, mode: "work", workspace, home: HOME, permission })).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
      expect(decideAgentCall({ tool: "Grep", input: { pattern: "token", path: hostData }, cwd, mode: "work", workspace, home: HOME, permission })).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
      expect(decideAction({ appName: "read_file", vendorTool: "read", cwd, paths: [path] }, { mode: "work", workspace, home: HOME, permission })).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
    }
    rmSync(workspace, { recursive: true, force: true });
  });

  test("a running instance's own folder counts wherever it is, links and the current directory too", () => {
    const dir = mkdtempSync(join(tmpdir(), "df-appdata-"));
    const ws = mkdtempSync(join(tmpdir(), "df-ws-"));
    const unregister = registerAppDataDir(dir);
    try {
      mkdirSync(join(dir, "inbox"));
      writeFileSync(join(dir, "local-api.json"), "{}");
      writeFileSync(join(dir, "inbox", "upload.txt"), "hello");
      symlinkSync(join(dir, "local-api.json"), join(ws, "link.json"));
      expect(isProtectedAppDataPath(join(dir, "local-api.json"), HOME)).toBe(true);
      expect(isProtectedAppDataPath(join(dir, "mail.sqlite-wal"), HOME)).toBe(true);
      expect(isProtectedAppDataPath(join(dir, "mail-cache", "a.bin"), HOME)).toBe(true);
      expect(isProtectedAppDataPath(dir, HOME)).toBe(true);
      expect(isProtectedAppDataPath(join(ws, "link.json"), HOME)).toBe(true);
      expect(isProtectedAppDataPath(join(dir, "inbox", "upload.txt"), HOME)).toBe(false);
      expect(isProtectedAppDataPath(join(dir, "state.sqlite"), HOME)).toBe(false);
      expect(touchesProtectedAppData("ls", HOME, process.platform, dir)).toBe(true);
      expect(touchesProtectedAppData("cat upload.txt", HOME, process.platform, join(dir, "inbox"))).toBe(false);
      expect(touchesProtectedAppData("cat ../local-api.json", HOME, process.platform, join(dir, "inbox"))).toBe(true);
    } finally {
      unregister();
    }
    expect(isProtectedAppDataPath(join(dir, "local-api.json"), HOME)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
    rmSync(ws, { recursive: true, force: true });
  });
});
