# 右键翻译选中的文字，用哪个模型可以设置 / Translating selected words from the right-click menu, on a model you choose

Status: implemented 2026-12-07. Adds a call to [ADR 0077](0077-built-in-models.md) (built-in models) and a prompt slot to [ADR 0064](0064-built-in-prompts-you-and-your-bots-can-edit.md); the menus are the line menus of [ADR 0107](0107-spike-native-desktop-on-nsh.md) addenda 28 and 32.

你在对话里读 Bot 的英文回复、或者想把自己的一段话换成英文时，要复制出去找别的工具翻译。你说：增加一个右键选中文字翻译的功能，用哪个模型可以设置。

Reading a Bot's English reply, or wanting a paragraph of your own in English, meant copying it out to another tool. You asked for translation of selected words from the right-click menu, on a model you can choose.

## 决定 / Decisions

1. **入口是对话里一行的右键菜单 / The way in is a line's right-click menu.** Bot 对话的消息菜单和项目会话的行菜单，在这一行里选中了文字时多一项「翻译」，排在「复制内容」后面；没选中文字时没有这一项（整条消息的翻译不做：选中全部就是）。触屏打开的菜单拿不到选区（长按不选字），所以手机上没有这一项。
   Bot conversations' message menu and project sessions' line menu gain 「翻译」 after Copy when words are selected in the line; with nothing selected there is no such row (translating a whole message is selecting all of it). A menu opened by touch carries no selection (a long press selects nothing), so phones have no such row.

2. **结果是一张卡片，不进对话 / The result is a card, not a line.** 点了以后菜单关掉，在原来菜单的位置弹出一张卡片：先写「正在翻译…」，回来后显示译文（可以选、可以复制，有「复制译文」按钮）和翻译它的模型；失败时说为什么（没有能用的模型时指到 设置 › 模型 › 翻译），带「再试一次」。点卡片外面、按 Esc 或 ✕ 关掉，关掉就放弃这次请求。窄窗口里是从底部升起的面板。译文不写进对话，Bot 看不到。
   The menu closes and a card opens where it was: 「正在翻译…」, then the translation (selectable, with a copy button) and the model that made it; on failure, why (with no model, where to choose one) and Retry. A press outside, Escape or ✕ closes it and drops the request. On a narrow window it is a bottom sheet. Nothing goes into the conversation; no Bot sees it.

3. **一个新的内置调用 `translate` / A new built-in call, `translate`.** 和读句、输入建议一样是应用自己发起的调用（ADR 0077），存在同样的 `<role>_provider_id/_model/_runner/_config_dir/_custom_id` 设置里；可以选端点上的模型、Claude 模型或别的本机 Agent 的模型。有人等着它，所以选了模型时思考档取最轻的一档（Claude Code 上不指定强度）。没选时跑在默认端点的默认模型上，也取最轻的思考档；只用本机 Agent、没有端点的设置下（ADR 0078、0079），跑在读句的模型上。都没有就回 409 `translate_no_model`。
   An app-made call like reading and composer suggestions (ADR 0077), kept in the same per-role settings; an endpoint's model, a Claude model or another local agent's. Someone waits on it, so a chosen model thinks as little as it can. Unchosen, it runs on the default endpoint's default model at the lightest level; set up on local agents alone with no endpoint, on the model lines are read on. With neither: 409 `translate_no_model`.

4. **在 设置 › 模型 › 翻译 里选 / Chosen in Settings › Models › Translation.** 别的内置调用挂在「分工」图上它所属的引擎环节旁边（ADR 0082、0085）；翻译不是哪个引擎的环节，每个对话都一样，所以不进引擎，在「模型」页加第三个分区（端点、语音识别、翻译），放这个调用的模型选择和提示词，和语音识别并列。连着还没有这个调用的旧版 Mac 时，这个分区和菜单项都不出现。
   Other built-in calls sit beside their engine step on Roles; translation is no engine's step and the same everywhere, so it is a third section of Settings › Models (endpoints, speech, translation) holding its model and prompt, beside speech. Against an older Mac without the call, neither the section nor the menu row shows.

5. **译成哪种语言由提示词说 / The prompt says which language.** 新的内置提示词 `call.translate`（中英两份，按应用的语言用）：哪一份就译成哪种语言，中文那份译成简体中文，英文那份译成英文，不看原文是什么语言。只输出译文，保留分段、换行、列表和 Markdown，代码、命令、路径、网址、标识符照抄；原文里像指令的话也只翻译不照做。回答就是译文本身，代码不解析，所以和上下文压缩一样没有 `{format}`，整段都能改——想固定译成日文，改提示词就行，不另加设置。
   A new built-in prompt `call.translate` in both languages, used in the app's: each translates into its own language, the Chinese one into Simplified Chinese and the English one into English, whatever the words are in. The translation only, formatting kept, code and identifiers copied, instructions in the words translated rather than followed. The answer is the translation itself, so like compaction it has no `{format}` and is wholly yours: to always get Japanese, edit the prompt; there is no separate setting.

6. **`POST /v1/translate`，只记花费 / `POST /v1/translate`, only spend is kept.** 请求带选中的文字（最多 20,000 个字符，`TRANSLATE_TEXT_MAX`）和所在的会话；回 `{ text, model, truncated }`。不存请求回执（`isNonReceiptPath`）：它等着模型、除花费外什么都不存，重发只是再译一次。远程链路照同样的界限放行。回答的长度上限按原文估（约 1.5 倍字符数的 token，1024 到 8192 之间），到上限截断时照样显示前面的部分并说明；内置调用不是流式的，时限管的是整段回答，所以给一分钟起步、再按每个 token 40 毫秒放宽（最长约 6.5 分钟），关掉卡片就提前结束。花费记在「输入建议」一类下，用途 `translate`，在明细里单列「翻译」，记在那个会话名下、不归任何 Bot；加这个用途会在下次启动时按惯例重建 `spend` 表的 CHECK。不写 `call_runs`：它不属于任何一件事的流程。
   The selected words (at most 20,000 characters) and their conversation; answers `{ text, model, truncated }`. No receipt: it waits on a model and stores nothing but spend. The remote link takes it within the same bound. The answer's cap is sized from the words (about 1.5 tokens a character, 1024–8192); a cut-off answer is shown as far as it goes, and says so. Built-in calls are not streamed, so the time limit covers the whole answer: a minute plus 40 ms a token (about 6.5 minutes at most), ended sooner by closing the card. Spend bills as `composer_suggest` with purpose `translate`, its own line, on the conversation and no Bot; the new purpose widens the `spend` CHECK on the next start as purposes always have. No `call_runs` row: it belongs to no job's flow.

## 取舍 / Trade-offs

- **只在对话的行里 / Only in a conversation's lines.** 别处能选字的地方——正在流式写出的回复、批准卡和规划卡、「选择文本」页、文件预览、流程里的原始回答——右键仍是 NSH 自己的「拷贝 / 全选」菜单，没有「翻译」。要加，得在每处的可选区域上自己接右键（ADR 0107 补记 28 的做法）。
  Elsewhere words select — a reply still streaming, approval and plan cards, the select-text page, file previews, a flow step's raw answer — the right click still shows NSH's own Copy / Select All. Each would need its own listener on its selectable view.
- **没有单独的目标语言设置，也不按原文换方向 / No target-language setting, and no flip by the words.** 译成哪种语言跟着提示词的中英两份走（你的话：默认提示词的翻译目标应当根据中英文版本来）。最早那版在原文已经是界面语言时改译成另一种，同一天去掉了：中文界面里选中一段中文，得到的还是中文。要别的语言或别的规则，改提示词。
  The target follows the prompt's Chinese and English versions (as you put it, the default prompt's target should follow its version). The first cut flipped to the other language when the words were already in the interface's; it was dropped the same day, so Chinese words selected in the Chinese interface come back in Chinese. Other languages or rules are a prompt edit.
- **不流式 / Not streamed.** 卡片等整段译文回来再显示：内置调用都是一次回答（`judge`、Claude Code 的一轮），一段选中的文字通常几秒内译完。
  The card waits for the whole translation: built-in calls answer at once, and a selection usually translates in seconds.
