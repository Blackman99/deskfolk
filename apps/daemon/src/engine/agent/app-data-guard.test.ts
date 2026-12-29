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

const REFUSED = [
  `cat "${DATA}/local-api.json"`,
  `cat ~/Library/Application\\ Support/real-bot/mail.sqlite`,
  `cat ~/"Library/Application Support/real-bot"/mail.sqlite`.replace('~/"', '"$HOME/'),
  `cat "$HOME"/Library/Application\\ Support/real-bot/local-api.json`,
  `sqlite3 "file:${DATA}/mail.sqlite?mode=ro" "select 1"`,
  `sqlite3 "${DATA}/mail.sqlite-wal" .dump`,
  `cat "${DATA}/inbox/../local-api.json"`,
  `cat "${DATA}/inbox/a b/../../local-api.json"`,
  `cat "${DATA}"/loc*`,
  `cat "${DATA}/$NAME"`,
  `cp -r "${DATA}" /tmp/x`,
  `rg token "${DATA}"`,
  `cd "${DATA}" && cat state.sqlite`,
  `ls "${DATA}/mail-cache"`,
  `python3 -c "import os;print(open(os.path.expanduser('~/Library/Application Support/real-bot/local-api.json')).read())"`,
  `cat "${DATA.toLowerCase()}/LOCAL-API.JSON"`,
];
const OPEN = [
  `sqlite3 "file:${DATA}/state.sqlite?mode=ro" ".backup /tmp/x.sqlite"`,
  `sqlite3 "file:$HOME/Library/Application Support/real-bot/state.sqlite?mode=ro" "select count(*) from turns"`,
  `cp "${DATA}"/state.sqlite* /tmp/`,
  `tail -50 "${DATA}/daemon.log"`,
  `cat "${DATA}/inbox/a b.txt"`,
  `rg "mail.sqlite|local-api.json" apps/daemon/src`,
  `cat apps/daemon/src/mail/cache-db.ts`,
  `ls "${DATA}-other"`,
];

describe("Deskfolk's own token and mail", () => {
  test("a command naming them, or the data folder as a whole, is refused; its other files are read", () => {
    for (const command of REFUSED) expect([command, touchesProtectedAppData(command, HOME, "darwin")]).toEqual([command, true]);
    for (const command of OPEN) expect([command, touchesProtectedAppData(command, HOME, "darwin")]).toEqual([command, false]);
  });

  test("every agent's own rules refuse them, in every permission mode", () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "df-ws-")));
    const cwd = workspace;
    for (const permission of ["auto", "allow_all"] as const) {
      const shell = (command: string) => [
        decideAgentCall({ tool: "Bash", input: { command }, cwd, mode: "work", workspace, home: HOME, permission }),
        decideAction({ appName: "shell", vendorTool: "shell", command, cwd, paths: [] }, { mode: "work", workspace, home: HOME, permission }),
        // Antigravity's: its own folders open to it, the call already run.
        decideAction({ appName: "shell", vendorTool: "shell", command, cwd, paths: [] }, { mode: "work", workspace, home: HOME, permission, ownAgentDirs: [`${HOME}/.x`], ran: true }),
        decideEndpointTool({ action: { appName: "shell", vendorTool: "shell", command, cwd, paths: [] }, projectDir: workspace, permission, readOnly: false, configDirs: [], home: HOME }),
      ];
      for (const command of REFUSED) for (const one of shell(command)) expect(one).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
      for (const command of OPEN) for (const one of shell(command)) expect([command, one.kind]).toEqual([command, "allow"]);
      const path = `${DATA}/mail.sqlite`;
      expect(decideAgentCall({ tool: "Read", input: { file_path: path }, cwd, mode: "work", workspace, home: HOME, permission })).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
      expect(decideAgentCall({ tool: "Grep", input: { pattern: "token", path: DATA }, cwd, mode: "work", workspace, home: HOME, permission })).toEqual({ kind: "deny", reason: APP_DATA_REFUSAL });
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
