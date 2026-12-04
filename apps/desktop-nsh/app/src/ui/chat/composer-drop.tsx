/**
 * Files from outside the app staged on a composer, a Bot's (`Composer`) or a project session's
 * (`ProjectComposer`), the same way for both: dropped from Finder on the conversation, copied in
 * Finder and pasted, or picked with the attach button. Any type goes out. What cannot (a folder, a
 * file over 512 MB, one the app cannot read) is said in a toast rather than left out without a word.
 * `DropVeil` is what the composer's card shows while files are dragged over the conversation.
 */
import { Picker, platform, Text, View } from "nsh";
import type { ComposerAttachments } from "../../m/chat/composer-attachments.svelte";
import { showToast } from "../../m/toast.svelte";
import { copy } from "../../runtime";
import { Icon } from "../Icon";
import { DROPPED_FILE_MAX, filesFromUris, type UriFiles } from "./composer-state";

/** Mobile remote uploads hash each file in memory and stream at ~0.9 MB/s; cap one message at 100 MB. */
export const MOBILE_UPLOAD_TOTAL_MAX = 100 * 1024 * 1024;

/** Reads what a drop or a Finder copy names (`file:` URLs) into files; a test or a story brings its own. */
export type ReadUris = (uris: readonly string[], mimeTypes?: readonly string[]) => Promise<UriFiles>;

/** A drop or a Finder copy: its files staged, what was left out said. */
export async function stageUris(files: ComposerAttachments, uris: readonly string[], mimeTypes?: readonly string[], read: ReadUris = filesFromUris): Promise<void> {
  if (uris.length === 0) return;
  const got = await read(uris, mimeTypes);
  if (got.files.length > 0) files.addFiles(got.files);
  sayLeftOut(got);
}

/** One toast for whatever was not staged; nothing when everything was. */
export function sayLeftOut(left: { folders?: string[]; tooLarge?: string[]; unreadable?: string[] }): void {
  const text = copy().composer.notAttached({ folders: left.folders ?? [], tooLarge: left.tooLarge ?? [], unreadable: left.unreadable ?? [] });
  if (text) showToast(text, { tone: "error" });
}

function capMobileBatch(incoming: readonly File[], existingBytes = 0): { accepted: File[]; capped: boolean } {
  if (platform.desktop) return { accepted: [...incoming], capped: false };
  const accepted: File[] = [];
  let total = existingBytes;
  let capped = false;
  for (const file of incoming) {
    if (total + file.size > MOBILE_UPLOAD_TOTAL_MAX) {
      capped = true;
      continue;
    }
    accepted.push(file);
    total += file.size;
  }
  return { accepted, capped };
}

/** Pick photos/videos via the gallery/camera picker (preserves HEIC transcoding on mobile). */
export async function pickImagesFromDevice(existingBytes = 0): Promise<File[]> {
  try {
    const picked = await Picker.pickImages({ multiple: true });
    const raw = picked.map((row) => row.file);
    const { accepted, capped } = capMobileBatch(raw, existingBytes);
    if (capped) showToast(copy().composer.mobileBatchTooLarge, { tone: "error" });
    return accepted;
  } catch {
    return [];
  }
}

/** Pick arbitrary files (PDF, archives, docs, media) via native dialog on desktop or file input on web. */
export async function pickAnyFilesFromDevice(existingBytes = 0): Promise<File[]> {
  try {
    const maxSize = platform.desktop ? DROPPED_FILE_MAX : MOBILE_UPLOAD_TOTAL_MAX;
    const picked = await Picker.pickFiles({ multiple: true, maxSize });
    const raw = picked.flatMap((row) => (row.file ? [row.file] : []));
    const overSingle = picked.filter((row) => !row.file).map((row) => row.name);
    const { accepted, capped } = capMobileBatch(raw, existingBytes);
    if (!platform.desktop && (overSingle.length > 0 || capped)) {
      showToast(copy().composer.mobileBatchTooLarge, { tone: "error" });
    } else if (overSingle.length > 0) {
      sayLeftOut({ tooLarge: overSingle });
    }
    return accepted;
  } catch {
    return [];
  }
}

function stagedBytesOf(files: ComposerAttachments): number {
  return files.pendingAttachments.reduce((sum, item) => sum + item.file.size, 0);
}

/** Stage photos/videos from the gallery/camera into a composer. */
export async function pickImagesInto(files: ComposerAttachments): Promise<void> {
  const accepted = await pickImagesFromDevice(stagedBytesOf(files));
  if (accepted.length > 0) files.addFiles(accepted);
}

/** Stage arbitrary files into a composer (respecting desktop 512 MB / mobile 100 MB caps). */
export async function pickAnyFilesInto(files: ComposerAttachments): Promise<void> {
  const accepted = await pickAnyFilesFromDevice(stagedBytesOf(files));
  if (accepted.length > 0) files.addFiles(accepted);
}

/**
 * The attach button. On a desktop the system's open dialog, which takes a file of any type; on a
 * phone the photo picker by default, while callers can also offer `pickAnyFilesInto`.
 */
export async function pickInto(files: ComposerAttachments): Promise<void> {
  if (platform.desktop) {
    await pickAnyFilesInto(files);
    return;
  }
  await pickImagesInto(files);
}

/** Over the composer's card while files are dragged over the conversation: where they go. */
export function DropVeil(props: { shown: boolean; testID: string }) {
  return (
    <If when={props.shown}>
      <View
        testID={props.testID}
        accessible={false}
        class="absolute left-0 top-0 right-0 bottom-0 flex-row items-center justify-center gap-2 rounded-(--radius-xl) border-2 border-dashed border-brand bg-input-bg"
        style={{ pointerEvents: "none" }}
      >
        <Icon name="paperclip" size={16} class="tint-brand" />
        <Text class="text-[14px] font-medium text-brand">{copy().composer.dropFiles}</Text>
      </View>
    </If>
  );
}
