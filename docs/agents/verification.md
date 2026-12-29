# 自己验证界面改动

给在这个仓库里改界面的 agent（Claude Code、Codex、Antigravity、Grok）和贡献者。改完要先自己验证，再说做完了。验证时不能借用户的屏幕、窗口、运行时和数据。宿主的检查参数和 `request` 文件能写哪些命令，见 [`apps/desktop-nsh/README.md`](../../apps/desktop-nsh/README.md) 里「开发版宿主的检查用参数」那一段；起开发版的方法见 [`docs/development.md`](../development.md)。这份文档只讲两件事：这些工具怎么组合着用，哪些坑踩过。

## 先分清在哪跑

- 用户日常用的，可能就是这个 checkout 跑起来的版本（`dev.ts --stable-instance`，17890 端口，真数据）。`apps/desktop-nsh/app` 下的文件一保存，就会热加载进他的窗口。所以半成品、调试输出和临时 story 都放到 git worktree 里做，验证完再合进来。
- 不往屏幕上注入键鼠事件（cliclick 之类），也不在用户的窗口里点：窗口可能被别的窗口盖着，一下 Esc 会落到别的程序上。宿主的 `drag`、`keys`、`chord` 只发给它自己的窗口，可以用。
- 不用用户的运行时和数据库做验证。要真实的数据规模，就用 `sqlite3 "file:<库>?mode=ro" ".backup <副本>"` 拷一份，在副本上起运行时，用完连日志一起删掉（里面有对话内容）。应用里的会话读不到 `local-api.json` 和邮件缓存，`ls` 整个数据目录也会被拒绝：`state.sqlite` 和日志写出完整路径就能读，要看有没有活轮，查库里的 `turns` 和 `agent_runs`。
- 你自己可能就是 17890 上的一个项目会话。重启它会把你自己也停掉。改了 daemon、需要重启时，先确认没有活轮，再交给用户或者等空闲时的脚本。
- 要花模型额度的真机核对（真起一个 Agent、真去调模型），先问用户。

## 准备 worktree

- 用 `git worktree add` 开 worktree。若本机装着 `huacnlee/cargo`，worktree 会自动通过 `~/.cargo/targets/` 共用已编译的依赖和工作区 crate，只需 `cp -cR` `apps/desktop-nsh/app/.nsh`（不要拷 `apps/desktop-nsh/app/target`：`huacnlee/cargo` 把 `nsh` 产物写在 `app/.nsh/rust/target`，残留的 `app/target` 反而会让 `nsh` 读到旧产物）。若用原版 Cargo，则从主 checkout `cp -cR` `apps/desktop-nsh/app/.nsh` 和 `apps/desktop-nsh/app/target`（APFS 上是克隆，不占空间，也不用重编）。根目录的 `node_modules` 用软链，各个包的 `node_modules` 用 `rsync -a` 拷过去。
- 不要在 worktree 里跑 `pnpm`：`node_modules` 指回主 checkout，曾经把那边的依赖清掉过。类型检查、测试、脚本都直接跑：各包的 `tsc`、`bun test`、`bun <脚本>`。
- `nsh` 命令行用 `bun apps/desktop-nsh/scripts/nsh-cli.ts --check` 给出的那个，它和 `Cargo.toml` 钉的 NSH 正式版是同一个。宿主二进制可以直接用主 checkout 编好的 `apps/desktop-nsh/target/debug/deskfolk-nsh`，前提是两边 NSH 版本相同。

## 四种验证，按需挑

1. **逻辑**：`*.spec.ts` 用 `bun test` 跑（命令见 `apps/desktop-nsh/README.md`）。
2. **无头界面**：跑 `bun apps/desktop-nsh/scripts/ui-tests.ts <名字过滤>`，它会起一个隔离的运行时。注意几点：
   - 同一个 checkout 同时只能跑一个，因为大家共用 `app/.ui/.fixture.json`，重叠的那次结果作废。
   - 全量跑超过 30 分钟，要按名字分批。
   - 测试体里没有网络。
   - 动画进行中，`viewStyle` 返回的是终值。
   - 不能截图。
3. **真窗口的像素，不占屏幕**：
   - **临时 story**：写 `stories/zz-*.tsx`，在 `stories/index.ts` 登记。各个变体（半径、明暗、有无、各个分支）并排放在同一屏，一次看完。明暗用 `setColorScheme("light" | "dark")` 定：story 不走外壳的主题设置，改运行时的设置没有用。
   - **编译**：在 `apps/desktop-nsh/app` 里跑 `nsh build Story.tsx --out <目录>`。
   - **运行时**：宿主没有运行时就不肯起。写一个临时脚本，照 `scripts/ui-tests.ts` 开头那样调 `startRuntime({ dataDir: <临时目录>, bind: "127.0.0.1:0", endpointKey: memoryKeyStore(), schedule: false, supervisor: "none" })`，它会在数据目录里写好 `local-api.json`。环境里去掉 `CLAUDECODE`、`CLAUDE_CONFIG_DIR`、`REAL_BOT_DEV_REMOTE`。
   - **启动宿主**：跑 `deskfolk-nsh --bundle <目录>/bundle.js --data-dir <临时目录> --background --snapshots <截图目录> --story <名字>`。等约 5 秒，往 `<截图目录>/request` 写 `resize <宽> <高> 1 0`，再写一个空行，就会得到 2 倍分辨率的 `window-1.png`。
   - **`--snapshots` 拍不到的东西**：它是在进程里渲染的，backdrop 模糊、窗口毛玻璃这些由窗口服务器合成的效果都拍不出来。要看这些，改用窗口服务器截图：用宿主的 pid 在 `CGWindowListCopyWindowInfo`（JXA 或 Swift）里找 `kCGWindowIsOnscreen` 为真、宽度够的那个窗口号，然后 `screencapture -x -o -l <窗口号>`。涉及透出桌面的材质，再加一张 `screencapture -x -R x,y,w,h`。不在屏幕上的窗口截出来是空的，所以一次只开一个宿主。
   - **对照**：同一个 story 编两次，只改动一行（编完把文件还原），分别截图比较。
   - **动画**：循环截帧，大约每 150 ms 一张，然后用像素统计判断每一帧处在什么状态，比如区域均值看明暗，拉普拉斯方差看清晰度。这比肉眼看几张图可靠。
4. **手机网页**：
   - **打包**：跑 `nsh package Story.tsx --target web --out <目录>`（整个应用就用 `App.tsx`）。
   - **自起服务**：自己起静态服务时，`.css` 要按 `text/css` 返回，否则页面的样式表不生效，`#app` 高度为 0，截图全白。
   - **打开某一屏**：在 `index.html` 的 `#nsh-app` 脚本后面插一行 `<script type="application/json" id="nsh-params">{"story":"<名字>"}</script>`。
   - **Playwright**：用 `apps/desktop-nsh/node_modules` 里的 `@playwright/test`，设备用 `devices["Pixel 7"]`（用户的手机是安卓 Chrome，先在 Chromium 上量）。读 `getComputedStyle`，比看截图更确定。
   - **帧率的局限**：无头 Chromium 的帧率看不到 GPU 开销（比如 `backdrop-filter`），所以说明不了真机流畅不流畅。
   - **发布前**：要在部署的那个提交上跑通 `bun apps/desktop-nsh/scripts/phone-web-e2e.ts --browser chromium`。

## 查内存和泄漏

- **看哪个数。** 活动监视器里的「内存」是 `footprint <pid>` 的 Footprint，不是 `ps` 的 RSS。`footprint` 按类别分：Malloc Small 是 JS 堆和 Rust 的分配，IOSurface、CoreAnimation 是图层。`heap -s <pid>` 按类数对象，其中 `NshView` 的个数就是原生视图数。这两条只读，但几百 MB 的进程会停几秒：用户的窗口最多抓一次，作为现场留底。
- **起一扇真尺寸的窗口。** 照上面「真窗口的像素」起运行时和宿主，库用真实数据的副本。副本在内存钥匙串里取不到密钥，引导页会挡住外壳：给 `startRuntime` 一个 `endpointKey`，让它的 `get` 总返回一个假值。宿主加 `--snapshots`，写 `resize <宽> <高> 1 0`，拉到和用户的窗口一样大。后台窗口默认很小，列表只画几行，量出来偏低。
- **用可重复的操作。** 坐标点击会随布局漂移，比如点到分组标题把分组收起来了。在 worktree 的 `Main.tsx` 里，`runtime.start()` 之后临时加一段驱动：从本机一个小服务取一张会话 id 表，循环调 `runtime.selectSession(id)`，每轮结束 `fetch` 一次，让服务去量（`footprint` 加 `heap -s`）。要看的是每轮的斜率：先涨后平是缓存，一直线性涨是泄漏。
- **找脱离窗口的视图。** 用 `heap <pid> -addresses NshView` 拿到全部地址，再用 lldb 附上去（先 `@import AppKit`），在一个 Objective-C++ 表达式里挑出 `window` 和 `superview` 都为空的视图。对这些根取 `accessibilityIdentifier`（就是 `testID`），再数 `_subtreeDescription` 里有几个 `NshView`。这样一眼就能看出是哪个组件整棵留了下来。
- **二分。** 在 worktree 里每次去掉组件的一块，重编，跑一轮，看斜率还在不在。这类泄漏多半是某个长命的东西里存着一个函数，经闭包连回组件。长命的东西包括引擎自己的表、全局 Map、计时器。只数 `dispose()` 调了几次的测试，在漏的时候照样是绿的。
- **按分配者归类。** 宿主用 `MallocStackLogging=1` 起，`heap -s <pid>` 就按分配处的函数给没有类名的内存起名字：QuickJS 的堆、giallo 的反序列化、NSH 的结构各是多少，一眼分得开。`malloc_history <pid> -allBySize` 能给出每一类的调用栈，但它把字体映射、IOSurface 这些 VM 区域也算进去（有一条是 4 GB 的保留区），和 malloc 堆分开看。这个开关本身会多占约 65 MB（Performance Tool Data），不要拿开着它的数和不开的比。
- **比的是构建方式时要对齐。** 开发版的宿主加载带调试信息的 `bundle.js`，还把旁边的 `bundle.js.map` 整个读进内存；正式包加载 `nsh build --release` 编出的 `bundle.nshc`，不带 map（`dev.ts --lean` 同此）。两者在同样的操作下差 40–50 MB，比较前先确认两边用的是同一种。
- **压事件流。** 隔离运行时里加一个定时写入（`setInterval` 里调 `store.insertMessage`，写到几个指定的对话），按每秒 1 条和 10 条各跑几分钟，窗口开 `--fps`。commits 降到 0 而内存一直涨，说明引擎没在提交：NSH 要把排着的消息全部处理完才提交（ADR 0107 补记八十六）。`--fps` 里的 heap、objects、nodes 只在空闲回收时更新，引擎一直忙时这几个数停着不动，不能拿来判断。
- **后台窗口会被 App Nap。** `--background` 起的窗口安静约 30 秒后被系统降速，JS 慢 5–6 倍，定时器也变稀。量每个事件的成本时，先给测试宿主写 `defaults write <宿主可执行文件名> NSAppSleepDisabled -bool YES`，量完 `defaults delete` 掉；要看用户窗口在后台的真实表现时，就不写。
- **合入后在用户的窗口上核对。** 改动热加载进去以后，再量一次用户窗口的 footprint 和 `NshView` 个数。

## 看图

- 截图先用 `sips -Z 1300` 缩小。几张要对比的图拼成一张，一次看完。看完马上用文字记下看到了什么，后面引用这段文字，不要反复读图。
- 能用结构化读数回答的问题，就不用截图：计算样式、DOM 查询、数据库、日志、接口返回都算。截图上看到的状态，要和数据库或接口对一下。

## 结论以文件和进程为准

- 后台任务和监视器的通知可能出错。见过两种：通知里报失败的那一行，日志里根本没有；进程还在跑，通知已经报结束。下结论之前，先 `kill -0 <pid>` 看进程还在不在，再直接 grep 日志文件。
- 日志每次用新名字，或者用 `>>` 追加。两个进程都用 `>` 写同一个文件，会互相截断。
- 拿不准的地方照实说：哪些没测（WebKit、真机、Windows），哪些只在一种主题、一个半径下测过。

## 收尾

- 自己起的宿主、运行时、静态服务都停掉。按 pid 停，不按名字。
- 删掉 `stories/zz-*` 和 `scripts/zz-*`，还原 `stories/index.ts`。临时目录也删掉：副本库和日志里有对话内容。
- 合并之后，删掉 worktree 和分支。

## 踩过的坑

- zsh 里 `$HOST` 是主机名，不要拿它当变量名。
- `FORCE_COLOR=`（留空）照样会输出颜色，有的 daemon 测试会因此失败。要用 `env -u FORCE_COLOR`。
- `app/.nsh/rust/hack` 过期时，`nsh check`、`nsh build`、`nsh package` 都会失败。每个 checkout 各删一次。
- 别的会话可能同时在改这个仓库。不要 `git stash`；只暂存自己改的文件；`--amend` 之前先确认 HEAD 是自己的提交；fast-forward 之前确认对方未提交的文件和你的不重叠。
- NSH 0.9 起，无头测试按在被盖住的视图上会直接失败（`is covered: a press there reaches …`），不再落到盖住它的东西上。故事里的辅助按钮被对话框盖住时，给它绑一个键（`keymap.bind("mod+alt+shift+…", 动作, { when: "always" })`，测试里 `app.keyboard.press`）；弹出的列表、提示卡先关掉或等它消失再按。
- NSH 0.10 起，一段里的行内文字和它所在的段落连成一条，`app.texts()` 里读到的是整段；要看其中一段的样式，用 `app.spanStyle("text:…")`。
- NSH 0.10 的网页版在应用的节点后面留着一个隐藏的量字元素，装着最后量过的那段字。Playwright 的 `getByText(…).last()` 会选中它，要先 `.filter({ visible: true })`。
- NSH 0.10 起，窗口里只要显示着一个监听 `onPressOutside` 的 `Overlay`，别处的右键就只用来关它，不再弹任何菜单。常驻的浮层（比如用量小球）只在展开时监听。网页版上监听 `onCancel` 的浮层还会多占一条历史记录：手机页上自己写了记录的层（`holdLevels`）就不要再听 `onCancel`。
- NSH 0.11 起，桌面平台的无头测试里 `app.back()` 先当作按 Esc：绑了 Esc 的地方会先把它吃掉，对话框收不到。外壳一直绑着 Esc，所以自己画的浮层打开时也要绑一个（后绑的优先，见 `BottomSheet.tsx`）。同一版起，视图的 `hitSlop` 也算遮挡。
- 行内视图（`renderCustom` 画的胶囊）要能缩：根上写 `max-w-full`，里面的文字写 `min-w-0 shrink line-clamp-1`，少一样都会伸出所在的行；根上不要写左右外边距（会被多减一次，名字放得下也被截）。无头测试只量得到盒子，字画没画对要看真窗口。
- Antigravity 作为 Deskfolk 的项目会话运行时，碰到别的 Agent 的登录或设置文件、钥匙串里 Agent 和应用的条目，命令会被应用停下。上面这些验证都用不到它们。
