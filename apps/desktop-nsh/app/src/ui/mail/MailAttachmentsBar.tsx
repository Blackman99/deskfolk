/**
 * Downloadable mail attachment strip shared by desktop & mobile mail readers (ADR 0125).
 * Streams attachment bytes over either local HTTP or Remote E2EE via `getMailAttachmentBlob` and
 * hands them to `saveFile` (native download or mobile share sheet).
 */
import type { MailAttachmentMeta } from "@real-bot/protocol";
import { Scroll, signal, Text, View } from "nsh";
import { formatFileSize } from "../../m/chat/attachments.ts";
import { saveFile } from "../../m/save-file.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { onGlassCard, SEAM_BORDER, SUNKEN_GLASS } from "../glass";
import { Icon } from "../Icon";

export function MailAttachmentsBar(props: { attachments: readonly MailAttachmentMeta[] }) {
  const glassCard = onGlassCard();
  const seamBorder = () => (glassCard() ? SEAM_BORDER : "border-line");
  const chipBg = () => (glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg");
  const m = () => copy().mail;
  const downloadingId = signal<string | null>(null);

  const visible = () => props.attachments.filter((a) => !a.is_inline);

  async function download(att: MailAttachmentMeta): Promise<void> {
    const api = runtime.client;
    if (!api || downloadingId() === att.id) return;
    downloadingId.set(att.id);
    try {
      const blob = await api.getMailAttachmentBlob(att.id);
      await saveFile(blob, att.filename || "attachment");
    } catch (err) {
      showToast(err instanceof Error ? err.message : m().downloadFailed, { tone: "error" });
    } finally {
      if (downloadingId() === att.id) downloadingId.set(null);
    }
  }

  return (
    <If when={visible().length > 0}>
      <View testID="mail-attachments-bar" class={`shrink-0 px-3 py-2 border-b ${seamBorder()}`}>
        <Scroll horizontal class="w-full">
          <View class="flex-row items-center gap-2">
            <Each of={visible()} key={(a) => a.id}>
              {(att) => {
                const busy = () => downloadingId() === att().id;
                return (
                  <View
                    role="button"
                    testID={`mail-attachment-${att().id}`}
                    accessibilityLabel={`${m().downloadAttachment} ${att().filename}`}
                    onPress={() => void download(att())}
                    class={`cursor-pointer select-none flex-row items-center gap-1.5 px-2.5 py-1.5 rounded-(--radius-control-sm) border ${seamBorder()} ${chipBg()} hover:bg-row-hover active:bg-row-hover max-w-[240px]`}
                  >
                    <Icon
                      name={busy() ? "spinner" : "paperclip"}
                      size={16}
                      class={busy() ? "animate-spin tint-brand shrink-0" : "tint-ink-secondary shrink-0"}
                    />
                    <Text class="text-[12px] font-medium text-ink min-w-0 shrink line-clamp-1">
                      {att().filename || "attachment"}
                    </Text>
                    <If when={att().size > 0}>
                      <Text class="text-[11px] text-ink-muted shrink-0">{formatFileSize(att().size)}</Text>
                    </If>
                    <Icon name="download" size={12} class="tint-ink-muted shrink-0" />
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      </View>
    </If>
  );
}
