# 远程屏幕：单画布直绘、苹果服务端缩放与独立 Swift 硬件视频管线（video-v1）

[ADR 0056](0056-remote-screen.md) 借 macOS 屏幕共享（RFB 5900）在手机上实现免权限、可操作锁屏的远程控制；迁到 NSH 网页端后（`4b677aef`），Rust RFB 客户端把脏的 256×256 瓦片编成 32bpp BMP → Base64 → JSON 字符串再挂成上百个 `<Image>`，5K 整屏单帧搬运 ~80 MB 文本，叠加无损 ZRLE 像素量与中继 48 KiB 窗口，造成明显卡顿。此外，ADR 0056 当年否掉自抓屏的主要理由之一（ad-hoc 签名每版掉 TCC 录屏授权）已不再成立：发布包现已使用 Developer ID 签名并公证。

## 决定

### Phase 1：RFB 呈现、缩放与流控（全平台共享，同时作为 Phase 2 的回退面）

- **单 `<canvas>` 直绘取代瓦片 Base64/JSON 管线**：Rust `Screens` 新增 `take_dirty_rgba(id, max_bytes)`，以大端二进制打包脏矩形 RGBA（`[count][x,y,w,h,rgba]...`），经 `Uint8Array` 直接 `putImageData` 到挂在稳定空叶子节点 `[data-testid="screen-surface"]` 内的单张 `<canvas>` 上；双指缩放和平移只改单层 CSS `transform: translate3d(...) scale(...)`。保留 `dirty_tiles` 供无 DOM 的无头 `.ui` 测试与超限回退。
- **ZRLE 零中间分配直写**：`Framebuffer::blit_rgb` 直接把 ZRLE CPIXEL 写入 RGBA 帧缓冲，`Inflator` 块大小提到 64 KiB 并预分配容量。
- **苹果服务端缩放 `SetServerScaling`（`0x08`）取代改变 Mac 本机分辨率的「流畅」**：
  - `displays.rs` 解析布局记录 `+0x08` 缩放因子与 `+0x1c` 未缩放像素边界；UI 的 `frame` 始终维持**未缩放显示器像素**，服务端缩放只触发 `surface` 事件改画布底图尺寸、不重置用户缩放视角，由 `Session::pointer` 在发往 `screensharingd` 前线性映射到当前缩放帧缓冲 `fb.w × fb.h`。
  - macOS 握手后跳过立即请求多屏拼接整帧，按顺序等布局 → `SetDisplay` → 等布局 → `SetServerScaling` → 再要首帧，每段等待在 TS 侧均有超时兜底防死锁。
  - 守护进程侧保留 `smooth` / `display-hold` 以兼容旧手机页。
- **流控与确认**：
  - 中继通道在调用同步解码前先发 ACK，避免解码阻塞 48 KiB 窗口；**不修改**中继服务端 `bufferBytes`（64 KiB）或 `TUNNEL_WINDOW`（48 KiB），保持与未升级中继零破坏兼容。
  - `real-bot-rtc` 的 SCTP `SEND_BUFFER_LIMIT` 从 1 MiB 降到 256 KiB，让 `screensharingd` 的 `0x09` 排空估计看到真实链路速度。
  - 可选 STUN-only `coturn` 通过独立叠加文件 [`deploy/remote/compose.stun.yaml`](../../deploy/remote/compose.stun.yaml) 提供，不写入第三方公共 STUN。

### Phase 2：macOS 硬件视频管线（`video-v1`）

- **独立 Swift 兄弟程序 `real-bot-screen`**：放在现有 `apps/runtime-helper` SwiftPM 包（最低 macOS 14.0，不依赖 `RemoteCore`，无凭据权限），复用已有发布构建、最低版本检查与 Developer ID 公证签名流；跨平台 Rust `real-bot-rtc` 不引入 macOS 专有绑定，抓编崩溃也不拖垮通道。
- **采集与硬件编码**：`ScreenCaptureKit`（`showsCursor = false`，支持按 `VIEWPORT` 动态切换 `sourceRect` 实现放大时 1:1 Retina 局部原生抓取）→ `VideoToolbox` 硬件 H.264（`RealTime = true`、无 B 帧、按需关键帧、按 `ACK` 在途帧数自动丢帧与动态调码率）+ 静止 250 ms 后发送无损 PNG 补丁消除 4:2:0 彩色文字发糊 + 独立光标位置同步。
- **第二条字节流载体（直连与中继统一）**：
  - 直连在同一 WebRTC PeerConnection 上开第二个有序 DataChannel `video`（仍在单个 `m=application` 段，不改 SDP 校验，不需要 TURN）；中继走第二条低优先级隧道（`/remote/screen/video-tunnel`）。
  - `TunnelMux` 对同一条链路上的所有隧道**共享一份 48 KiB 窗口额度**，RFB（priority 0）优先于视频（priority 1），保证绝不触发中继 64 KiB 断连保护。
  - `/remote/features` 保留 `screen: "rfb-v1"`，另加 `screenVideo: "video-v1"`，新旧端任意组合向后兼容。
- **安全门禁（防绕过 Mac 密码）**：视频通道与视频隧道**严格要求同一会话的 RFB 握手先观察到来自 `screensharingd` 的 `ServerInit`**（中继走 `RfbSniffer`，直连走 `real-bot-rtc` 新增的服务端方向 `RfbGate`）。未通过 Mac 账户登录或遇到未知认证方式一律拒绝视频。
- **RFB 静默与无缝锁屏回退**：视频激活时向 macOS 发 `0x09`（`interval = u32::MAX`）关闭 RFB 推帧，防止像素帧堵塞输入；收到锁屏通知、无录屏授权、解码器 3 秒不出帧或视频通道断开时，只退场视频并立即恢复 RFB 全屏重绘，RFB 连接与输入全程不断。手机端 WebCodecs 永不调用 `flush()`，每帧绘制后必定 `frame.close()`。

## 为什么不是别的

- **为什么不在 Rust `real-bot-rtc` 里直接绑 `objc2-screen-capture-kit` / `objc2-video-toolbox`**：`apps/runtime-helper` 已有完整的 SwiftPM 构建与公证链，独立进程天然隔离崩溃与平台差异，且无需改动三平台 Rust 依赖树。
- **为什么不先做 WebRTC Video Track**：需要改 SDP 校验、为中继补 TURN、在 `webrtc-rs` 里自建带宽估计；第二条字节流让直连与中继共用一套 `video-v1` 编解码与协议，而 `real-bot-screen` 输出标准 AVCC H.264 帧，后续若需升级直连到 RTP 视频轨仍可复用编码端。
- **为什么不放大中继窗口**：中继超过 64 KiB 即 1013 断路由且控制面无能力协商，跨版本放大窗口会导致旧中继踢掉慢手机；上硬件 H.264 后中继码率自然落入 48 KiB 窗口内。
