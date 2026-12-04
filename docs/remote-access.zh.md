# 远程访问

[English](remote-access.md)

> **默认关闭，要用时再打开。** 安装的应用就能设置远控、配对设备：它把 Mac 的远控身份存在数据目录里的一个私有文件里，不进钥匙串，每台设备由触控 ID（或登录密码）批准（这样换来了什么、放弃了什么，见 [ADR 0033](adr/0033-remote-credentials-in-a-file.md)）。Windows 上做法相同，批准用 Windows Hello（[ADR 0059](adr/0059-windows-remote-access-and-screen.md)）；Linux 上批准是一个 polkit 密码框（见 [Linux 上](#linux-上)）。不配对的时候就把公网配对关着。

远程访问让手机，或者另一台电脑上的浏览器，连到你 Mac 上的 Deskfolk：看会话、回消息、处理等你的事、翻工作区、在你的终端里敲命令。没有 Deskfolk 的云。中继由你自己部署，Mac 只往外连它，中继只转发它自己解不开的密文。

## 它是怎么接起来的

- **你的 Mac** 仍然是唯一干活的地方。守护进程向中继保持一条出站的控制连接，每连上一台设备再多开一条。Mac 上不监听任何入站连接。
- **中继**是一个跑在 Caddy 后面的小 Bun 服务，放在你自己的服务器和域名上。它用 HTTPS 提供手机端页面——Deskfolk 自己的应用编成的网页，能装到主屏幕——并在 Mac 和每台设备之间转发不透明的 Noise 帧。它只存登记用的公钥，日志只记固定的事件码，解不开任何一条消息。
- **每台设备**由你在 Mac 旁配对一次。之后它和 Mac 之间走端到端的 Noise IK，中继只负责把字节送到。

单人、单台 Mac、最多 16 台已配对设备。链路断着的时候什么都不排队：Mac 睡了或者连不上，设备上会直接说连不上，不发任何东西；Mac 回来后它自己重连。

## 配对过的设备能做什么

- **会话**——会话列表、看和发消息、`@` 点名、Stop，回答批准卡和提问。等你的事标在会话上，和 Mac 上一样。安卓手机上长按消息弹出它的菜单，「复制内容」复制整条；「选择文本」把这条消息的文字单独放一页，在那里像手机上别处一样长按选字，复制其中一段；按返回键回到会话（iPhone 的 Safari 长按不弹菜单）。平板和更宽的窗口里列表仍是一栏，它顶上一行的右端有个按钮（⌘B 也行）能把列表收成 64px 的头像窄栏——同样的会话、同样的角标，底部是工作区 / 工具 / 设置；窄栏顶上的按钮再点一下就展开。680px 及以下列表本身是一次一屏，没有东西可收。
- **工作区**——在 Mac 上逐级浏览目录，打开或下载任意大小的文件。打开的每个文件都能下载：手机上在预览顶栏右端，宽屏在文件上方那排按钮里，流程图上在文件卡片头部。预览不了的文件（比如字幕、压缩包）会写明不支持预览，下载按钮放在正中。图片先到缩小的副本，原图点一下就有。下载文件点一下就下，手机上也一样，不管取回要多久。放大的图片（会话里、工作区里都一样）右上角能下载原图：手机上打开系统分享面板，选「存储图像」存进相册。从手机发出去的图片、视频、音频和 PDF，在页面刷新前直接用手机上的那份打开，不再经中继读回来。音视频边加载边播放。安卓手机上在文件树里长按文件或文件夹，可以把它移到 Mac 的废纸篓（iPhone 的 Safari 长按不弹菜单）：会先问你，Mac 上的 Finder 还能放回。
- **你的终端**——看守护进程持有的 shell 并往里敲，底部两排键补上 Esc、Tab、Ctrl、方向键和粘贴。手指上下滑动可以翻看输出历史，Claude Code、vim、less 这类全屏程序里也行。
- **专门的「文件投送」会话**——发到那里的文件复制进工作区 `inbox/`，文字留作给自己的备注，都不叫醒任何 Bot，并记录来源设备与各设备独立未读。顶栏可在「会话」和「归类」（全部 / 图片 / 文件 / 链接 / 文字，支持搜索、按来源设备筛选、批量复制与交给 Bot）间原地切换，桌面端还可一键将归类拆到右侧旁窗；手机端附件支持分别选「照片与视频」或任意「文件」（单次上限 100 MB）。文件按约 0.9 MB/s 上传，留在中继的共用限流以内，一段 20 MB 的视频大约 23 秒。上传时发送按钮转一圈进度，每个附件写着传了多少；没发出去的附件会留在作曲栏里。
- **可选的 Mac 屏幕**——在手机上看到并操作这台 Mac 的屏幕，锁屏时也能输密码解锁。画面来自 macOS 自带的「屏幕共享」（Windows 和 Linux 上来自你装的、或自己启动的 VNC 服务），默认关，要在 Mac 上打开（见下文）。
- **可选的 Web Push**——由 Mac 发出的泛化提醒「Deskfolk 有待处理事项」。点开只是重连并回到会话列表，绝不批准任何东西。
- **维护**——状态、脱敏诊断、排空后重启运行时。这些操作和吊销其它设备都需要在本设备上做 WebAuthn 用户验证（面容 ID、触控 ID 或密码），没有点一下确认的替代；普通聊天不需要它。

改工作区目录、让 Mac 连哪个中继、批准新设备，仍然要人在 Mac 旁。

## 开始之前

- 一台你能控制的 Linux 服务器：装好 Docker Compose（还要 git 和 openssl，一般都自带），80 和 443 端口空着，有一个指向它的域名（下文用 `relay.example.com`）。
- Mac 上的 Deskfolk：安装的应用，或者源码检出（满足[从源码启动](../README.zh.md)的要求，`bun` 在 PATH 上）。
- 一部浏览器够新的手机。要用 Web Push 的话，iOS 需要 16.4 以上，并把页面添加到主屏幕。

## 1. 部署中继

下面几步都以 root 在服务器上执行（不是 root 就先 `sudo -i`）。

**取代码、建数据目录、生成一次性 bootstrap 令牌。**令牌让你的 Mac、也只有你的 Mac 能在这个中继上登记，所以直接写进检出目录之外的私有文件；别打印出来，别贴进聊天，也别放在命令行参数里。中继容器以 UID 1000 运行，两个数据目录和令牌文件都要归它，权限 0700 / 0600；数据目录最好放在限额 1 GiB 的文件系统上。

```sh
git clone https://github.com/Blackman99/deskfolk.git && cd deskfolk
install -d -m 0700 /srv/deskfolk-relay
install -d -m 0700 -o 1000 -g 1000 /srv/deskfolk-relay/state /srv/deskfolk-relay/caddy
(umask 077 && openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > /srv/deskfolk-relay/bootstrap)
chown 1000:1000 /srv/deskfolk-relay/bootstrap
```

令牌文件不归 UID 1000 时中继读不到它，一启动就退出（日志里只有 `startup_failed`），Caddy 等不到它健康也起不来。

**写一份私有 env 文件**，同样放在检出目录之外。先把域名、邮箱换成你的，`RELAY_ID` 起一个自己认得的名字，再执行：

```sh
cat > /srv/deskfolk-relay/remote.env <<'EOF'
RELAY_ID=my-relay
RELAY_DOMAIN=relay.example.com
ACME_EMAIL=you@example.com
RELAY_STATE_DIR=/srv/deskfolk-relay/state
CADDY_DATA_DIR=/srv/deskfolk-relay/caddy
RELAY_BOOTSTRAP_FILE=/srv/deskfolk-relay/bootstrap
RELAY_ENABLED=1
RELAY_PAIRING_ENABLED=1
REMOTE_BIND_IP=0.0.0.0
EOF
```

`RELAY_ENABLED` 和 `RELAY_PAIRING_ENABLED` 默认都关：没有前者中继什么都不放进来，bootstrap 和配对还要后者。不设 `REMOTE_BIND_IP` 时 Caddy 只在 `127.0.0.1` 上发布 80/443；把它开到公网，正是那几道还没通过的安全门要管的一步，想清楚再开。

**在检出目录里构建、启动、自检**（第一次构建要几分钟）：

```sh
docker compose --env-file /srv/deskfolk-relay/remote.env -f deploy/remote/compose.yaml config --quiet
docker compose --env-file /srv/deskfolk-relay/remote.env -f deploy/remote/compose.yaml up -d --build
sh deploy/remote/check-health.sh /srv/deskfolk-relay/remote.env
```

Caddy 会为你的域名申请证书。现在打开 `https://relay.example.com`，应该能看到配对页。

不用 Docker 也行：同一个中继可以用 `bun apps/relay/dist/main.js` 跑（先 `pnpm --filter @real-bot/relay build`，Bun 1.4.2），环境变量不变；前面放任何一个逐条复刻 [`deploy/remote/Caddyfile`](../deploy/remote/Caddyfile) 的 TLS 代理，由它提供 `bun apps/desktop-nsh/scripts/phone-package.ts --build` 的产物（`apps/desktop-nsh/build/phone/Deskfolk`；需要带 `wasm32-unknown-unknown` 目标的 Rust、clang 和 `llvm-ar`）。页面的 Content-Security-Policy 用 `node deploy/remote/csp.mjs <产物>/index.html <头文件>` 生成：它必须允许 `'wasm-unsafe-eval'`，这个命令生成的就有，否则页面白屏。按内容命名的文件（`name.<10 位十六进制>.ext`、`browser.<10 位十六进制>/…`）永久缓存，页面本身、`_app/version.json` 和 `sw.js` 不缓存；缺失的按内容命名的文件回 404，不回页面。先传新文件再换页面，打开着的页面就不会指向还没到的文件。

全部变量、限额和恢复规则见[自托管部署](deploy-remote.md)。

## 2. 让 Mac 连上中继

在应用里打开 **设置 → 远程控制**。这台 Mac 还没登记时，卡片会要三样东西（卡片上「还没有中继？」一栏折叠着第 1 步的这些命令，可以直接复制）：

- **中继地址**——`https://relay.example.com`，第 1 步里的域名。
- **中继 ID**——env 文件里的 `RELAY_ID`。
- **一次性 bootstrap 令牌**——bootstrap 文件的内容。把文件拷到 Mac 上（权限 0600）再从里面粘，别经过聊天或备忘录。

点 **接入中继**。中继随即消耗掉这个令牌，不能再用第二次。被拒或输错的令牌不会在 Mac 上留下任何东西，改好再试就行（令牌已经用掉的话要换一个新的，见 [bootstrap 恢复](deploy-remote.md#environment-and-bootstrap-recovery)）。之后把两台机器上的 bootstrap 文件清空。卡片这时显示 **远控在线**。

Mac 的远控身份存在守护进程数据目录（`~/Library/Application Support/real-bot`；Windows 上是 `%LOCALAPPDATA%\real-bot`）的 `dev-remote/credentials.json` 里，权限 0600，第一次接入时生成。以你的用户身份运行的程序都能读它，和这个目录里别的东西一样。名字是只有源码态用它时起的；安装的应用和源码态共用这个目录，所以从源码登记过的 Mac 到了应用里，身份和已配对的设备都还在。

**从源码运行**时带开发开关启动：`REAL_BOT_DEV_REMOTE=1 pnpm dev`。它用同一个文件，并顶替触控 ID 的确认框：设置卡片不弹框就批准，命令行也一样，命令行还能登记这台 Mac：

```sh
bun apps/daemon/scripts/dev-remote.ts init --origin https://relay.example.com --relay-id my-relay --bootstrap-file ~/deskfolk-bootstrap
bun apps/daemon/scripts/dev-remote.ts status
```

`init` 从文件读令牌——从不走命令行参数——并打印这台 Mac 的主机 id。

## 3. 配对手机

1. 在 Mac 上 **设置 → 远程控制** 里点 **配对新设备**。卡片上出现一段以 `rb1` 开头的一次性配对内容和这台 Mac 的签名指纹，十分钟后失效。（`bun apps/daemon/scripts/dev-remote.ts pair` 会打印同一段内容并放进剪贴板。）
2. 把它送到手机上——通用剪贴板、隔空投送，或者一条用完就删的备忘录。它带着一次性密钥，别写进聊天和日志。
3. 在手机上打开 `https://relay.example.com`，把它粘进 **配对内容**。页面会显示中继地址和 Mac 的指纹：和 Mac 上的对一下，一致再点 **提交并等待 Mac 确认**。配对内容只在提供这个页面的那个中继上有效，粘进来的东西没法把手机指到别处。
4. Mac 上显示这台设备的名字和它的指纹。和手机上的对一下，再点 **批准这台设备**，然后过触控 ID（或输入登录密码）；确认框上写着设备名和完整指纹。关掉确认框不会配对任何东西，批准按钮也还在。（源码态由顶替者直接批准，不弹框。）Windows 上弹的是 Windows Hello——人脸、指纹或 PIN，要先在 Windows 设置 → 账户 → 登录选项 里设好；没设时卡片会写明，批准按钮也还在。
5. 手机进入会话列表。把页面添加到主屏幕，以后像应用一样打开。
6. 需要维护操作的话，在手机上 **设置 → 远程控制** 里点 **登记本设备用户验证**。
7. 把配对关回去：在服务器的检出目录里执行下面两行。已配对的设备照常能用；要配下一台时把它改回 `1`，再 `up -d` 一次。

   ```sh
   sed -i 's/^RELAY_PAIRING_ENABLED=1$/RELAY_PAIRING_ENABLED=0/' /srv/deskfolk-relay/remote.env
   docker compose --env-file /srv/deskfolk-relay/remote.env -f deploy/remote/compose.yaml up -d
   ```

要去掉一台设备，在 Mac 的「已连接设备」列表里点 **移除设备**，同样过一次确认框。中继立刻忘掉它的公钥，它的链路随即断开。

## Web Push（可选）

提醒由 Mac 自己发出，直接发到手机浏览器的推送服务（Apple、Google 或 Mozilla）；中继从不代发。消息里只说有事待处理，点开只回到会话列表。

- **联系方式：**推送服务要求一个运营方联系方式，Mac 上没配之前推送一直暂停（`push_contact_required`）。通过 Mac 的本机接口配置：先 `GET /v1/notifications/push-config` 拿到当前 revision，再对同一路径 `PATCH` `{"contact_uri": "mailto:you@example.com", "if_revision": <revision>}`。
- **代理：**Mac 要经代理上网的话，启动时带上 `HTTPS_PROXY`，例如 `HTTPS_PROXY=http://127.0.0.1:7890 REAL_BOT_DEV_REMOTE=1 pnpm dev`。只在系统设置里配代理，守护进程是拿不到的。详见 [Web Push 代理](deploy-remote.md#web-push-proxy)。
- **手机上：**在 **设置 → 远程控制** 里打开 **待办推送**，再发一条测试。结果会分清已入队、推送服务已接受、首次超时已安排重试；手机上最终弹不弹，取决于浏览器和系统。

## Gotify 推送（可选，适合无 Google 推送的安卓手机）

在无法使用 Google FCM 的安卓手机上，可以在中继同一台服务器上再起一个 Gotify 服务，由 Mac 的守护进程把详细通知（Bot 名称、等待批准/提问状态或回复摘要）推到你自己的 Gotify 服务器；手机装 Gotify 安卓客户端接收，点开通知直接跳转到对应的对话（`https://<中继域名>/?s=<会话ID>`）。

1. **在 DNS 增加一个子域名**（例如 `gotify.example.com`）指向同一台中继服务器。
2. **在服务器上准备目录并在 `remote.env` 增加三行：**

   ```sh
   install -d -m 0700 -o 1000 -g 1000 /srv/deskfolk-relay/gotify
   cat >> /srv/deskfolk-relay/remote.env <<'EOF'
   GOTIFY_DOMAIN=gotify.example.com
   GOTIFY_DATA_DIR=/srv/deskfolk-relay/gotify
   GOTIFY_ADMIN_PASSWORD=请换成强密码
   EOF
   ```

3. **带上 `compose.gotify.yaml` 启动：**

   ```sh
   docker compose --env-file /srv/deskfolk-relay/remote.env \
     -f deploy/remote/compose.yaml -f deploy/remote/compose.gotify.yaml up -d --build
   ```

   Caddy 会为 `GOTIFY_DOMAIN` 自动申请证书并反代到 Gotify（注册默认关闭）。
4. **在 Gotify 创建应用并拿到令牌：**打开 `https://gotify.example.com`，用 `admin` 和你设的密码登录，进入 **Apps → Create Application**（例如命名为 `Deskfolk`），复制生成的 App Token。
5. **在电脑上的 Deskfolk 配置：**打开 **设置 → 通知 → Gotify 推送**，打开开关，填入 `https://gotify.example.com` 和 App Token，保存后点 **发送测试通知**。令牌存在本机系统钥匙串中，不写入数据库。
6. **在手机上安装 Gotify 客户端：**登录 `https://gotify.example.com`，并在系统设置中为 Gotify 关闭省电优化、允许后台运行。

## Mac 屏幕（可选）

手机上「工具 → Mac 屏幕」直接显示并操作这台 Mac 的屏幕：系统弹窗、钥匙串确认、浏览器里的页面、锁屏，都不用再回到 Mac 前。画面和输入来自 macOS 自带的「屏幕共享」，Deskfolk 不要录屏或辅助功能权限。

- **在 Mac 上打开两样：**系统设置 → 通用 → 共享 → **屏幕共享**（可以只允许你自己的账户）；Deskfolk 的 **设置 → 远程控制** 里打开 **允许看和操作这台 Mac 的屏幕**。卡片上写着屏幕共享此刻开没开，也写着现在谁连着、能当场断开。
- **在手机上：**第一次连接输入这台 Mac 的账户名和登录密码——这是屏幕共享自己要的，端到端加密后才离开手机。连上之后记在这台手机上，下次自动登录（不想记就在登录表单里取消「记住」）；屏幕共享拒绝时会忘掉，再问你一次。
- **直连还是经中继：**同一个 Wi-Fi，或两边都有 IPv6 时，手机直连 Mac，画面不经过中继；连不上就自动经中继，页面顶栏会写明。经中继时画面受中继带宽限制，会慢一些。手机走蜂窝网络时想直连，可以在中继服务器上另跑一个 STUN 服务（例如 coturn，只开 UDP 3478），再把 `stun:relay.example.com:3478` 填进 Mac 设置里的 **STUN / TURN 服务器**。不填就不用任何第三方服务器。
- **操作：**点按画面就是在那里点一下，双指点按右键，双指拖动滚动，捏合放大手机上的画面。顶栏「触摸板」切成触摸板模式：手指在整块屏幕上滑动，移动画面上的指针，点按在指针处单击，按住不动再滑动是拖拽，点小目标、拖窗口、选文字都不用先放大；这个选择记在手机上。顶栏「流畅」让 Mac 连着时临时降低分辨率，切窗口快得多（窗口不会被挤小，Mac 本机屏幕这期间发虚），断开后恢复。
- **几块显示器：**Mac 接了几块显示器时，默认只显示主屏，铺满手机宽度。点顶栏的「主屏 ▾」换到别的屏（列表写着它在主屏哪一侧、多大），或者选「全部屏幕」拼在一起看（每块都会变小）；这个选择记在手机上。换屏用的是屏幕共享自己的选屏，Mac 本机的显示器不受影响。「流畅」只降主屏的分辨率。
- **有的屏点不到时，调一下排列：**macOS 的屏幕共享给远程指针划范围时有个 bug，它拿 MacBook 内建屏的右下角当整个桌面的右下角，在内建屏右边或下边的屏幕，手机上点不到（点击会落到边界上，常常是另一块屏）。在 系统设置 → 显示器 → 排列 里把内建屏放到最右下，比如放在主屏右边、底边和主屏对齐，几块屏就都能点了。
- **限制：**合盖又没接外接显示器、Mac 睡着、重启后还没人登录时连不上。

### Windows 上

Windows 没有自带的屏幕共享，画面和输入来自你装的 VNC 服务；Deskfolk 连它在 `127.0.0.1:5900`，和在 Mac 上连屏幕共享一模一样。手机上这一页叫 **电脑屏幕**。

- **装 [TightVNC](https://www.tightvnc.com/download.php)**，选 TightVNC Server，并注册成系统服务：服务以 SYSTEM 运行，锁屏、登录界面和 UAC 弹窗才看得到、点得了。
- **在服务的配置里设一个主密码。**手机上要输的是这个密码，不是 Windows 账户密码；VNC 只认前 8 位。
- **在 Access Control 里勾上「Allow loopback connections」**（TightVNC 默认不勾，不勾时卡片一直说没找到 VNC 服务），**再勾「Loopback connections only」**，5900 端口就只对本机开放。
- 在 Deskfolk 的 **设置 → 远程控制** 里打开 **允许看和操作这台电脑的屏幕**。没有 VNC 服务应答时，卡片上列着这几步，按钮直接打开下载页。
- 按键行是 Ctrl、Alt、Win、⇧，**Ctrl+Alt+Del** 在顶栏上。没有「流畅」模式：TightVNC 发的是 JPEG，本来就小。有手机连着时电脑的显示器和睡眠计时会被按住，和 Mac 上一样。
- 第一次直连时 Windows 防火墙可能会问要不要允许 `real-bot-rtc.exe` 通信，允许专用网络就够；拒绝了只是画面改走中继。

### Linux 上

Linux 也没有自带的屏幕共享，画面和输入来自你自己启动的 VNC 服务；Deskfolk 连它在 `127.0.0.1:5900`，和 Windows 上一样。手机上这一页叫 **电脑屏幕**。用哪个服务取决于你登录的会话：

- **X11 会话：**装 `x11vnc`，先运行一次 `x11vnc -storepasswd` 设密码，再让这条命令在会话里一直跑着：`x11vnc -localhost -rfbport 5900 -rfbauth ~/.vnc/passwd -forever -shared`。`-localhost` 让 5900 端口只对本机开放。
- **wlroots 桌面（Sway、Hyprland）：**用 `wayvnc`，监听 `127.0.0.1:5900`。要用密码登录，得按它的文档在配置里开 `enable_auth` 和 `relax_encryption`。
- **较新的发行版**可能还带 TigerVNC 的 `w0vncserver`。
- **GNOME 的 Wayland 会话**没有能用的 VNC 服务：登录时选「Ubuntu on Xorg」（或你发行版的 Xorg 会话），再用 `x11vnc`。
- 在 Deskfolk 的 **设置 → 远程控制** 里打开 **允许看和操作这台电脑的屏幕**。没有 VNC 服务应答时，卡片会列出这些步骤。
- 手机上要输的是 VNC 服务的密码，不是 Linux 登录密码。按键行是 Ctrl、Alt、Super、Shift；没有 **Ctrl+Alt+Del**，也没有 **流畅** 模式。手机连着的时候，屏保和休眠会被挡住（通过桌面的屏保服务和 logind）。
- **批准设备**会弹 polkit 密码框。它需要会话里跑着 polkit 认证代理（完整的桌面都有），以及 .deb 装上的策略文件；AppImage 这一份在手动放好策略文件之前问不了密码（见 [Linux 预览版](linux.zh.md#远程访问和远程屏幕)），卡片会写明。
- 这些都还没在真的 Linux 桌面上试过：从应用里把一部手机完整配对下来、远程屏幕，都只是做好了。

## 不对劲的时候

- **远控已断开 / 执行主机不可达**——Mac 睡了、Deskfolk 没在跑，或者中继挂了。手机会自己退避重连，一回到前台也会马上再试。Mac 刚断网或换了网络时，等一两分钟：Mac 每 15 秒向中继问一次，连不上会自己重连；但换到另一个网络后，中继可能要先占着旧连接一分钟左右。
- **远控信任不匹配**——Mac 上存的远控身份和它的信任记录对不上了，比如恢复过数据目录，或删掉了 `dev-remote/credentials.json`。别为了绕过它去清中继的数据库：那是[自托管部署](deploy-remote.md#environment-and-bootstrap-recovery)里丢失主机密钥的恢复流程，所有设备都要重新配对。
- **「配对窗口已过期」**——在 Mac 上重新开一个；每段配对内容只管十分钟、只能用一次。
- **「这个窗口打开时运行时已经在跑」**——窗口只能管它自己启动的运行时的远控设置，比如窗口崩溃重开后就管不到。退出 Deskfolk 再打开。
- **重新构建后页面白屏**——CSP 头和它哈希的那次构建没有一起发布。
- **「Mac 上的屏幕共享没开」/「这台 Mac 没有允许远程屏幕」**——按页面上写的去 Mac 上打开那一项，然后点「重新连接」。账户名或密码被拒时，确认那个账户在屏幕共享的允许名单里。
- **「电脑上没找到 VNC 服务」**（Windows）——TightVNC 服务没在跑，或者它拒绝本机回环连接：在它的 Access Control 里勾上「Allow loopback connections」。
- **「电脑上没找到 VNC 服务」**（Linux）——你登录的会话里没有程序在听 `127.0.0.1:5900`：按上面的步骤启动 `x11vnc` 或 `wayvnc`，并确认它没绑到别的端口。
- **「弹不出密码框：这个桌面没有在跑 polkit 认证代理」**——启动你桌面自带的那个（精简的窗口管理器可能不会启动它），再批准一次。
- **「这份 Deskfolk 没法向你要密码」**——缺 polkit 策略文件：装 .deb，或按 [Linux 指南](linux.zh.md#远程访问和远程屏幕)装上策略文件。
- **「这台电脑还没设 Windows Hello」**——在 Windows 设置 → 账户 → 登录选项 里设一个 PIN，再批准一次。

协议、密码学细节和还没通过的门：[远控协议](remote-protocol.md)。
