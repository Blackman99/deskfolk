/**
 * Item rows and gallery tiles for `FileDropArchiveView`:
 * - Image tiles grouped by month (3-4 columns, thumbnail + selection checkmark)
 * - File rows (desktop drag-to-Bot via `pressWorkspacePaths`, preview/workspace/Bot actions; remote `FileDownload`)
 * - Link cards (host + URL + note context, 1-click open & copy)
 * - Text cards (collapsible snippet, 1-click copy)
 */
import { Image, platform, signal, Text, View, type ViewRef } from "nsh";
import type { Attachment, FileDropItem } from "@real-bot/protocol";
import { formatFileSize } from "../../m/chat/attachments.ts";
import {
  formatMonthHeading,
  formatShortTimestamp,
  groupItemsByMonth,
  originDisplayLabel,
} from "../../m/filedrop/archive-model.ts";
import type { MessengerApi } from "../../m/messenger-api.ts";
import { fileIconFor } from "../../m/overlays/file-icon.ts";
import { openExternalLink } from "../../m/open-link.ts";
import { copy, runtime } from "../../runtime";
import { Checkbox } from "../Checkbox";
import { Icon } from "../Icon";
import { FileDownload } from "../overlays/FileDownload";
import { FileIcon } from "../overlays/FileIcon";
import { tip } from "../tip";
import { pressWorkspacePaths } from "../workspace-drag";
import type { ImageItem } from "./FileDropGalleryLightbox";

export type RowCallbacks = {
  api: () => MessengerApi | null;
  locale: () => "zh" | "en";
  receiverId: () => string;
  isRemote: () => boolean;
  hasWorkspace: () => boolean;
  selecting: () => boolean;
  selectedKeys: () => ReadonlySet<string>;
  copiedKey: () => string | null;
  thumbs: () => Readonly<Record<string, string>>;
  onToggleSelect: (key: string) => void;
  onCopy: (key: string, text: string) => void;
  onOpenImage: (item: ImageItem, from?: ViewRef | null) => void;
  onRegisterImageRef: (key: string, node: ViewRef | null) => void;
  onOpenFile: (att: Attachment, messageId: string) => void;
  onShowInWorkspace: (relpath: string) => void;
  onHandToBot: (relpaths: string[]) => void;
  onLocate: (messageId: string) => void;
  onNeedThumb: (att: Attachment) => void;
};

function MetaLine(props: { item: FileDropItem; cb: RowCallbacks; extra?: string | null }) {
  const t = () => copy();
  const origin = () => originDisplayLabel(props.item.message, props.cb.receiverId(), t().filedrop);
  const time = () => formatShortTimestamp(props.item.message.created_at, props.cb.locale());
  return (
    <View class="flex-row flex-wrap items-center gap-[6px]">
      <If when={props.extra}>
        {(extra) => <Text class="text-[11px] text-ink-muted">{extra()}</Text>}
      </If>
      <If when={time()}>
        <Text class="text-[11px] text-ink-muted">{time()}</Text>
      </If>
      <If when={origin()}>
        {(label) => (
          <View class="px-[5px] py-[1px] rounded-full bg-chip border border-line">
            <Text class="text-[10px] text-ink-secondary">{label()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

function ActionButton(props: {
  testID?: string;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      testID={props.testID}
      disabled={props.disabled}
      onPress={props.onPress}
      class={`cursor-pointer select-none disabled:cursor-default px-[8px] h-[26px] rounded-(--radius-control-sm) items-center justify-center border active:scale-[0.97] disabled:opacity-[0.4] ${
        props.primary
          ? "bg-accent-tint border-accent-border hover:bg-brand/15"
          : "bg-pane border-line hover:bg-row-hover"
      }`}
    >
      <Text class={`text-[12px] font-medium ${props.primary ? "text-brand" : "text-ink-secondary"}`}>
        {props.label}
      </Text>
    </View>
  );
}

function IconMiniAction(props: {
  testID?: string;
  icon: "folder" | "message" | "send" | "link" | "copy" | "check";
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      testID={props.testID}
      tooltip={tip(props.label)}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      class="cursor-pointer select-none disabled:cursor-default w-[26px] h-[26px] rounded-(--radius-control-sm) items-center justify-center hover:bg-row-hover active:bg-line-subtle disabled:opacity-[0.35]"
    >
      <Icon name={props.icon} size={16} class="tint-ink-secondary" />
    </View>
  );
}

export function FileDropImageGallery(props: {
  items: readonly ImageItem[];
  columns: number;
  tileSize: number;
  cb: RowCallbacks;
}) {
  const groups = () => groupItemsByMonth(props.items);
  const rowsOf = (items: readonly ImageItem[]) => {
    const cols = Math.max(2, props.columns);
    const out: ImageItem[][] = [];
    for (let i = 0; i < items.length; i += cols) out.push(items.slice(i, i + cols));
    return out;
  };

  return (
    <View testID="filedrop-image-gallery" class="gap-4 px-3 pb-6">
      <Each of={groups()} key={(g) => g.monthKey}>
        {(group) => (
          <View class="gap-2">
            <Text class="text-[12px] font-semibold text-ink-muted px-1">
              {formatMonthHeading(group().monthKey, props.cb.locale())}
            </Text>
            <View class="gap-2">
              <Each of={rowsOf(group().items)} key={(r) => r.map((x) => x.key).join(",")}>
                {(row) => (
                  <View class="flex-row gap-2">
                    <Each of={row()} key={(x) => x.key}>
                      {(item) => {
                        const att = () => item().attachment;
                        const missing = () => att().exists === false;
                        const src = () => {
                          if (!missing()) props.cb.onNeedThumb(att());
                          return props.cb.thumbs()[att().id] ?? null;
                        };
                        const checked = () => props.cb.selectedKeys().has(item().key);
                        const box = () => ({ width: props.tileSize, height: props.tileSize });
                        let tileNode: ViewRef | null = null;
                        return (
                          <View
                            role="button"
                            ref={(node: ViewRef | null) => {
                              tileNode = node;
                              props.cb.onRegisterImageRef(item().key, node);
                            }}
                            testID={`filedrop-image-tile-${att().id}`}
                            tooltip={tip(att().original_filename)}
                            accessibilityLabel={att().original_filename}
                            onPress={() => {
                              if (props.cb.selecting()) props.cb.onToggleSelect(item().key);
                              else if (!missing()) props.cb.onOpenImage(item(), tileNode);
                            }}
                            style={box()}
                            class={`cursor-pointer select-none shrink-0 rounded-(--radius-md) overflow-hidden border bg-chip items-center justify-center relative ${
                              checked() ? "border-brand border-2" : "border-line hover:border-brand/60"
                            } ${missing() ? "opacity-[0.5]" : ""}`}
                          >
                            <If
                              when={src()}
                              else={
                                <View class="items-center justify-center gap-1 px-2">
                                  <Icon name="image" size={20} class="tint-ink-muted" />
                                  <Text class="text-[10px] text-ink-muted text-center line-clamp-1">
                                    {att().original_filename}
                                  </Text>
                                </View>
                              }
                            >
                              {(uri) => (
                                <Image
                                  src={uri()}
                                  style={{ width: props.tileSize, height: props.tileSize, objectFit: "cover" }}
                                />
                              )}
                            </If>
                            <If when={props.cb.selecting()}>
                              <View class="absolute top-[6px] left-[6px] rounded-full bg-pane/90 p-[2px]">
                                <Checkbox checked={checked()} onChange={() => props.cb.onToggleSelect(item().key)} />
                              </View>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

export function FileDropFileRow(props: {
  item: Extract<FileDropItem, { kind: "file" | "image" }>;
  cb: RowCallbacks;
}) {
  const t = () => copy();
  const att = () => props.item.attachment;
  const missing = () => att().exists === false;
  const isImage = () => props.item.kind === "image";
  const thumb = () => {
    if (isImage() && !missing()) props.cb.onNeedThumb(att());
    return isImage() ? (props.cb.thumbs()[att().id] ?? null) : null;
  };
  const checked = () => props.cb.selectedKeys().has(props.item.key);
  const canDrag = () => platform.desktop && !props.cb.isRemote() && !missing() && props.cb.hasWorkspace();
  const drag = pressWorkspacePaths({
    items: () =>
      canDrag()
        ? [{ path: att().workspace_relpath, isDir: false }]
        : [],
    label: (items) => items[0]?.path.split("/").pop() ?? "",
  });
  let thumbNode: ViewRef | null = null;

  return (
    <View
      testID={`filedrop-row-${props.item.key}`}
      {...(canDrag() ? drag.panHandlers : {})}
      class={`flex-row items-center gap-[10px] px-3 py-[9px] rounded-(--radius-md) border bg-pane ${
        checked() ? "border-brand bg-accent-tint/40" : "border-line hover:bg-row-hover"
      } ${missing() ? "opacity-[0.55]" : ""}`}
    >
      <If when={props.cb.selecting()}>
        <Checkbox checked={checked()} onChange={() => props.cb.onToggleSelect(props.item.key)} />
      </If>
      <View
        role="button"
        onPress={() => {
          if (props.cb.selecting()) props.cb.onToggleSelect(props.item.key);
          else if (!missing()) {
            if (isImage()) props.cb.onOpenImage(props.item as ImageItem, thumbNode);
            else props.cb.onOpenFile(att(), props.item.message.id);
          }
        }}
        class="cursor-pointer select-none flex-1 min-w-0 flex-row items-center gap-[10px]"
      >
        <If
          when={thumb()}
          else={
            <View
              ref={(node: ViewRef | null) => {
                thumbNode = node;
                if (isImage()) props.cb.onRegisterImageRef(props.item.key, node);
              }}
              class="w-[34px] h-[34px] shrink-0 rounded-(--radius-sm) bg-chip border border-line items-center justify-center"
            >
              <FileIcon icon={fileIconFor(att().original_filename, { isDir: false })} size={16} />
            </View>
          }
        >
          {(uri) => (
            <Image
              ref={(node: ViewRef | null) => {
                thumbNode = node;
                if (isImage()) props.cb.onRegisterImageRef(props.item.key, node);
              }}
              src={uri()}
              style={{ objectFit: "cover" }}
              class="w-[34px] h-[34px] shrink-0 rounded-(--radius-sm) border border-line"
            />
          )}
        </If>
        <View class="flex-1 min-w-0 gap-[2px]">
          <Text class="text-[13px] font-medium text-ink line-clamp-1">{att().original_filename}</Text>
          <MetaLine
            item={props.item}
            cb={props.cb}
            extra={
              missing()
                ? t().filedrop.missingFile
                : [
                    typeof att().size === "number" ? formatFileSize(att().size!) : null,
                    att().workspace_relpath,
                  ]
                    .filter(Boolean)
                    .join(" · ")
            }
          />
        </View>
      </View>
      <View class="flex-row items-center gap-1 shrink-0">
        <If when={!missing()}>
          <If
            when={props.cb.isRemote()}
            else={
              <ActionButton
                testID={`filedrop-open-${att().id}`}
                label={t().filedrop.open}
                primary
                onPress={() => {
                  if (isImage()) props.cb.onOpenImage(props.item as ImageItem, thumbNode);
                  else props.cb.onOpenFile(att(), props.item.message.id);
                }}
              />
            }
          >
            <FileDownload
              api={props.cb.api()}
              path={att().workspace_relpath}
              attachmentId={att().id}
              name={att().original_filename}
              variant="compact"
              testID={`filedrop-save-${att().id}`}
            />
          </If>
        </If>
        <If when={!props.cb.isRemote() && !missing() && props.cb.hasWorkspace()}>
          <IconMiniAction
            testID={`filedrop-workspace-${att().id}`}
            icon="folder"
            label={t().filedrop.showInWorkspace}
            onPress={() => props.cb.onShowInWorkspace(att().workspace_relpath)}
          />
        </If>
        <If when={!missing() && props.cb.hasWorkspace()}>
          <IconMiniAction
            testID={`filedrop-bot-${att().id}`}
            icon="send"
            label={t().filedrop.handToBot}
            onPress={() => props.cb.onHandToBot([att().workspace_relpath])}
          />
        </If>
        <IconMiniAction
          testID={`filedrop-locate-${props.item.key}`}
          icon="message"
          label={t().filedrop.locateInChat}
          onPress={() => props.cb.onLocate(props.item.message.id)}
        />
      </View>
    </View>
  );
}

export function FileDropLinkRow(props: {
  item: Extract<FileDropItem, { kind: "link" }>;
  cb: RowCallbacks;
}) {
  const t = () => copy();
  const checked = () => props.cb.selectedKeys().has(props.item.key);
  const copied = () => props.cb.copiedKey() === props.item.key;
  return (
    <View
      testID={`filedrop-row-${props.item.key}`}
      class={`flex-row items-center gap-[10px] px-3 py-[9px] rounded-(--radius-md) border bg-pane ${
        checked() ? "border-brand bg-accent-tint/40" : "border-line hover:bg-row-hover"
      }`}
    >
      <If when={props.cb.selecting()}>
        <Checkbox checked={checked()} onChange={() => props.cb.onToggleSelect(props.item.key)} />
      </If>
      <View
        role="button"
        onPress={() => {
          if (props.cb.selecting()) props.cb.onToggleSelect(props.item.key);
          else void openExternalLink(props.item.url);
        }}
        class="cursor-pointer select-none flex-1 min-w-0 gap-[3px]"
      >
        <View class="flex-row items-center gap-[6px]">
          <Icon name="link" size={12} class="tint-brand shrink-0" />
          <Text class="text-[13px] font-medium text-brand line-clamp-1">{props.item.url}</Text>
        </View>
        <If when={props.item.note}>
          <Text class="text-[12px] text-ink-secondary line-clamp-2">{props.item.note}</Text>
        </If>
        <MetaLine item={props.item} cb={props.cb} extra={props.item.host} />
      </View>
      <View class="flex-row items-center gap-1 shrink-0">
        <ActionButton
          testID={`filedrop-copy-${props.item.key}`}
          label={copied() ? t().filedrop.copied : t().filedrop.copy}
          primary
          onPress={() => props.cb.onCopy(props.item.key, props.item.url)}
        />
        <IconMiniAction
          icon="message"
          label={t().filedrop.locateInChat}
          onPress={() => props.cb.onLocate(props.item.message.id)}
        />
      </View>
    </View>
  );
}

export function FileDropTextCard(props: {
  item: Extract<FileDropItem, { kind: "text" }>;
  cb: RowCallbacks;
}) {
  const t = () => copy();
  const expanded = signal(false);
  const checked = () => props.cb.selectedKeys().has(props.item.key);
  const copied = () => props.cb.copiedKey() === props.item.key;
  const isLong = () => props.item.text.length > 160 || props.item.text.includes("\n");
  return (
    <View
      testID={`filedrop-row-${props.item.key}`}
      class={`px-3 py-[10px] rounded-(--radius-md) border bg-pane gap-[6px] ${
        checked() ? "border-brand bg-accent-tint/40" : "border-line hover:bg-row-hover"
      }`}
    >
      <View class="flex-row items-start gap-[10px]">
        <If when={props.cb.selecting()}>
          <View class="pt-[2px]">
            <Checkbox checked={checked()} onChange={() => props.cb.onToggleSelect(props.item.key)} />
          </View>
        </If>
        <View
          role="button"
          onPress={() => {
            if (props.cb.selecting()) props.cb.onToggleSelect(props.item.key);
            else if (isLong()) expanded.set(!expanded());
          }}
          class="cursor-pointer select-none flex-1 min-w-0 gap-[4px]"
        >
          <Text class={`text-[13px] text-ink ${expanded() ? "" : "line-clamp-3"}`}>
            {props.item.text}
          </Text>
          <If when={isLong()}>
            <Text class="text-[11px] text-brand">
              {expanded() ? t().filedrop.collapseText : t().filedrop.expandText}
            </Text>
          </If>
        </View>
        <View class="flex-row items-center gap-1 shrink-0">
          <ActionButton
            testID={`filedrop-copy-${props.item.key}`}
            label={copied() ? t().filedrop.copied : t().filedrop.copy}
            primary
            onPress={() => props.cb.onCopy(props.item.key, props.item.text)}
          />
          <IconMiniAction
            icon="message"
            label={t().filedrop.locateInChat}
            onPress={() => props.cb.onLocate(props.item.message.id)}
          />
        </View>
      </View>
      <MetaLine item={props.item} cb={props.cb} />
    </View>
  );
}
