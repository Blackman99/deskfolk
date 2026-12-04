/**
 * Deskfolk on NSH. The browser globals and the shell bridge go in first, the device's storage is
 * read, and only then do the messenger's modules load (some read `localStorage` as they load).
 */
import "./src/platform/install";
import { mount } from "nsh";
import { appRoot } from "./src/platform/app-window";
import { loadStorage } from "./src/platform/globals";

void loadStorage()
  .then(() => import("./src/Main"))
  .then(({ Main }) => mount(appRoot(Main)));
