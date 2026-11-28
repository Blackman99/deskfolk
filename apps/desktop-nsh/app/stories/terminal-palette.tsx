/**
 * NSH's own `Terminal` on the runtime's emulator (`RuntimeTerminals`, `deskfolk/native`), fed a
 * few colours and no program: what a terminal tab draws in the app's palette, in either
 * appearance and under custom interface tokens.
 */
import { cleanup, colorScheme, Text, View } from "nsh";
import { Terminal } from "nsh/base";
import { RuntimeTerminals } from "deskfolk/native";
import { emptyInterfaceProfile } from "@real-bot/protocol";
import { paintProfile } from "../src/ui/interface/theme";

const custom = {
  ...emptyInterfaceProfile(),
  tokens: {
    light: { "--ink": "#3b2f2f", "--pane": "#fdf6e3" },
    dark: { "--ink": "#d4e4ff", "--pane": "#0a0c10" },
  },
};

const inverted = {
  ...emptyInterfaceProfile(),
  tokens: {
    light: { "--ink": "#c0caf5", "--pane": "#1a1b26" },
    dark: {},
  },
};

export default function TerminalPalette() {
  cleanup(() => void paintProfile(null, false));
  return (
    <View testID="palette-shell" class="flex-1 bg-pane">
      <View class="flex-row gap-2 p-2">
        <View role="button" testID="apply-custom" onPress={() => void paintProfile(custom, true)}>
          <Text>custom</Text>
        </View>
        <View role="button" testID="apply-inverted" onPress={() => void paintProfile(inverted, true)}>
          <Text>inverted</Text>
        </View>
        <View role="button" testID="reset-theme" onPress={() => void paintProfile(null, false)}>
          <Text>reset</Text>
        </View>
      </View>
      <RuntimeTerminals testID="runtime-terminals" dark={colorScheme() === "dark"}>
        <Terminal
          testID="palette-terminal"
          ref={(r) => r.write("\x1b[31mred\x1b[0m\r\nplain\r\n\x1b[7minverse\x1b[0m")}
          class="flex-1 p-2"
        />
      </RuntimeTerminals>
    </View>
  );
}
