import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_DROP_SESSION_ID, FILEDROP_DESKTOP_RECEIVER, type Message, type SessionSummary } from "@real-bot/protocol";
import { ulid } from "./ids";
import { createLocalApi } from "./local-api";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";

function addDevice(store: Store, id: string, name: string): void {
  store.db.run(
    `INSERT INTO remote_devices (
       device_id, name, ua_hint, dh_pk, signing_pk, enrollment_pk,
       grant_epoch, generation, revoked, pairing_id, onboarding_until, last_active_at
     ) VALUES (?, ?, 'Mobile', ?, ?, ?, 1, 1, 0, ?, 0, 1)`,
    [id, name, `dh_${id}`, `sig_${id}`, `enr_${id}`, `pair_${id}`],
  );
}

describe("file-drop HTTP routes (origin, per-receiver read, filters, capability)", () => {
  test("dispatches desktop vs remote scopes, enforces non-filedrop 422, and advertises fileDropFilter", async () => {
    const ws = mkdtempSync(join(tmpdir(), "real-bot-fd-api-"));
    const store = new Store({ endpointKey: memoryKeyStore() });
    const api = createLocalApi({ store, token: "test-token", schedule: false });
    try {
      await store.patchSettings({ workspace_path: ws });
      store.ensureFileDropSession();
      addDevice(store, "dev_pixel", "Pixel 9");
      const { direct_session } = store.createBot({ name: "Helper", duties: "help", boundaries: "none" });

      expect(store.readSnapshot().fileDropFilter).toBe(true);

      const post = async (deviceId: string, body: string) => {
        const req = new Request(`http://localhost/v1/sessions/${FILE_DROP_SESSION_ID}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        });
        const res = await api.dispatchBusiness(req, { deviceId, requestId: ulid() });
        expect(res.status).toBe(201);
        return (await res.json()) as Message;
      };

      const mPhone = await post("dev_pixel", "https://example.com/from-phone");
      expect(mPhone.origin_device).toBe("dev_pixel");
      expect(mPhone.origin_name).toBe("Pixel 9");

      const mMac = await post("local", "note from desktop");
      expect(mMac.origin_device).toBe(FILEDROP_DESKTOP_RECEIVER);
      expect(mMac.origin_name).toBeUndefined();

      // Phone reading does NOT clear desktop's unread.
      const phoneReadRes = await api.dispatchBusiness(
        new Request(`http://localhost/v1/sessions/${FILE_DROP_SESSION_ID}/read`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ through_message_id: mPhone.id }),
        }),
        { deviceId: "dev_pixel", requestId: ulid() },
      );
      expect(phoneReadRes.status).toBe(200);
      const afterPhoneRead = (await phoneReadRes.json()) as SessionSummary;
      expect(afterPhoneRead.unread_by_receiver).toEqual({
        desktop: 1,
        dev_pixel: 1,
      });

      // Filtered GET works on filedrop.
      const linksRes = await api.dispatchBusiness(
        new Request(`http://localhost/v1/sessions/${FILE_DROP_SESSION_ID}/messages?category=link&origin=remote`),
        { deviceId: "local", requestId: ulid() },
      );
      expect(linksRes.status).toBe(200);
      const links = (await linksRes.json()) as { items: Message[]; next: string | null };
      expect(links.items.map((m) => m.id)).toEqual([mPhone.id]);

      await expect(
        api.dispatchBusiness(
          new Request(`http://localhost/v1/sessions/${direct_session.id}/messages?category=link`),
          { deviceId: "local", requestId: ulid() },
        ),
      ).rejects.toMatchObject({ status: 422 });
    } finally {
      api.scheduler?.stop();
      store.close();
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
