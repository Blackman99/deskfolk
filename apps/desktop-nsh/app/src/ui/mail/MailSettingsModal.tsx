/**
 * Standalone Mail Settings dialog opened directly from `MailPane` so users can connect accounts,
 * configure OAuth, default mail reader, S/MIME and global mail preferences without leaving the
 * mail page. Reuses `MailSettingsTab` so Settings › Mail and this dialog stay identical.
 */
import { copy } from "../../runtime";
import { Modal } from "../Modal";
import { MailSettingsTab } from "../settings/MailSettingsTab";

export function MailSettingsModal(props: { open: boolean; onClose: () => void }) {
  const m = () => copy().mail;
  return (
    <If when={props.open}>
      <Modal
        testID="mail-settings-modal"
        title={m().mailSettingsTitle}
        closeLabel={copy().common.close}
        backLabel={copy().common.back}
        onClose={props.onClose}
        width={680}
        pageOnPhone
        bodyClass="px-5 py-4 bg-sidebar-bg"
      >
        <MailSettingsTab />
      </Modal>
    </If>
  );
}
