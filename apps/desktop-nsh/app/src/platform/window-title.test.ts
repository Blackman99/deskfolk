import "./install";
import { expect, test } from "nsh/test";
import { appWindowTitle, titleAppWindow } from "./window-title";

test("the app's window is named as the shell names the host: Deskfolk, or Deskfolk Dev for a development build", () => {
  expect(appWindowTitle({ development: false })).toBe("Deskfolk");
  expect(appWindowTitle({ development: true })).toBe("Deskfolk Dev");
  const asked: unknown[] = [];
  titleAppWindow({ set: (attributes) => void asked.push(attributes) });
  expect(asked).toEqual([{ title: appWindowTitle() }]);
});
