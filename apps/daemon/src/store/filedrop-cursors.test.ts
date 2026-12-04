import { describe, expect, test } from "bun:test";
import { FILE_DROP_SESSION_ID, FILEDROP_DESKTOP_RECEIVER, type ClientEvent } from "@real-bot/protocol";
import { Store } from "./index";

function addDevice(store: Store, id: string, name: string, revoked = 0): void {
  store.db.run(
    `INSERT INTO remote_devices (
       device_id, name, ua_hint, dh_pk, signing_pk, enrollment_pk,
       grant_epoch, generation, revoked, pairing_id, onboarding_until, last_active_at
     ) VALUES (?, ?, 'Mobile', ?, ?, ?, 1, 1, ?, ?, 0, 1)`,
    [id, name, `dh_${id}`, `sig_${id}`, `enr_${id}`, revoked, `pair_${id}`],
  );
}

describe("file-drop message origin and per-receiver read cursors", () => {
  test("tracks origin_device and origin_name, normalizing local to desktop", () => {
    const store = new Store();
    store.ensureFileDropSession();
    addDevice(store, "dev_phone_a", "Pixel 9");

    const fromLocal = store.postMessage(FILE_DROP_SESSION_ID, { body: "from mac", origin_device: "local" });
    expect(fromLocal.origin_device).toBe(FILEDROP_DESKTOP_RECEIVER);
    expect(fromLocal.origin_name).toBeUndefined();

    const fromPhone = store.postMessage(FILE_DROP_SESSION_ID, { body: "from phone", origin_device: "dev_phone_a" });
    expect(fromPhone.origin_device).toBe("dev_phone_a");
    expect(fromPhone.origin_name).toBe("Pixel 9");

    const legacy = store.postMessage(FILE_DROP_SESSION_ID, { body: "legacy" });
    expect(legacy.origin_device).toBeUndefined();
    expect(legacy.origin_name).toBeUndefined();
  });

  test("computes independent unread per receiver and never lets sender clear another device", () => {
    const store = new Store();
    store.ensureFileDropSession();
    addDevice(store, "dev_phone_a", "Phone A");
    addDevice(store, "dev_phone_b", "Phone B");

    // Legacy line with no origin counts as unread for nobody.
    store.postMessage(FILE_DROP_SESSION_ID, { body: "before origin" });
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({});

    // Phone A posts: desktop and Phone B get +1, Phone A does not.
    const m1 = store.postMessage(FILE_DROP_SESSION_ID, { body: "hello from A", origin_device: "dev_phone_a" });
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({
      desktop: 1,
      dev_phone_b: 1,
    });

    // Phone A marks read up to its own message: desktop and Phone B remain unread!
    store.markSessionRead(FILE_DROP_SESSION_ID, { through_message_id: m1.id, receiver_id: "dev_phone_a" });
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({
      desktop: 1,
      dev_phone_b: 1,
      dev_phone_a: 0,
    });

    // Desktop reads: only desktop drops to 0, Phone B stays 1.
    store.markSessionRead(FILE_DROP_SESSION_ID, { through_message_id: m1.id, receiver_id: "local" });
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({
      desktop: 0,
      dev_phone_b: 1,
      dev_phone_a: 0,
    });

    // Desktop posts: Phone A and Phone B increment, desktop stays 0.
    const m2 = store.postMessage(FILE_DROP_SESSION_ID, { body: "reply from mac", origin_device: "desktop" });
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({
      desktop: 0,
      dev_phone_a: 1,
      dev_phone_b: 2,
    });

    // Newly paired Phone C after existing history starts with 0 unread until the next message arrives.
    addDevice(store, "dev_phone_c", "Phone C");
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver?.dev_phone_c ?? 0).toBe(0);
    store.postMessage(FILE_DROP_SESSION_ID, { body: "after C paired", origin_device: "desktop" });
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({
      desktop: 0,
      dev_phone_a: 2,
      dev_phone_b: 3,
      dev_phone_c: 1,
    });

    // Revoked device disappears from unread_by_receiver.
    store.db.run(`UPDATE remote_devices SET revoked = 1 WHERE device_id = ?`, ["dev_phone_b"]);
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver?.dev_phone_b).toBeUndefined();

    // Clearing messages zeroes every receiver's unread.
    store.clearSessionMessages(FILE_DROP_SESSION_ID);
    expect(store.getSession(FILE_DROP_SESSION_ID).unread_by_receiver).toEqual({
      desktop: 0,
      dev_phone_a: 0,
      dev_phone_c: 0,
    });
    expect(m2.id).toBeTruthy();
  });

  test("emits a session.upsert durable event with updated unread_by_receiver when cursor advances", () => {
    const store = new Store();
    store.ensureFileDropSession();
    addDevice(store, "dev_phone_a", "Phone A");

    const emitted: ClientEvent[] = [];
    store.onCommit((event) => emitted.push(event));

    const m1 = store.postMessage(FILE_DROP_SESSION_ID, { body: "ping", origin_device: "dev_phone_a" });
    const postMsg = emitted.find((e) => e.event === "message.created" && e.id === m1.id);
    expect(postMsg && "origin_device" in postMsg ? postMsg.origin_device : null).toBe("dev_phone_a");
    expect(postMsg && "origin_name" in postMsg ? postMsg.origin_name : null).toBe("Phone A");
    const postUpsert = emitted.filter(
      (e) => e.event === "session.upsert" && e.id === FILE_DROP_SESSION_ID,
    );
    expect(postUpsert.length).toBeGreaterThan(0);
    expect((postUpsert[postUpsert.length - 1] as { unread_by_receiver?: Record<string, number> }).unread_by_receiver).toEqual({
      desktop: 1,
    });

    emitted.length = 0;
    store.markSessionRead(FILE_DROP_SESSION_ID, { through_message_id: m1.id, receiver_id: "desktop" });
    const readUpsert = emitted.filter(
      (e) => e.event === "session.upsert" && e.id === FILE_DROP_SESSION_ID,
    );
    expect(readUpsert.length).toBeGreaterThan(0);
    expect((readUpsert[readUpsert.length - 1] as { unread_by_receiver?: Record<string, number> }).unread_by_receiver).toEqual({
      desktop: 0,
    });
  });
});
