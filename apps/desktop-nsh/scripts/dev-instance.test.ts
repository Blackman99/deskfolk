import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KEYCHAIN_SERVICE, LOCAL_API_BIND, LOCAL_API_PORT } from "../../../packages/protocol/src/index.ts";
import {
  APP_ICON,
  APP_ICON_FILE,
  appBuildPlan,
  assertApartFromStable,
  chosenInstance,
  DEV_APP_NAME,
  devDataDir,
  devInstance,
  installedRuntime,
  isInstalledCommand,
  originOf,
  placeAppIcon,
  publishDevBuild,
  publishLeanBuild,
  sharedRemoteHost,
  STABLE_INSTANCE_FLAG,
  stableDataDir,
  stableInstance,
  stopRuntime,
  type DevInstance,
} from "./dev-instance";

describe("the dev instance stays apart from the stable one", () => {
  const home = "/Users/someone";

  test("beside each platform's stable directory", () => {
    expect(devDataDir(home, { platform: "darwin", env: {} })).toBe("/Users/someone/Library/Application Support/real-bot-nsh-dev");
    expect(devDataDir("/home/a", { platform: "linux", env: {} })).toBe("/home/a/.local/share/real-bot-nsh-dev");
    expect(devDataDir("C:\\Users\\a", { platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" } })).toBe(
      "C:\\Users\\a\\AppData\\Local\\real-bot-nsh-dev",
    );
  });

  test("its own port, data directory and Keychain service", () => {
    const dev = devInstance(home);
    expect(dev.port).not.toBe(LOCAL_API_PORT);
    expect(dev.bind).not.toContain(String(LOCAL_API_PORT));
    expect(dev.dataDir).not.toBe(stableDataDir(home));
    expect(dev.keychainService).not.toBe(KEYCHAIN_SERVICE);
    expect(() => assertApartFromStable(dev, home)).not.toThrow();
  });

  test("refuses the stable port", () => {
    const dev = { ...devInstance(home), port: LOCAL_API_PORT, bind: `127.0.0.1:${LOCAL_API_PORT}` };
    expect(() => assertApartFromStable(dev, home)).toThrow(/stable port/);
  });

  test("refuses the stable data directory, however it is spelled", () => {
    const dev = { ...devInstance(home), dataDir: `${stableDataDir(home)}/../real-bot` };
    expect(() => assertApartFromStable(dev, home)).toThrow(/stable data directory/);
  });

  test("refuses the stable Keychain service", () => {
    const dev = { ...devInstance(home), keychainService: KEYCHAIN_SERVICE };
    expect(() => assertApartFromStable(dev, home)).toThrow(/stable Keychain service/);
  });
});

describe("--stable-instance: the NSH build as the one you use", () => {
  const home = "/Users/someone";

  test("only when asked for by name", () => {
    expect(chosenInstance(["bun", "dev.ts"], home)).toEqual(devInstance(home));
    expect(chosenInstance(["bun", "dev.ts", "--schedule"], home)).toEqual(devInstance(home));
    expect(chosenInstance(["bun", "dev.ts", STABLE_INSTANCE_FLAG], home)).toEqual(stableInstance(home));
  });

  test("is the stable instance's port, data directory and Keychain service", () => {
    const stable = stableInstance(home, { platform: "darwin", env: {} });
    expect(stable).toEqual({
      bind: LOCAL_API_BIND,
      port: LOCAL_API_PORT,
      dataDir: "/Users/someone/Library/Application Support/real-bot",
      keychainService: KEYCHAIN_SERVICE,
    });
    expect(originOf(stable)).toBe("http://127.0.0.1:17890");
    expect(() => assertApartFromStable(stable, home, { platform: "darwin", env: {} })).toThrow();
  });

  test("takes the installed app's runtime for what it is", () => {
    expect(isInstalledCommand("/Applications/Deskfolk.app/Contents/MacOS/real-bot-daemon --desktop-remote-channel")).toBe(true);
    expect(isInstalledCommand("/Users/someone/.bun/bin/bun apps/desktop-nsh/scripts/dev-runtime.ts --stable-instance")).toBe(false);
    expect(isInstalledCommand("")).toBe(false);
  });

  test("a dev database seeded from the stable one shares its relay host; its own does not", () => {
    const root = mkdtempSync(join(tmpdir(), "nsh-shared-remote-"));
    const make = (name: string, host?: string) => {
      const dir = join(root, name);
      mkdirSync(dir);
      if (host === undefined) return dir;
      const db = new Database(join(dir, "state.sqlite"));
      db.run("CREATE TABLE remote_host (singleton INTEGER PRIMARY KEY, host_id TEXT)");
      db.run("INSERT INTO remote_host VALUES (1, ?)", [host]);
      db.close();
      return dir;
    };
    try {
      const stable = make("stable", "H1");
      expect(sharedRemoteHost(make("seeded", "H1"), stable)).toBe("H1");
      expect(sharedRemoteHost(make("own", "H2"), stable)).toBeUndefined();
      expect(sharedRemoteHost(make("fresh"), stable)).toBeUndefined();
      expect(sharedRemoteHost(make("seeded2", "H1"), join(root, "missing"))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a directory nobody holds has no installed runtime", () => {
    const dir = mkdtempSync(join(tmpdir(), "nsh-stable-holder-"));
    try {
      expect(installedRuntime(dir)).toBeUndefined();
      writeFileSync(join(dir, "local-api.json"), JSON.stringify({ pid: process.pid, port: LOCAL_API_PORT, token: "t" }));
      expect(installedRuntime(dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("--restart-runtime: stopping the runtime that answers", () => {
  // A stand-in for a runtime: answers the window's quit when the token is right, then exits unless
  // told to outlive it. It prints the port it took.
  const FAKE_RUNTIME = `
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/runtime/quit") return new Response(null, { status: 404 });
      if (req.headers.get("authorization") !== "Bearer " + process.env.FAKE_TOKEN) return new Response(null, { status: 401 });
      if (process.env.FAKE_EXIT === "1") setTimeout(() => process.exit(0), 50);
      return new Response(null, { status: 204 });
    } });
    console.log(String(server.port));
  `;

  async function fakeRuntime(exitOnQuit = true) {
    const dataDir = mkdtempSync(join(tmpdir(), "nsh-restart-runtime-"));
    const child = Bun.spawn([process.execPath, "-e", FAKE_RUNTIME], {
      stdout: "pipe",
      env: { ...process.env, FAKE_TOKEN: "t0k", FAKE_EXIT: exitOnQuit ? "1" : "" },
    });
    const reader = child.stdout.getReader();
    let text = "";
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    const port = Number(text.trim());
    const instance: DevInstance = { bind: `127.0.0.1:${port}`, port, dataDir, keychainService: "test" };
    const writeLocalApi = (fields: Record<string, unknown> = {}) =>
      writeFileSync(
        join(dataDir, "local-api.json"),
        JSON.stringify({ pid: child.pid, port, token: "t0k", started_at: new Date().toISOString(), ...fields }),
      );
    writeLocalApi();
    const done = () => {
      child.kill();
      rmSync(dataDir, { recursive: true, force: true });
    };
    return { child, instance, writeLocalApi, done };
  }

  test("asks it to quit with its token and returns once its process is gone", async () => {
    const fake = await fakeRuntime();
    try {
      expect(await stopRuntime(fake.instance)).toBe(fake.child.pid);
      expect(fake.child.exitCode).toBe(0);
    } finally {
      fake.done();
    }
  });

  test("a refused quit is an error, and the runtime stays up", async () => {
    const fake = await fakeRuntime();
    try {
      fake.writeLocalApi({ token: "stale" });
      await expect(stopRuntime(fake.instance)).rejects.toThrow(/refused to quit: 401/);
      expect(fake.child.exitCode).toBeNull();
    } finally {
      fake.done();
    }
  });

  test("leaves alone a runtime whose local-api.json names another port", async () => {
    const fake = await fakeRuntime();
    try {
      fake.writeLocalApi({ port: fake.instance.port + 1 });
      await expect(stopRuntime(fake.instance)).rejects.toThrow(/names port/);
      expect(fake.child.exitCode).toBeNull();
    } finally {
      fake.done();
    }
  });

  test("without local-api.json there is nothing to ask", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nsh-restart-runtime-"));
    try {
      await expect(stopRuntime({ ...devInstance(), dataDir: dir })).rejects.toThrow(/no readable local-api.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("gives up when the process outlives its quit", async () => {
    const fake = await fakeRuntime(false);
    try {
      await expect(stopRuntime(fake.instance, 300)).rejects.toThrow(/did not stop within/);
      expect(fake.child.exitCode).toBeNull();
    } finally {
      fake.done();
    }
  });
});

describe("the dev app wears the app's icon", () => {
  test("placed once in Resources, again only when it changes", () => {
    const app = join(mkdtempSync(join(tmpdir(), "nsh-dev-icon-")), `${DEV_APP_NAME}.app`);
    try {
      expect(placeAppIcon(app)).toBe(true);
      const placed = join(app, "Contents", "Resources", APP_ICON_FILE);
      expect(readFileSync(placed).equals(readFileSync(APP_ICON))).toBe(true);
      expect(placeAppIcon(app)).toBe(false);
      writeFileSync(placed, "stale");
      expect(placeAppIcon(app)).toBe(true);
      expect(readFileSync(placed).equals(readFileSync(APP_ICON))).toBe(true);
    } finally {
      rmSync(dirname(app), { recursive: true, force: true });
    }
  });

  test("is the icns every build wears, named in both bundles' Info.plist", () => {
    expect(readFileSync(APP_ICON).subarray(0, 4).toString("latin1")).toBe("icns");
    const dev = readFileSync(join(import.meta.dir, "dev.ts"), "utf8");
    expect(dev).toContain("<key>CFBundleIconFile</key><string>${APP_ICON_FILE}</string>");
    expect(dev).toContain("placeAppIcon(");
    // package.ts writes both bundles' Info.plist with `infoPlist` (package.test.ts reads it back).
    const packaging = readFileSync(join(import.meta.dir, "package.ts"), "utf8");
    expect(packaging).toContain(`entry("CFBundleIconFile", APP_ICON_FILE)`);
    expect(packaging.match(/placeAppIcon\(app\)/g)?.length).toBe(2);
  });
});

describe("the app build dev.ts runs", () => {
  test("plain on macOS: split source chunks with externalized maps kept on disk outside the shell folder", () => {
    expect(appBuildPlan("App.tsx", "/b/app", false, "darwin")).toEqual({
      args: ["build", "App.tsx", "--out", "/b/app-stage", "--split"],
      bundle: join("/b/app", "bundle.js"),
      stage: "/b/app-stage",
      mapDir: "/b/app-map",
    });
  });

  test("plain on Linux/Windows: single source bundle with externalized maps (NSH's Linux and Windows hosts load no chunks)", () => {
    for (const platform of ["linux", "win32"] as const) {
      expect(appBuildPlan("App.tsx", "/b/app", false, platform)).toEqual({
        args: ["build", "App.tsx", "--out", "/b/app-stage"],
        bundle: join("/b/app", "bundle.js"),
        stage: "/b/app-stage",
        mapDir: "/b/app-map",
      });
    }
  });

  test("lean: the release package's bytecode, built aside and published into the shell's folder", () => {
    expect(appBuildPlan("App.tsx", "/b/app", true)).toEqual({
      args: ["build", "App.tsx", "--out", "/b/app-stage", "--release"],
      bundle: join("/b/app", "bundle.nshc"),
      stage: "/b/app-stage",
      mapDir: null,
    });
  });

  test("a published plain build keeps split JS chunks in out and moves source maps to mapDir", () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-publish-"));
    try {
      const stage = join(dir, "app-stage");
      const out = join(dir, "app");
      const mapDir = join(dir, "app-map");
      mkdirSync(stage);
      mkdirSync(out);
      for (const [name, body] of [
        ["bundle.js", "entry"],
        ["bundle.js.map", "{\"v\":3}"],
        ["bundle.nshc", "bytecode"],
        ["GitPane.js", "chunk"],
        ["GitPane.js.map", "{\"chunk\":1}"],
        ["app.json", "{}"],
        ["capabilities.json", "{}"],
      ]) {
        writeFileSync(join(stage, name), body);
      }
      writeFileSync(join(out, "stale.js"), "old");
      writeFileSync(join(out, "bundle.nshc"), "old");
      writeFileSync(join(out, "bundle.js.map"), "old");
      publishDevBuild(stage, out, mapDir);
      expect(readdirSync(out).sort()).toEqual(["GitPane.js", "app.json", "bundle.js", "capabilities.json"]);
      expect(readdirSync(mapDir).sort()).toEqual(["GitPane.js.map", "bundle.js.map"]);
      expect(readFileSync(join(out, "bundle.js"), "utf8")).toBe("entry");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a published lean build has no map or source beside the bytecode, a plain build's leftovers included", () => {
    const dir = mkdtempSync(join(tmpdir(), "lean-publish-"));
    try {
      const stage = join(dir, "app-stage");
      const out = join(dir, "app");
      mkdirSync(stage);
      mkdirSync(out);
      for (const [name, body] of [["bundle.nshc", "bytecode"], ["bundle.js", "source"], ["bundle.js.map", "{}"], ["app.json", "{}"], ["capabilities.json", "{}"]]) {
        writeFileSync(join(stage, name), body);
      }
      writeFileSync(join(out, "bundle.js"), "old source");
      writeFileSync(join(out, "GitPane.js"), "old chunk");
      writeFileSync(join(out, "bundle.js.map"), "old map");
      publishLeanBuild(stage, out);
      expect(readdirSync(out).sort()).toEqual(["app.json", "bundle.nshc", "capabilities.json"]);
      expect(readFileSync(join(out, "bundle.nshc"), "utf8")).toBe("bytecode");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
