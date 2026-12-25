/**
 * Branded tile logo for each built-in mail provider preset (iCloud, Gmail, Outlook, QQ, 163, 126,
 * Tencent Exmail, Alibaba Mail, Feishu Mail, Lark Mail, Fastmail, and Custom IMAP/SMTP).
 */
import { Image, token, View } from "nsh";
import { MAIL_PROVIDER_PRESET_IDS, type MailProviderPresetId } from "@real-bot/protocol";
import { MAIL_PROVIDER_TILES, mailProviderLogoUri } from "./mail-provider-glyphs";

const KNOWN_PRESETS: ReadonlySet<string> = new Set(MAIL_PROVIDER_PRESET_IDS);

export function normalizeMailProviderPreset(preset: string | null | undefined): MailProviderPresetId {
  if (preset && KNOWN_PRESETS.has(preset)) return preset as MailProviderPresetId;
  return "custom";
}

export function MailProviderLogo(props: { preset: string | null | undefined; size?: number }) {
  const size = () => props.size ?? 20;
  const id = () => normalizeMailProviderPreset(props.preset);
  const tile = () => MAIL_PROVIDER_TILES[id()];
  const isCustom = () => tile().custom === true;
  const pad = () => Math.round(size() * (tile().padding ?? 0.14) * 100) / 100;
  const inner = () => Math.max(1, size() - 2 - pad() * 2);
  const color = () => tile().color ?? (isCustom() ? String(token("ink-secondary")) : "#000000");

  return (
    <View
      testID={`mail-provider-logo-${id()}`}
      accessible={false}
      class={`items-center justify-center overflow-hidden rounded-(--radius-sm) border shrink-0 ${
        isCustom() ? "border-chip-line bg-chip" : "border-[#00000014]"
      }`}
      style={{
        width: size(),
        height: size(),
        backgroundColor: isCustom() ? undefined : tile().background,
      }}
    >
      <Image src={mailProviderLogoUri(id(), color(), inner())} style={{ width: inner(), height: inner() }} />
    </View>
  );
}
