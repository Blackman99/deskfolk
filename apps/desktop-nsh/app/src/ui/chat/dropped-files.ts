import { readFile, stat } from "fs/promises";
import { DROPPED_FILE_MAX, mimeOfName, nameOfUri, pathOfFileUri, type UriFiles } from "./composer-state";

/**
 * Reads the local files a drop or a Finder copy names (`file:` URLs) into `File`s, of any type.
 * Left out, by name: a folder (an attachment is a file), a file over {@link DROPPED_FILE_MAX}
 * (its bytes would all go through the app), and one that cannot be read (gone, or outside what
 * nsh.json lets the app read). The type is the one the drop names (`mimeTypes`, by the file's
 * name), else the extension's. `fetch` takes no `file:` URL, so a desktop reads through `fs`
 * (`capabilities.fs.read`).
 */
export async function readUriFiles(uris: readonly string[], mimeTypes: readonly string[] = []): Promise<UriFiles> {
  const read: UriFiles = { files: [], folders: [], tooLarge: [], unreadable: [] };
  for (const [index, uri] of uris.entries()) {
    const name = nameOfUri(uri);
    try {
      const path = pathOfFileUri(uri);
      if (path) {
        const info = await stat(path);
        if (info.isDirectory()) {
          read.folders.push(name);
          continue;
        }
        if (info.size > DROPPED_FILE_MAX) {
          read.tooLarge.push(name);
          continue;
        }
      }
      const bytes = path ? await readFile(path) : new Uint8Array(await (await fetch(uri)).arrayBuffer());
      read.files.push(new File([bytes as Uint8Array<ArrayBuffer>], name, { type: mimeTypes[index] || mimeOfName(name) }));
    } catch {
      read.unreadable.push(name);
    }
  }
  return read;
}
