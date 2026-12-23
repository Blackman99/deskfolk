/**
 * A message's text, Markdown drawn natively (`MarkdownBody.svelte`): `TextView` reads it, with the
 * messenger's look (`.md-body`: 14px at 1.55, code on its wash, tables with lines, quotes with a
 * bar). A file the text names is a chip — its kind's icon and its name on a wash of the accent, a
 * picture a card with its thumbnail once it is fetched — and a Bot it names is a chip with its
 * letter; pressing one opens the file, the picture or the profile. Other links open outside. A
 * picture's chip has the magnifier and hands its thumbnail to the enlargement, which grows out of it.
 * Where the text says where its files are on this computer (`files`), a right click on a file's chip
 * opens its menu (`FileChipMenu`: open it, show it in Finder, copy its path) instead of the line's.
 *
 * `inverted` is your own bubble: light text on the accent.
 *
 * Code blocks take the messenger's Shiki colours (`code-colors.tsx`): a `CodeColors` around the
 * view colours them natively, in GitHub's light and dark or the code theme your interface chose,
 * which also brings its surface. On the web they are plain until the colours are read, and in NSH's
 * own colours if they never are. Your own bubble draws code in `you-text` over a `you-text` wash.
 */
import { cleanup, computed, effect, Image, openUrl, signal, Text, View, type Bounds, type JSX, type Point, type ViewRef } from "nsh";
import { TextView } from "nsh/base";
import { CodeColors, WebLinks } from "deskfolk/native";
import { artifactKind, parseFileHref, svgDisplayBlob } from "../m/overlays/artifacts.ts";
import { baseName } from "../m/paths.ts";
import { fileIconFor } from "../m/overlays/file-icon.ts";
import { botAvatarColor } from "../m/avatar.ts";
import { rosterLetter } from "../m/sidebar/roster-letter.ts";
import { codeColorsAvailable, codeColorsComing, codeSurface, codeThemes, wantCodeColors } from "./code-colors";
import { blobDataUrl } from "./data-url";
import { ExternalLinkMenu } from "./ExternalLinkMenu";
import { FileChipMenu } from "./FileChipMenu";
import type { FileOnDisk } from "./file-on-disk";
import type { PressedPicture } from "./chat/image-origin";
import { Icon } from "./Icon";
import { linkTarget, prepareMarkdown, unresolvedToken, type RenderMarkdownOptions } from "./markdown";
import { openWebLink, preconnectWebUrl } from "./open-web-link";
import { FileIcon } from "./overlays/FileIcon";
import { cssColor } from "./styles";
import { tip } from "./tip";
import { WebImage, type WebImages } from "./WebImage";

export type { RenderMarkdownOptions, WebImages };

const EXTENSIONS = [
  { name: "artifact", tag: "artifact" },
  { name: "mention", tag: "mention" },
  { name: "extlink", tag: "extlink" },
];

/** A fenced code block's opening line (CommonMark: up to three spaces, then three backticks or tildes). */
const FENCE = /(^|\n) {0,3}(```|~~~)/;

const isPicture = (path: string) => ["image", "svg"].includes(artifactKind(path));

export function MarkdownBody(props: {
  source: string;
  options?: RenderMarkdownOptions;
  /** The code blocks' copy button. */
  copyLabel: string;
  /** Kept for parity: NSH's copy button shows its own check once copied. */
  copiedLabel?: string;
  /** Your own bubble: light text on the accent fill. */
  inverted?: boolean;
  class?: string;
  onOpenArtifact?: (relpath: string) => void;
  /** A picture stays in the app. `from` is its chip's thumbnail, when it was pressed on one. */
  onOpenImage?: (relpath: string, from?: PressedPicture) => void;
  /** Bytes for a picture's chip. `signal` aborts once this text is gone. */
  loadArtifactImage?: (relpath: string, signal: AbortSignal) => Promise<Blob>;
  /** Files shown elsewhere (the message's cards): a line that is only one of them is left out. */
  hideStandaloneArtifactLinks?: string[];
  onOpenProfile?: (botId: string) => void;
  /**
   * Where the files the text names are on this computer (`file-on-disk.ts`): a right click on a
   * file's chip opens its menu. None where the files are on another machine (the phone's page, a
   * remote window): the right click is then the line's.
   */
  files?: FileOnDisk;
  /**
   * Text can be selected and copied (default true): the text is a selection area of its own. False
   * inside an outer `<View selectable>` still selects, as part of that area, and leaves a right click
   * to the area's `onContextMenu` rather than NSH's Copy menu (`workbench/pane-menu.ts`).
   */
  selectable?: boolean;
  /**
   * Pictures from the web the text shows (`<img>`, `![]()`), read by the runtime (`WebImage`): the
   * GitHub view's issues and PRs. Without it `TextView` loads them itself, which the app's network
   * grant refuses for every host but this Mac's runtime. A press on one opens it in the browser.
   */
  webImages?: WebImages;
  testID?: string;
  children?: JSX.Element;
}) {
  const markdown = computed(() => prepareMarkdown(props.source, props.options ?? {}, props.hideStandaloneArtifactLinks ?? []));
  const loads = new AbortController();
  cleanup(() => loads.abort());
  /** The file whose menu is open, and where (window coordinates). Here, not on the chip: a streamed rerun makes the chips again. */
  const fileMenu = signal<{ path: string; at: Point } | null>(null);
  /** The external web link whose menu is open, and where (window coordinates). */
  const linkMenu = signal<{ url: string; at: Point } | null>(null);
  const openFileMenu = (path: string, at: Point) => {
    linkMenu.set(null);
    fileMenu.set({ path, at });
  };
  const openLinkMenu = (url: string, at: Point) => {
    fileMenu.set(null);
    linkMenu.set({ url, at });
  };

  function openArtifact(path: string, from?: PressedPicture): void {
    if (props.onOpenImage && isPicture(path)) props.onOpenImage(path, from);
    else props.onOpenArtifact?.(path);
  }

  function onLink(url: string): void {
    const target = linkTarget(url);
    if (target.kind === "mention") {
      if (target.id !== "everyone" && !unresolvedToken(target.id)) props.onOpenProfile?.(target.id);
      return;
    }
    if (target.kind === "artifact") {
      openArtifact(target.path);
      return;
    }
    if (/^https?:\/\//i.test(target.url)) {
      openWebLink(target.url);
      return;
    }
    if (/^mailto:/i.test(target.url)) void openUrl(target.url).catch(() => undefined);
  }

  const inv = computed(() => props.inverted === true);
  /** The code colours in force: a new pair makes the view again, which reads them as it is made. */
  const themes = computed(() => codeThemes("chat"), { equals: (a, b) => a.light === b.light && a.dark === b.dark });
  const surface = () => (inv() ? null : codeSurface());
  /**
   * Whether the text has a fenced code block, the only kind the colours paint. Only such a text asks
   * for them on the web; a text without one reads nothing of them, so it is not made again (its chips
   * and pictures with it) when they arrive. Memoised so a live `props.source` (streaming tokens or a
   * polled subagent trail) does not tear down and remount `TextView` on every update.
   */
  const fenced = computed(() => FENCE.test(props.source));
  const withCodeColors = computed(() => fenced() && !inv() && codeColorsComing());
  const textOptions = computed(
    () => ({ streaming: props.options?.streaming === true, math: false }),
    { equals: (a, b) => a.streaming === b.streaming },
  );
  const linkClass = () => (inv() ? "cursor-pointer text-you-text underline" : "cursor-pointer text-brand underline hover:text-accent-hover");
  const inlineCodeClass = () =>
    `font-mono text-[12px] rounded-(--radius-xs) px-[4px] ${inv() ? "bg-you-text/12" : "bg-inline-code-bg border border-inline-code-border"}`;
  effect(() => {
    if (fenced() && !inv()) wantCodeColors();
  });

  const view = () => (
    <TextView
      markdown={markdown()}
      options={textOptions()}
      extensions={EXTENSIONS}
      selectable={props.selectable !== false}
      codeBlockActions={[{ id: "copy", label: props.copyLabel }]}
      onLinkPress={(e) => onLink(e.url)}
      renderImage={props.webImages ? (image) => <WebImage image={image} images={props.webImages!} /> : undefined}
      onImagePress={props.webImages ? (e) => onLink(e.image.src) : undefined}
      renderCustom={(node) =>
        node.name === "artifact" ? (
          <ArtifactChip
            path={node.attributes?.path ?? ""}
            label={node.text ?? ""}
            inverted={inv()}
            load={props.loadArtifactImage}
            signal={loads.signal}
            onPress={openArtifact}
            onMenu={props.files ? openFileMenu : undefined}
          />
        ) : node.name === "mention" ? (
          <MentionChip
            id={node.attributes?.id ?? ""}
            label={node.text ?? ""}
            inverted={inv()}
            unresolvedTitle={props.options?.unresolvedMentionTitle}
            onPress={(id) => props.onOpenProfile?.(id)}
          />
        ) : node.name === "extlink" ? (
          <ExternalLinkMark
            url={node.attributes?.url ?? ""}
            inverted={inv()}
            onPress={(url) => onLink(url)}
            onMenu={openLinkMenu}
          />
        ) : (
          <Text>{node.text ?? ""}</Text>
        )
      }
      classes={{
        root: `text-[14px] leading-[1.55] ${inv() ? "text-you-text" : "text-ink"}`,
        heading: "font-bold leading-[1.3] mt-[9px] mb-[4px]",
        heading1: "text-[17px]",
        heading2: "text-[15px]",
        heading3: "text-[14px]",
        heading4: "text-[14px]",
        heading5: "text-[14px]",
        heading6: "text-[14px]",
        blockquote: `border-l-[3px] pl-[11px] ${inv() ? "border-you-text/45 text-you-text/85" : "border-line text-ink-muted"}`,
        rule: `border-t my-[9px] ${inv() ? "border-you-text/35" : "border-line"}`,
        link: inv() ? "text-you-text underline" : "text-brand underline hover:text-accent-hover",
        code: `font-mono text-[12px] rounded-(--radius-xs) px-[4px] ${inv() ? "bg-you-text/12" : "bg-inline-code-bg border border-inline-code-border"}`,
        codeBlock: `rounded-(--radius-sm) border ${inv() ? "bg-you-text/12 border-you-text/20" : "bg-chip border-line"}`,
        codeBlockCode: `font-mono text-[12px] leading-[1.45] ${inv() ? "text-you-text" : "text-ink"}`,
        table: "text-[13px]",
        tableCell: `border px-[10px] py-[6px] leading-[1.45] ${inv() ? "border-you-text/35" : "border-line"}`,
        tableHeaderCell: `font-semibold ${inv() ? "bg-you-text/12" : "bg-line-subtle"}`,
      }}
      styles={surface() ? { codeBlock: { backgroundColor: surface()!.bg }, codeBlockCode: { color: surface()!.fg } } : undefined}
    />
  );

  return (
    <View testID={props.testID} class={`min-w-0 ${props.class ?? ""}`}>
      <WebLinks
        class="min-w-0"
        linkClass={linkClass()}
        codeClass={inlineCodeClass()}
        onLinkPress={(e) => onLink(e.value.url)}
        onLinkMenu={(e) => openLinkMenu(e.value.url, { x: e.value.x, y: e.value.y })}
      >
        <If when={withCodeColors()} else={view()}>
          {/* Made again once the colours are read (the key), as `CodeColors` reads them as it is made. The list
              itself reads whether they are in: `withCodeColors` stays true while they arrive on the web, so
              nothing else would ask the list again, and the code stayed plain. */}
          <Each of={[{ ...themes(), available: codeColorsAvailable() }]} key={(pair) => `${pair.light} ${pair.dark} ${pair.available}`}>
            {(pair) => (
              <CodeColors class="min-w-0" light={pair().light} dark={pair().dark}>
                {view()}
              </CodeColors>
            )}
          </Each>
        </If>
      </WebLinks>
      {props.children}
      <If when={props.files && fileMenu()}>
        {() => (
          <FileChipMenu
            files={props.files!}
            path={fileMenu()?.path ?? ""}
            x={fileMenu()?.at.x ?? 0}
            y={fileMenu()?.at.y ?? 0}
            onClose={() => fileMenu.set(null)}
          />
        )}
      </If>
      <If when={linkMenu()}>
        {() => (
          <ExternalLinkMenu
            url={linkMenu()?.url ?? ""}
            x={linkMenu()?.at.x ?? 0}
            y={linkMenu()?.at.y ?? 0}
            onClose={() => linkMenu.set(null)}
          />
        )}
      </If>
    </View>
  );
}

/**
 * A chip's name, made again when the chip takes another width. A chip is one piece that cannot wrap,
 * and a table's column shrinks to about half its text, so a chip is at most as wide as its line
 * (`max-w-full`) and a long name is cut, or the chip would lie over the next column. NSH 0.10 lays a
 * chip out at its own width first, then in its line's, and forgets to draw the name again for the
 * second: it stayed cut without its ellipsis, or blank. Fixed in NSH 0.11 (longbridge/nsh #7439):
 * drop this when moving there. A name that fits keeps its first width and is made once.
 */
function Refitted(props: { children: (onLayout: (e: { bounds: Bounds }) => void) => JSX.Element }) {
  const made = signal(0);
  let width: number | null = null;
  const onLayout = (e: { bounds: Bounds }) => {
    if (width === null || width === e.bounds.size.width) {
      width = e.bounds.size.width;
      return;
    }
    width = null;
    made.set(made() + 1);
  };
  return (
    <Each of={[made()]} key={(n) => n}>
      {() => props.children(onLayout)}
    </Each>
  );
}

/** A file the text names (`a.md-artifact-link`), or a picture's card (`a.md-artifact-image`). */
function ArtifactChip(props: {
  path: string;
  label: string;
  inverted: boolean;
  load?: (relpath: string, signal: AbortSignal) => Promise<Blob>;
  signal: AbortSignal;
  onPress: (path: string, from?: PressedPicture) => void;
  /** A right click: the file's menu at `at` (window coordinates). */
  onMenu?: (path: string, at: Point) => void;
}) {
  // On every view the pointer can land on, not only the chip: the nearest selectable text would
  // otherwise answer a right click first with its own Copy menu (NSH's `context_menu`).
  const onContextMenu = props.onMenu ? (e: { pagePosition: Point }) => props.onMenu!(props.path, e.pagePosition) : undefined;
  const picture = () => Boolean(props.load) && isPicture(props.path);
  /** The thumbnail: `null` loading, a URL loaded, `false` failed (a plain chip then). */
  const thumb = signal<string | null | false>(null);
  /** The thumbnail's view (its grey box while it loads): the enlargement grows out of it, as the Svelte's grows out of the `img`. */
  let picView: ViewRef | null = null;
  const pressed = (): PressedPicture => ({ view: picView, shown: typeof thumb() === "string" ? (thumb() as string) : null });
  // The label is the path itself (or its `file://` URL) when the text wrote the path: the chip
  // shows the file's name. Wrapping single backticks from `[`file.ts`](file:///...)` are stripped.
  const name = () => {
    const raw = props.label.trim();
    const unquoted =
      raw.length >= 2 && raw.startsWith("`") && raw.endsWith("`") && !raw.slice(1, -1).includes("`")
        ? raw.slice(1, -1).trim()
        : raw;
    if (unquoted === props.path || parseFileHref(unquoted) === props.path) return baseName(props.path);
    return unquoted || props.label;
  };
  /** Where a name too long for its line is cut: a path at its folders, a bare name in its middle, so the file's name, extension and line number stay. NSH 0.10 on the web cuts at the end whatever this says; 0.11 follows it. */
  const cut = () => (name().includes("/") ? "ellipsis-start" : "ellipsis-middle");
  if (picture()) {
    void props.load!(props.path, props.signal)
      .then((blob) => (artifactKind(props.path) === "svg" ? svgDisplayBlob(blob) : blob))
      .then(blobDataUrl)
      .then((url) => thumb.set(url))
      .catch(() => thumb.set(false));
  }
  return (
    <If
      when={picture() && thumb() !== false}
      else={
        <View
          role="link"
          testID="md-artifact-link"
          accessibilityLabel={props.path}
          tooltip={tip(props.path)}
          onPress={() => props.onPress(props.path)}
          onContextMenu={onContextMenu}
          style={{ verticalAlign: "middle" }}
          class={`cursor-pointer flex-row items-center gap-1 max-w-full px-[7px] py-[1px] mx-[1px] rounded-(--radius-sm) border ${props.inverted ? "bg-you-text/18 border-you-text/35 hover:bg-you-text/28" : "bg-brand/7 border-brand/17 hover:bg-accent-tint hover:border-accent-border"}`}
        >
          <FileIcon icon={fileIconFor(props.path)} size={12} />
          <Refitted>
            {(onLayout) => (
              <Text
                onLayout={onLayout}
                onContextMenu={onContextMenu}
                style={{ textOverflow: cut() }}
                class={`cursor-pointer min-w-0 shrink line-clamp-1 text-[13px] leading-[1.2] ${props.inverted ? "text-you-text" : "text-accent-hover"}`}
              >
                {name()}
              </Text>
            )}
          </Refitted>
        </View>
      }
    >
      <View
        role="link"
        testID="md-artifact-image"
        accessibilityLabel={props.path}
        tooltip={tip(props.path)}
        onPress={() => props.onPress(props.path, pressed())}
        onContextMenu={onContextMenu}
        style={{ verticalAlign: "middle" }}
        class={`cursor-zoom-in flex-row items-center gap-2 max-w-[240px] p-[5px] my-[2px] rounded-(--radius-md) border ${props.inverted ? "bg-you-text/14 border-you-text/30 hover:border-you-text/70" : "bg-pane border-line hover:border-brand"}`}
      >
        <If when={thumb()} else={<View ref={(n: ViewRef) => (picView = n)} class="w-[72px] h-[54px] rounded-(--radius-sm) bg-line-subtle shrink-0" />}>
          {(url: () => string | null | false) => <Image ref={(n: ViewRef) => (picView = n)} src={url() as string} class="w-[72px] h-[54px] rounded-(--radius-sm) shrink-0" style={{ objectFit: "cover" }} accessibilityLabel={name()} />}
        </If>
        <Text onContextMenu={onContextMenu} class={`cursor-zoom-in min-w-0 shrink text-[13px] line-clamp-1 ${props.inverted ? "text-you-text" : "text-ink-secondary"}`}>{name()}</Text>
      </View>
    </If>
  );
}

/** A Bot the text names (`.md-mention-chip`): its letter on its colour, then `@name`. */
function MentionChip(props: { id: string; label: string; inverted: boolean; unresolvedTitle?: string; onPress: (id: string) => void }) {
  const unresolved = () => unresolvedToken(props.id);
  const everyone = () => props.id === "everyone";
  const name = () => props.label.replace(/^@/, "");
  const palette = () => botAvatarColor(props.id);
  return (
    <If
      when={unresolved() === null}
      else={
        <Text
          class="text-ink-muted border-b border-dashed border-ink-muted"
          tooltip={props.unresolvedTitle ? tip(props.unresolvedTitle) : undefined}
        >{`@${unresolved()}`}</Text>
      }
    >
      <View
        role={everyone() ? undefined : "link"}
        testID="md-mention-chip"
        accessibilityLabel={`@${name()}`}
        onPress={everyone() ? undefined : () => props.onPress(props.id)}
        style={{ verticalAlign: "middle" }}
        class={`${everyone() ? "" : "cursor-pointer "}flex-row items-center gap-1 max-w-full pl-[3px] pr-[7px] py-[1px] mx-[1px] rounded-full border ${props.inverted ? "bg-you-text/12 border-you-text/35 hover:bg-you-text/20" : "bg-accent-tint border-accent-border hover:bg-accent-border"}`}
      >
        <If
          when={!everyone()}
          else={<Text class="text-[12px] leading-none">👥</Text>}
        >
          <View
            class="w-[16px] h-[16px] shrink-0 rounded-full items-center justify-center border"
            style={{ backgroundColor: cssColor(palette().bg), borderColor: cssColor(palette().border) }}
          >
            <Text class="cursor-pointer text-[10px] font-bold leading-none" style={{ color: cssColor(palette().text) }}>
              {rosterLetter(name()) || "?"}
            </Text>
          </View>
        </If>
        <Refitted>
          {(onLayout) => (
            <Text onLayout={onLayout} class={`${everyone() ? "" : "cursor-pointer "}min-w-0 shrink line-clamp-1 text-[13px] font-semibold leading-[1.2] ${props.inverted ? "text-you-text" : "text-accent-hover"}`}>{`@${name()}`}</Text>
          )}
        </Refitted>
      </View>
    </If>
  );
}

/** Inline external-open icon appended right after `http(s)` links inside `TextView`. */
function ExternalLinkMark(props: {
  url: string;
  inverted: boolean;
  onPress: (url: string) => void;
  onMenu: (url: string, at: Point) => void;
}) {
  return (
    <View
      role="link"
      testID="md-external-link-icon"
      accessibilityLabel={props.url}
      tooltip={props.url ? tip(props.url) : undefined}
      onMouseEnter={() => {
        if (props.url) preconnectWebUrl(props.url);
      }}
      onPress={() => {
        if (props.url) props.onPress(props.url);
      }}
      onContextMenu={(e) => {
        if (props.url) props.onMenu(props.url, e.pagePosition);
      }}
      style={{ verticalAlign: "middle" }}
      class="cursor-pointer flex-row items-center justify-center pl-[2px] pr-[1px]"
    >
      <Icon name="external" size={12} class={props.inverted ? "tint-you-text" : "tint-brand"} />
    </View>
  );
}
