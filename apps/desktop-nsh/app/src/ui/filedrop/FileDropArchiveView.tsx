/**
 * Categorized browser over the file-drop session (`All` / `Images` / `Files` / `Links` / `Text`),
 * with search, origin filter, multi-select batch actions, bounded-concurrency thumbnails,
 * desktop Finder drag-and-drop direct send, mobile quick-send, and automatic read reporting.
 */
import { cleanup, Clipboard, computed, effect, platform, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import {
  FILE_DROP_SESSION_ID,
  FILEDROP_CATEGORIES,
  type Attachment,
  type FileDropCategory,
  type FileDropItem,
} from "@real-bot/protocol";
import { uploadedShare } from "../../m/chat/composer-attachments.svelte.ts";
import {
  formatShortTimestamp,
  galleryGridMetrics,
  type FileDropOriginTab,
} from "../../m/filedrop/archive-model.ts";
import { FileDropArchiveStore } from "../../m/filedrop/archive-store.svelte.ts";
import { showToast } from "../../m/toast.svelte";
import { copy, runtime } from "../../runtime";
import { BottomSheet, SheetItem } from "../BottomSheet";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Icon } from "../Icon";
import { pickAnyFilesFromDevice, pickImagesFromDevice, sayLeftOut } from "../chat/composer-drop";
import { filesFromUris } from "../chat/composer-state";
import { imageOrigin } from "../chat/image-origin";
import type { ImageOrigin } from "../chat/lightbox-fit";
import { trackReading } from "../chat/stage-reading";
import { copiedMark } from "../copied-mark";
import { blobDataUrl } from "../data-url";
import { SEAM_BORDER } from "../glass";
import {
  FileDropFileRow,
  FileDropImageGallery,
  FileDropLinkRow,
  FileDropTextCard,
  type RowCallbacks,
} from "./FileDropArchiveRows";
import { FileDropBotPicker } from "./FileDropBotPicker";
import { FileDropGalleryLightbox, type ImageItem } from "./FileDropGalleryLightbox";

const MAX_THUMB_CONCURRENCY = 4;

export function FileDropArchiveView(props: {
  onOpenArtifact: (relpath: string, att?: Attachment, messageId?: string, forceTree?: boolean) => void;
  onLocateMessage: (messageId: string) => void;
  /** Narrow/mobile layout hint. */
  narrow?: boolean;
}) {
  const t = () => copy();
  const snapshot = () => runtime.snapshot;
  const locale = () => (snapshot().settings.locale === "en" ? "en" : "zh");
  const serverFilter = () => snapshot().fileDropFilter;
  const session = () => snapshot().sessions.find((s) => s.id === FILE_DROP_SESSION_ID) ?? null;
  const view = () => runtime.sessionView(FILE_DROP_SESSION_ID);
  const connected = () => runtime.connection === "connected";
  const sending = () => Boolean(view()?.sending);
  const uploadShare = () => {
    const upload = view()?.upload;
    if (!upload || upload.files.length === 0) return null;
    const total = upload.files.reduce((sum, f) => sum + f.size, 0);
    return total > 0 ? Math.min(1, upload.loaded / total) : uploadedShare(upload, upload.files[0]!);
  };
  const hasWorkspace = () => Boolean(snapshot().settings.workspace_path);

  const store = new FileDropArchiveStore();
  cleanup(() => store.dispose());

  const category = signal<FileDropCategory>("all");
  const origin = signal<FileDropOriginTab>("all");
  const searchDraft = signal("");
  const searchApplied = signal("");
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(searchTimer));

  function updateSearch(next: string): void {
    searchDraft.set(next);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchApplied.set(next.trim());
    }, 200);
  }

  const paneWidth = signal(640);
  const galleryMetrics = () => galleryGridMetrics(paneWidth());

  // Load whenever connection, filters, or serverFilter capability change.
  effect(() => {
    const api = runtime.client;
    const cat = category();
    const orig = serverFilter() ? origin() : "all";
    const q = serverFilter() ? searchApplied() : "";
    const sf = serverFilter();
    untracked(() => {
      void store.load(api, { category: cat, q, origin: orig }, sf);
    });
  });

  // Refresh page 1 whenever filedrop receives a new message or is cleared.
  let lastSeenMarker: string | null = null;
  effect(() => {
    const s = session();
    const marker = s ? `${s.last_message?.id ?? ""}|${s.updated_at}` : null;
    if (lastSeenMarker !== null && marker !== lastSeenMarker) {
      const api = runtime.client;
      const sf = serverFilter();
      const q = store.query;
      untracked(() => {
        void store.load(api, q, sf, { force: true });
      });
    }
    lastSeenMarker = marker;
  });

  // Report read state while archive view is open so landing directly in Browse clears unread.
  const latestMessageId = () => session()?.last_message?.id ?? store.messages[0]?.id ?? null;
  trackReading({
    sessionId: () => FILE_DROP_SESSION_ID,
    lastMessageId: latestMessageId,
    atLatest: () => true,
  });

  // Bounded-concurrency thumbnail loader so mobile relay is not flooded by an image wall.
  const thumbs = signal<Record<string, string>>({});
  const thumbRequested = new Set<string>();
  const thumbQueue: Attachment[] = [];
  let thumbInFlight = 0;
  const thumbAbort = new AbortController();
  cleanup(() => thumbAbort.abort());

  function pumpThumbs(): void {
    const api = runtime.client;
    if (!api) return;
    while (thumbInFlight < MAX_THUMB_CONCURRENCY && thumbQueue.length > 0) {
      const att = thumbQueue.shift()!;
      thumbInFlight += 1;
      // On local desktop use `preview` (cached up to 1600px long edge) so tall phone screenshots stay sharp on Retina tiles;
      // over remote relay keep `thumb` (256px) to save mobile bandwidth.
      const size = runtime.remote ? ("thumb" as const) : ("preview" as const);
      void api
        .getAttachmentBlob(att.id, undefined, { background: true, signal: thumbAbort.signal, size })
        .then((blob) => blobDataUrl(blob))
        .then((url) => {
          if (!thumbAbort.signal.aborted) thumbs.set({ ...thumbs(), [att.id]: url });
        })
        .catch(() => {})
        .finally(() => {
          thumbInFlight -= 1;
          if (!thumbAbort.signal.aborted) pumpThumbs();
        });
    }
  }

  function requestThumb(att: Attachment): void {
    if (thumbRequested.has(att.id) || att.exists === false) return;
    thumbRequested.add(att.id);
    thumbQueue.push(att);
    pumpThumbs();
  }

  // Copy feedback, selection, lightbox, Bot picker, quick-drop sheet.
  const copied = copiedMark<string>();
  const selecting = signal(false);
  const selectedKeys = signal<Set<string>>(new Set());
  const imageRefs = new Map<string, ViewRef>();
  const lightbox = signal<{ index: number; origin: ImageOrigin | null } | null>(null);
  let lightboxSeq = 0;
  const botPickerPaths = signal<string[] | null>(null);
  const quickSheetOpen = signal(false);
  const fileOver = signal(false);

  const items = computed(() => store.items);
  const imageItems = computed(() => items().filter((item): item is ImageItem => item.kind === "image"));

  function registerImageRef(key: string, node: ViewRef | null): void {
    if (node) imageRefs.set(key, node);
    else imageRefs.delete(key);
  }

  async function openLightboxAt(item: ImageItem, from?: ViewRef | null): Promise<void> {
    const idx = imageItems().findIndex((candidate) => candidate.key === item.key);
    if (idx < 0) return;
    const seq = ++lightboxSeq;
    const origin = await imageOrigin(from ?? imageRefs.get(item.key));
    if (seq !== lightboxSeq) return;
    lightbox.set({ index: idx, origin });
  }

  async function moveLightboxTo(nextIndex: number): Promise<void> {
    const target = imageItems()[nextIndex];
    if (!target) return;
    const seq = ++lightboxSeq;
    const current = lightbox();
    lightbox.set({ index: nextIndex, origin: current?.origin ?? null });
    const nextOrigin = await imageOrigin(imageRefs.get(target.key));
    if (seq !== lightboxSeq || !lightbox()) return;
    lightbox.set({ index: nextIndex, origin: nextOrigin });
  }

  function toggleSelect(key: string): void {
    const next = new Set(selectedKeys());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selectedKeys.set(next);
  }

  function exitSelect(): void {
    selecting.set(false);
    selectedKeys.set(new Set());
  }

  const selectedItems = computed(() => {
    const keys = selectedKeys();
    return items().filter((item) => keys.has(item.key));
  });

  function batchCopy(): void {
    const texts: string[] = [];
    for (const item of selectedItems()) {
      if (item.kind === "link") texts.push(item.url);
      else if (item.kind === "text") texts.push(item.text);
      else texts.push(item.attachment.workspace_relpath);
    }
    if (texts.length === 0) return;
    void Clipboard.writeText(texts.join("\n")).catch(() => {});
    showToast(t().filedrop.copied);
    exitSelect();
  }

  function batchHandToBot(): void {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const item of selectedItems()) {
      if ((item.kind === "file" || item.kind === "image") && item.attachment.exists !== false) {
        if (!seen.has(item.attachment.workspace_relpath)) {
          seen.add(item.attachment.workspace_relpath);
          paths.push(item.attachment.workspace_relpath);
        }
      }
    }
    if (paths.length === 0) return;
    exitSelect();
    botPickerPaths.set(paths);
  }

  async function sendDroppedFiles(files: File[]): Promise<void> {
    if (files.length === 0 || !connected() || sending()) return;
    const ok = await runtime.send({
      sessionId: FILE_DROP_SESSION_ID,
      attachments: files,
      standalone: true,
    });
    if (ok) {
      void store.load(runtime.client, store.query, serverFilter(), { force: true });
    }
  }

  async function handleDropUris(uris: string[], mimeTypes?: string[]): Promise<void> {
    fileOver.set(false);
    if (!connected() || sending() || uris.length === 0) return;
    const got = await filesFromUris(uris, mimeTypes);
    sayLeftOut(got);
    if (got.files.length > 0) await sendDroppedFiles(got.files);
  }

  async function quickPickPhotos(): Promise<void> {
    quickSheetOpen.set(false);
    const picked = await pickImagesFromDevice(0);
    await sendDroppedFiles(picked);
  }

  async function quickPickFiles(): Promise<void> {
    quickSheetOpen.set(false);
    const picked = await pickAnyFilesFromDevice(0);
    await sendDroppedFiles(picked);
  }

  const rowCallbacks: RowCallbacks = {
    api: () => runtime.client,
    locale,
    receiverId: () => runtime.receiverId,
    isRemote: () => runtime.remote,
    hasWorkspace,
    selecting: () => selecting(),
    selectedKeys: () => selectedKeys(),
    copiedKey: () => copied.shown(),
    thumbs: () => thumbs(),
    onToggleSelect: toggleSelect,
    onCopy: (key, text) => {
      void Clipboard.writeText(text).catch(() => {});
      copied.mark(key);
    },
    onOpenImage: (item, from) => {
      void openLightboxAt(item, from);
    },
    onRegisterImageRef: registerImageRef,
    onOpenFile: (att, messageId) => props.onOpenArtifact(att.workspace_relpath, att, messageId, false),
    onShowInWorkspace: (relpath) => runtime.openWorkspace(relpath),
    onHandToBot: (paths) => botPickerPaths.set(paths),
    onLocate: (messageId) => props.onLocateMessage(messageId),
    onNeedThumb: requestThumb,
  };

  const hasBatchFiles = computed(() =>
    selectedItems().some((item) => (item.kind === "file" || item.kind === "image") && item.attachment.exists !== false),
  );

  return (
    <View
      testID="filedrop-archive"
      class="flex-1 min-h-0 min-w-0 bg-pane relative"
      onLayout={(e) => paneWidth.set(e.bounds.size.width)}
      onFileDrop={platform.desktop ? (e) => void handleDropUris(e.uris, e.mimeTypes) : undefined}
      onFileDragEnter={platform.desktop ? () => { if (connected() && !sending()) fileOver.set(true); } : undefined}
      onFileDragLeave={platform.desktop ? () => fileOver.set(false) : undefined}
    >
      {/* Filter & toolbar */}
      <View class={`shrink-0 px-3 py-2 gap-2 border-b ${SEAM_BORDER} bg-pane`}>
        <View class="flex-row items-center justify-between gap-2">
          <Scroll horizontal class="flex-1 min-w-0" contentClass="flex-row items-center gap-1">
            <Each of={FILEDROP_CATEGORIES} key={(cat) => cat}>
              {(cat) => {
                const active = () => category() === cat();
                return (
                  <View
                    role="tab"
                    testID={`filedrop-cat-${cat()}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => {
                      category.set(cat());
                      exitSelect();
                    }}
                    class={`cursor-pointer select-none px-[10px] h-[28px] rounded-full items-center justify-center border ${
                      active()
                        ? "bg-accent-tint border-accent-border"
                        : "bg-transparent border-transparent hover:bg-row-hover"
                    }`}
                  >
                    <Text class={`text-[12px] font-medium ${active() ? "text-brand" : "text-ink-secondary"}`}>
                      {t().filedrop.categories[cat()]}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </Scroll>
          <View class="flex-row items-center gap-1 shrink-0">
            <View
              role="button"
              testID="filedrop-quick-drop"
              accessibilityLabel={t().filedrop.quickSend}
              disabled={!connected() || sending()}
              onPress={() => {
                if (platform.desktop) void quickPickFiles();
                else quickSheetOpen.set(true);
              }}
              class="cursor-pointer select-none disabled:cursor-default flex-row items-center gap-1 px-[8px] h-[28px] rounded-(--radius-control-sm) border border-line bg-pane hover:bg-row-hover disabled:opacity-[0.4]"
            >
              <Icon name="plus" size={16} class="tint-brand" />
              <If when={!props.narrow}>
                <Text class="text-[12px] font-medium text-brand">{t().filedrop.quickSend}</Text>
              </If>
            </View>
            <View
              role="button"
              testID="filedrop-select-toggle"
              onPress={() => (selecting() ? exitSelect() : selecting.set(true))}
              class={`cursor-pointer select-none px-[8px] h-[28px] rounded-(--radius-control-sm) items-center justify-center border ${
                selecting()
                  ? "bg-accent-tint border-accent-border"
                  : "bg-pane border-line hover:bg-row-hover"
              }`}
            >
              <Text class={`text-[12px] font-medium ${selecting() ? "text-brand" : "text-ink-secondary"}`}>
                {selecting() ? t().filedrop.cancelSelect : t().filedrop.select}
              </Text>
            </View>
          </View>
        </View>

        <If when={serverFilter()}>
          <View class="flex-row flex-wrap items-center gap-2">
            <View class="flex-1 min-w-[160px] flex-row items-center gap-[6px] px-[8px] h-[30px] rounded-(--radius-control-sm) border border-line bg-input-bg">
              <Icon name="search" size={12} class="tint-ink-muted shrink-0" />
              <Input
                testID="filedrop-search-input"
                accessibilityLabel={t().filedrop.searchPlaceholder}
                placeholder={t().filedrop.searchPlaceholder}
                value={searchDraft()}
                autoCapitalize="none"
                autoCorrect={false}
                onChange={(e) => updateSearch(e.value)}
                class="flex-1 min-w-0 text-[12px] text-ink bg-transparent"
              />
              <If when={searchDraft().length > 0}>
                <View
                  role="button"
                  testID="filedrop-search-clear"
                  accessibilityLabel={t().filedrop.searchClear}
                  onPress={() => {
                    clearTimeout(searchTimer);
                    searchDraft.set("");
                    searchApplied.set("");
                  }}
                  class="cursor-pointer select-none w-[20px] h-[20px] items-center justify-center rounded-full hover:bg-row-hover"
                >
                  <Icon name="x" size={12} class="tint-ink-muted" />
                </View>
              </If>
            </View>
            <View class="flex-row items-center gap-1 shrink-0">
              <Each of={["all", "desktop", "remote"] as const} key={(orig) => orig}>
                {(orig) => {
                  const active = () => origin() === orig();
                  const label = () =>
                    orig() === "all"
                      ? t().filedrop.originAll
                      : orig() === "desktop"
                        ? t().filedrop.originDesktop
                        : t().filedrop.originRemote;
                  return (
                    <View
                      role="button"
                      testID={`filedrop-origin-${orig()}`}
                      accessibilityState={{ selected: active() }}
                      onPress={() => origin.set(orig())}
                      class={`cursor-pointer select-none px-[8px] h-[26px] rounded-full items-center justify-center border ${
                        active()
                          ? "bg-chip border-brand/40"
                          : "bg-transparent border-line hover:bg-row-hover"
                      }`}
                    >
                      <Text class={`text-[11px] font-medium ${active() ? "text-ink" : "text-ink-muted"}`}>
                        {label()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        <If when={sending() || view()?.sendRefused}>
          <View testID="filedrop-upload-status" class="flex-row items-center gap-2 px-2 py-1 rounded-(--radius-sm) bg-chip border border-line">
            <If when={sending()}>
              <Text class="text-[12px] text-brand font-medium">
                {t().filedrop.uploading(Math.round((uploadShare() ?? 0) * 100))}
              </Text>
            </If>
            <If when={!sending() && view()?.sendRefused}>
              <Text class="text-[12px] text-danger">
                {view()?.sendRefused === "too_many_files" ? t().composer.tooManyFiles : t().composer.sendRefused}
              </Text>
            </If>
          </View>
        </If>
      </View>

      {/* Content */}
      <Scroll testID="filedrop-archive-scroll" class="flex-1 min-h-0" contentClass="pt-3 pb-8">
        <If
          when={!store.loading || items().length > 0}
          else={
            <View class="py-12 items-center">
              <Text class="text-[13px] text-ink-muted">{t().filedrop.loading}</Text>
            </View>
          }
        >
          <If
            when={items().length > 0}
            else={
              <EmptyState
                title={category() === "all" && !searchApplied() && origin() === "all" ? t().filedrop.title : t().filedrop.categories[category()]}
                hint={category() === "all" && !searchApplied() && origin() === "all" ? t().filedrop.emptyAll : t().filedrop.emptyFiltered}
              />
            }
          >
            <If
              when={category() === "image"}
              else={
                <View testID="filedrop-archive-list" class="gap-2 px-3">
                  <Each of={items()} key={(item) => item.key}>
                    {(item) => (
                      <>
                        <If when={item().kind === "file" || item().kind === "image"}>
                          <FileDropFileRow
                            item={item() as Extract<FileDropItem, { kind: "file" | "image" }>}
                            cb={rowCallbacks}
                          />
                        </If>
                        <If when={item().kind === "link"}>
                          <FileDropLinkRow
                            item={item() as Extract<FileDropItem, { kind: "link" }>}
                            cb={rowCallbacks}
                          />
                        </If>
                        <If when={item().kind === "text"}>
                          <FileDropTextCard
                            item={item() as Extract<FileDropItem, { kind: "text" }>}
                            cb={rowCallbacks}
                          />
                        </If>
                      </>
                    )}
                  </Each>
                </View>
              }
            >
              <FileDropImageGallery
                items={imageItems()}
                columns={galleryMetrics().columns}
                tileSize={galleryMetrics().tileSize}
                cb={rowCallbacks}
              />
            </If>
          </If>

          <If when={store.hasMore || (!serverFilter() && store.oldestScannedAt)}>
            <View class="items-center gap-2 pt-4 px-3">
              <If when={!serverFilter() ? store.oldestScannedAt : null}>
                {(ts) => (
                  <Text class="text-[11px] text-ink-muted">
                    {t().filedrop.loadedThrough(formatShortTimestamp(ts(), locale()))}
                  </Text>
                )}
              </If>
              <If when={store.hasMore}>
                <Button
                  testID="filedrop-load-more"
                  variant="ghost"
                  disabled={store.loadingMore}
                  onPress={() => void store.loadMore(runtime.client, serverFilter())}
                >
                  {store.loadingMore ? t().filedrop.loading : t().filedrop.loadMore}
                </Button>
              </If>
            </View>
          </If>
        </If>
      </Scroll>

      {/* Multi-select batch action bar */}
      <If when={selecting()}>
        <View
          testID="filedrop-batch-bar"
          class={`shrink-0 flex-row items-center justify-between gap-2 px-3 py-2 border-t ${SEAM_BORDER} bg-pane`}
        >
          <Text class="text-[12px] font-medium text-ink">{t().filedrop.selectedCount(selectedKeys().size)}</Text>
          <View class="flex-row items-center gap-2">
            <Button
              testID="filedrop-batch-copy"
              variant="ghost"
              size="sm"
              disabled={selectedKeys().size === 0}
              onPress={batchCopy}
            >
              {t().filedrop.batchCopy}
            </Button>
            <If when={hasWorkspace()}>
              <Button
                testID="filedrop-batch-bot"
                variant="primary"
                size="sm"
                disabled={!hasBatchFiles()}
                onPress={batchHandToBot}
              >
                {t().filedrop.batchHandToBot}
              </Button>
            </If>
          </View>
        </View>
      </If>

      {/* Finder drop overlay */}
      <If when={fileOver()}>
        <View
          testID="filedrop-archive-drop-veil"
          accessible={false}
          class="absolute inset-3 items-center justify-center rounded-(--radius-lg) border-2 border-dashed border-brand bg-pane/90"
          style={{ pointerEvents: "none", zIndex: 25 }}
        >
          <Text class="text-[14px] font-semibold text-brand">{t().filedrop.dropHere}</Text>
        </View>
      </If>

      {/* Mobile quick-drop sheet */}
      <If when={quickSheetOpen()}>
        <BottomSheet
          title={t().filedrop.quickSend}
          closeLabel={t().common.close}
          onClose={() => quickSheetOpen.set(false)}
          testID="filedrop-quick-sheet"
        >
          <View>
            <SheetItem role="menuitem" testID="filedrop-quick-photos" icon="image" label={t().filedrop.quickPhotos} onPress={() => void quickPickPhotos()} />
            <SheetItem role="menuitem" testID="filedrop-quick-files" icon="file" label={t().filedrop.quickFiles} onPress={() => void quickPickFiles()} />
          </View>
        </BottomSheet>
      </If>

      {/* Gallery lightbox with prev/next and origin-based zoom transition */}
      <If when={lightbox()}>
        {(open) => (
          <FileDropGalleryLightbox
            items={imageItems()}
            index={open().index}
            origin={open().origin}
            api={runtime.client}
            thumbs={thumbs()}
            onIndexChange={(next) => void moveLightboxTo(next)}
            onClose={() => {
              lightboxSeq += 1;
              lightbox.set(null);
            }}
            onOpenPreview={(att, messageId) => {
              lightboxSeq += 1;
              lightbox.set(null);
              props.onOpenArtifact(att.workspace_relpath, att, messageId, false);
            }}
          />
        )}
      </If>

      {/* Target Bot conversation picker */}
      <If when={botPickerPaths()}>
        {(paths) => <FileDropBotPicker paths={paths()} onClose={() => botPickerPaths.set(null)} />}
      </If>
    </View>
  );
}
