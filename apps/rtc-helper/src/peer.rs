//! Answers the phone's offer and, once its one `rfb` data channel opens, carries bytes between
//! that channel and the local Screen Sharing socket until either side goes away.

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use bytes::BytesMut;
use rtc::ice::mdns::MulticastDnsMode;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceGatheringState, RTCIceServer, RTCPeerConnectionState, RTCSessionDescription,
    SettingEngineBuilder,
};

use crate::output::Output;
use crate::protocol::Offer;
use crate::rfb_gate::RfbGate;

/// The primary RFB channel the phone opens.
pub const CHANNEL_LABEL: &str = "rfb";
/// Optional secondary channel for macOS `video-v1` hardware H.264 frames (gated on RFB sign-in).
pub const VIDEO_CHANNEL_LABEL: &str = "video";
/// One read from the Screen Sharing socket per channel message. Under the 16 KiB a browser is
/// sure to accept in one message.
const CHUNK: usize = 16 * 1024;
/// Bytes handed to SCTP and not yet acknowledged before `send` waits — which stops the socket
/// reads, which lets TCP push back on screensharingd so its AutoFrameBufferUpdate drain estimator
/// sees real link speed instead of building a multi-second queue.
const SEND_BUFFER_LIMIT: usize = 256 * 1024;
/// How often the daemon hears how much has gone through.
const STATS_EVERY: Duration = Duration::from_secs(2);

pub struct Options {
    pub udp_addrs: Vec<String>,
    pub include_loopback: bool,
    pub target: SocketAddr,
    pub gather_timeout: Duration,
    #[cfg(target_os = "macos")]
    pub screen_helper: Option<std::path::PathBuf>,
}

impl Options {
    /// Every interface of both families, so a phone on the same Wi-Fi or with IPv6 can reach the
    /// Mac directly; the server-reflexive candidates come from the Mac's own STUN settings.
    pub fn production(target: SocketAddr) -> Self {
        Self {
            udp_addrs: vec!["0.0.0.0:0".into(), "[::]:0".into()],
            include_loopback: false,
            target,
            gather_timeout: Duration::from_millis(900),
            #[cfg(target_os = "macos")]
            screen_helper: None,
        }
    }
}

pub struct Peer {
    connection: Box<dyn PeerConnection>,
    pub answer: String,
    done: mpsc::Receiver<()>,
}

impl Peer {
    /// Resolves when the connection failed or closed, or the channel or the socket ended.
    pub async fn finished(&mut self) {
        let _ = self.done.recv().await;
    }

    pub async fn close(self) {
        let _ = self.connection.close().await;
    }
}

struct Handler {
    gathered: mpsc::Sender<()>,
    done: mpsc::Sender<()>,
    rfb_claimed: AtomicBool,
    video_claimed: Arc<AtomicBool>,
    rfb_authenticated: Arc<AtomicBool>,
    target: SocketAddr,
    #[cfg(target_os = "macos")]
    screen_helper: Option<std::path::PathBuf>,
    output: Output,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gathered.try_send(());
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        self.output.state(&state.to_string()).await;
        if matches!(
            state,
            RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed
        ) {
            let _ = self.done.try_send(());
        }
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        // Spawned, never awaited here: the driver that called us is what moves the channel along.
        let label = channel.label().await.ok().unwrap_or_default();
        if label == CHANNEL_LABEL {
            if self.rfb_claimed.swap(true, Ordering::SeqCst) {
                tokio::spawn(async move {
                    let _ = channel.close().await;
                });
                return;
            }
            tokio::spawn(bridge(
                channel,
                self.target,
                self.done.clone(),
                self.output.clone(),
                self.rfb_authenticated.clone(),
            ));
            return;
        }
        if label == VIDEO_CHANNEL_LABEL {
            #[cfg(target_os = "macos")]
            {
                if !self.rfb_authenticated.load(Ordering::SeqCst)
                    || self.video_claimed.swap(true, Ordering::SeqCst)
                {
                    tokio::spawn(async move {
                        let _ = channel.close().await;
                    });
                    return;
                }
                let video_claimed = self.video_claimed.clone();
                let screen_helper = self.screen_helper.clone();
                tokio::spawn(async move {
                    bridge_video(channel, video_claimed, screen_helper).await;
                });
                return;
            }
        }
        tokio::spawn(async move {
            let _ = channel.close().await;
        });
    }
}

pub async fn answer(offer: Offer, options: Options, output: Output) -> Result<Peer, String> {
    let (gathered_tx, mut gathered_rx) = mpsc::channel(1);
    let (done_tx, done_rx) = mpsc::channel(4);
    let ice_servers = offer
        .ice_servers
        .into_iter()
        .map(|server| RTCIceServer {
            urls: server.urls,
            username: server.username,
            credential: server.credential,
        })
        .collect();
    // Android Chrome names its LAN candidates `<uuid>.local`; querying those is what makes a
    // same-Wi-Fi connection possible without any STUN at all. Never announce our own that way.
    let settings = SettingEngineBuilder::new()
        .with_multicast_dns_mode(MulticastDnsMode::QueryOnly)
        .with_multicast_dns_timeout(Some(Duration::from_secs(3)))
        .with_include_loopback_candidate(options.include_loopback)
        .build();
    let connection = PeerConnectionBuilder::new()
        .with_configuration(
            RTCConfigurationBuilder::new()
                .with_ice_servers(ice_servers)
                .build(),
        )
        .with_setting_engine(settings)
        .with_handler(Arc::new(Handler {
            gathered: gathered_tx,
            done: done_tx,
            rfb_claimed: AtomicBool::new(false),
            video_claimed: Arc::new(AtomicBool::new(false)),
            rfb_authenticated: Arc::new(AtomicBool::new(false)),
            target: options.target,
            #[cfg(target_os = "macos")]
            screen_helper: options.screen_helper,
            output,
        }))
        .with_udp_addrs(options.udp_addrs)
        .with_data_channel_send_buffer_limit(SEND_BUFFER_LIMIT)
        .build()
        .await
        .map_err(|error| error.to_string())?;
    let connection: Box<dyn PeerConnection> = Box::new(connection);
    let offer = RTCSessionDescription::offer(offer.sdp).map_err(|error| error.to_string())?;
    connection
        .set_remote_description(offer)
        .await
        .map_err(|error| error.to_string())?;
    let answer = connection
        .create_answer(None)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .set_local_description(answer)
        .await
        .map_err(|error| error.to_string())?;
    // Non-trickle: the answer goes back in one reply, with whatever was gathered by the deadline.
    let _ = tokio::time::timeout(options.gather_timeout, gathered_rx.recv()).await;
    let answer = connection
        .local_description()
        .await
        .ok_or("no local description")?
        .sdp;
    Ok(Peer {
        connection,
        answer,
        done: done_rx,
    })
}

async fn bridge(
    channel: Arc<dyn DataChannel>,
    target: SocketAddr,
    done: mpsc::Sender<()>,
    output: Output,
    rfb_authenticated: Arc<AtomicBool>,
) {
    let finish = |done: &mpsc::Sender<()>| {
        let _ = done.try_send(());
    };
    if channel.label().await.ok().as_deref() != Some(CHANNEL_LABEL) {
        let _ = channel.close().await;
        return;
    }
    loop {
        match channel.poll().await {
            Some(DataChannelEvent::OnOpen) => break,
            Some(DataChannelEvent::OnClose) | None => return finish(&done),
            _ => {}
        }
    }
    let stream = match TcpStream::connect(target).await {
        Ok(stream) => stream,
        Err(error) => {
            output
                .error("screen_sharing_unreachable", error.to_string())
                .await;
            let _ = channel.close().await;
            return finish(&done);
        }
    };
    let _ = stream.set_nodelay(true);
    output.state("open").await;
    let (mut socket_in, mut socket_out) = stream.into_split();
    let sender = channel.clone();
    let channel_for_mac = channel.clone();
    let sent = Arc::new(AtomicU64::new(0));
    let received = Arc::new(AtomicU64::new(0));
    let gate = Arc::new(std::sync::Mutex::new(RfbGate::new()));
    let gate_in = gate.clone();
    let auth_in = rfb_authenticated.clone();
    let sent_count = sent.clone();
    let to_phone = async move {
        let mut buf = vec![0u8; CHUNK];
        loop {
            match socket_in.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if !auth_in.load(Ordering::Relaxed) {
                        if let Ok(mut g) = gate_in.lock() {
                            g.from_server(&buf[..n]);
                            if g.is_authenticated() {
                                auth_in.store(true, Ordering::SeqCst);
                            }
                        }
                    }
                    if sender.send(BytesMut::from(&buf[..n])).await.is_err() {
                        break;
                    }
                    sent_count.fetch_add(n as u64, Ordering::Relaxed);
                }
            }
        }
    };
    let received_count = received.clone();
    let gate_out = gate.clone();
    let auth_out = rfb_authenticated.clone();
    let to_mac = async move {
        while let Some(event) = channel_for_mac.poll().await {
            match event {
                DataChannelEvent::OnMessage(message) => {
                    if !auth_out.load(Ordering::Relaxed) {
                        if let Ok(mut g) = gate_out.lock() {
                            g.from_client(&message.data);
                            if g.is_authenticated() {
                                auth_out.store(true, Ordering::SeqCst);
                            }
                        }
                    }
                    if socket_out.write_all(&message.data).await.is_err() {
                        break;
                    }
                    received_count.fetch_add(message.data.len() as u64, Ordering::Relaxed);
                }
                DataChannelEvent::OnClose => break,
                _ => {}
            }
        }
    };
    // What has gone through, for the window's settings card while the session lasts.
    let report = async {
        let mut tick = tokio::time::interval(STATS_EVERY);
        loop {
            tick.tick().await;
            output
                .stats(
                    sent.load(Ordering::Relaxed),
                    received.load(Ordering::Relaxed),
                )
                .await;
        }
    };
    tokio::select! {
        _ = to_phone => {}
        _ = to_mac => {}
        _ = report => {}
    }
    let _ = channel.close().await;
    finish(&done);
}

#[cfg(target_os = "macos")]
fn sibling_screen_helper() -> Option<std::path::PathBuf> {
    #[cfg(debug_assertions)]
    if let Ok(path) = std::env::var("REAL_BOT_SCREEN_HELPER") {
        let p = std::path::PathBuf::from(path);
        if p.exists() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("real-bot-screen");
            if sibling.exists() {
                return Some(sibling);
            }
        }
    }
    #[cfg(debug_assertions)]
    {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../runtime-helper/.build");
        for rel in [
            "release/real-bot-screen",
            "debug/real-bot-screen",
            "out/Products/Release/real-bot-screen",
            "out/Products/Debug/real-bot-screen",
        ] {
            let p = root.join(rel);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

/// Bridges the secondary `video` data channel to the sibling `real-bot-screen` Swift process.
/// Ending this bridge kills the capture helper and closes only the `video` channel, leaving the
/// peer connection and RFB channel alive for seamless fallback.
#[cfg(target_os = "macos")]
async fn bridge_video(
    channel: Arc<dyn DataChannel>,
    video_claimed: Arc<AtomicBool>,
    screen_helper: Option<std::path::PathBuf>,
) {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    struct ReleaseClaim(Arc<AtomicBool>);
    impl Drop for ReleaseClaim {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let claim_guard = ReleaseClaim(video_claimed);

    loop {
        match channel.poll().await {
            Some(DataChannelEvent::OnOpen) => break,
            Some(DataChannelEvent::OnClose) | None => return,
            _ => {}
        }
    }
    let Some(helper_path) = screen_helper.or_else(sibling_screen_helper) else {
        let _ = channel.close().await;
        return;
    };
    let Ok(mut child) = Command::new(&helper_path)
        .args(["--mode", "direct"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        let _ = channel.close().await;
        return;
    };
    let Some(mut child_stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = channel.close().await;
        return;
    };
    let Some(mut child_stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = channel.close().await;
        return;
    };

    let (out_tx, mut out_rx) = mpsc::channel::<BytesMut>(32);
    let (in_tx, mut in_rx) = mpsc::channel::<Vec<u8>>(32);

    std::thread::spawn(move || {
        let mut buf = vec![0u8; CHUNK];
        loop {
            match child_stdout.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if out_tx.blocking_send(BytesMut::from(&buf[..n])).is_err() {
                        break;
                    }
                }
            }
        }
    });
    std::thread::spawn(move || {
        while let Some(chunk) = in_rx.blocking_recv() {
            if child_stdin.write_all(&chunk).is_err() || child_stdin.flush().is_err() {
                break;
            }
        }
    });

    let sender = channel.clone();
    let to_phone = async move {
        while let Some(chunk) = out_rx.recv().await {
            if sender.send(chunk).await.is_err() {
                break;
            }
        }
    };
    let to_helper = async move {
        while let Some(event) = channel.poll().await {
            match event {
                DataChannelEvent::OnMessage(message) => {
                    if in_tx.send(message.data.to_vec()).await.is_err() {
                        break;
                    }
                }
                DataChannelEvent::OnClose => break,
                _ => {}
            }
        }
    };

    tokio::select! {
        _ = to_phone => {}
        _ = to_helper => {}
    }
    let _ = child.kill();
    // Release the claim right after killing the helper so an immediate H.264 fallback retry
    // from the phone is never rejected while we reap the exited child.
    drop(claim_guard);
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use webrtc::data_channel::DataChannelEvent;

    struct Gathered(mpsc::Sender<()>);

    #[async_trait::async_trait]
    impl PeerConnectionEventHandler for Gathered {
        async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
            if state == RTCIceGatheringState::Complete {
                let _ = self.0.try_send(());
            }
        }
    }

    /// A phone's side in process: offers one `rfb` channel, and the helper's answer carries it to
    /// a local socket that greets like Screen Sharing and echoes what it is sent.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn bridges_the_rfb_channel_to_the_local_socket_both_ways() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            socket.write_all(b"RFB 003.889\n").await.unwrap();
            let mut buf = [0u8; 64];
            let n = socket.read(&mut buf).await.unwrap();
            socket.write_all(&buf[..n]).await.unwrap();
            tokio::time::sleep(Duration::from_secs(10)).await;
        });

        let (gathered_tx, mut gathered_rx) = mpsc::channel(1);
        let settings = SettingEngineBuilder::new()
            .with_include_loopback_candidate(true)
            .build();
        let phone = PeerConnectionBuilder::new()
            .with_configuration(RTCConfigurationBuilder::new().build())
            .with_setting_engine(settings)
            .with_handler(Arc::new(Gathered(gathered_tx)))
            .with_udp_addrs(vec!["127.0.0.1:0".to_string()])
            .build()
            .await
            .unwrap();
        let channel = phone
            .create_data_channel(CHANNEL_LABEL, None)
            .await
            .unwrap();
        let offer = phone.create_offer(None).await.unwrap();
        phone.set_local_description(offer).await.unwrap();
        let _ = tokio::time::timeout(Duration::from_secs(5), gathered_rx.recv()).await;
        let sdp = phone.local_description().await.unwrap().sdp;
        assert_eq!(crate::sdp::check_offer(&sdp), Ok(()));

        let options = Options {
            udp_addrs: vec!["127.0.0.1:0".into()],
            include_loopback: true,
            target,
            gather_timeout: Duration::from_secs(2),
            #[cfg(target_os = "macos")]
            screen_helper: None,
        };
        let peer = answer(
            Offer {
                sdp,
                ice_servers: vec![],
            },
            options,
            Output::new(tokio::io::sink()),
        )
        .await
        .unwrap();
        phone
            .set_remote_description(RTCSessionDescription::answer(peer.answer.clone()).unwrap())
            .await
            .unwrap();

        let mut received = Vec::new();
        let outcome = tokio::time::timeout(Duration::from_secs(15), async {
            while let Some(event) = channel.poll().await {
                match event {
                    DataChannelEvent::OnOpen => {}
                    DataChannelEvent::OnMessage(message) => {
                        received.extend_from_slice(&message.data);
                        if received == b"RFB 003.889\n" {
                            channel
                                .send(BytesMut::from(&b"RFB 003.008\n"[..]))
                                .await
                                .unwrap();
                        }
                        if received.len() >= 24 {
                            break;
                        }
                    }
                    DataChannelEvent::OnClose => break,
                    _ => {}
                }
            }
        })
        .await;
        assert!(
            outcome.is_ok(),
            "the channel never carried the greeting and the echo"
        );
        assert_eq!(received, b"RFB 003.889\nRFB 003.008\n");
        peer.close().await;
        let _ = phone.close().await;
    }

    #[cfg(target_os = "macos")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn opens_secondary_video_channel_after_rfb_auth() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            // Mimic real macOS screensharingd ARD (type 30) handshake -> SecurityResult OK -> ServerInit
            socket.write_all(b"RFB 003.889\n").await.unwrap();
            let mut buf = [0u8; 64];
            let _ = socket.read(&mut buf).await.unwrap();
            socket.write_all(&[4, 30, 33, 36, 35]).await.unwrap();
            let _ = socket.read(&mut buf).await.unwrap(); // chosen=30
            let mut ard = vec![0, 2, 0, 8];
            ard.extend([1u8; 16]);
            socket.write_all(&ard).await.unwrap();
            let _ = socket.read(&mut buf).await.unwrap(); // client creds
            socket.write_all(&[0, 0, 0, 0]).await.unwrap(); // SecurityResult OK
            let _ = socket.read(&mut buf).await.unwrap(); // ClientInit
            let mut init = vec![0u8; 24];
            init[23] = 3;
            init.extend_from_slice(b"Mac");
            socket.write_all(&init).await.unwrap();
            tokio::time::sleep(Duration::from_secs(10)).await;
        });

        let (gathered_tx, mut gathered_rx) = mpsc::channel(1);
        let settings = SettingEngineBuilder::new()
            .with_include_loopback_candidate(true)
            .build();
        let phone = PeerConnectionBuilder::new()
            .with_configuration(RTCConfigurationBuilder::new().build())
            .with_setting_engine(settings)
            .with_handler(Arc::new(Gathered(gathered_tx)))
            .with_udp_addrs(vec!["127.0.0.1:0".to_string()])
            .build()
            .await
            .unwrap();
        let rfb = phone.create_data_channel(CHANNEL_LABEL, None).await.unwrap();
        let offer = phone.create_offer(None).await.unwrap();
        phone.set_local_description(offer).await.unwrap();
        let _ = tokio::time::timeout(Duration::from_secs(5), gathered_rx.recv()).await;
        let sdp = phone.local_description().await.unwrap().sdp;

        // Self-contained mock screen helper so this test never depends on a pre-built Swift binary
        // or ScreenCaptureKit permissions (e.g., on headless macOS CI runners).
        let mock_helper = std::env::temp_dir().join(format!(
            "real-bot-mock-screen-{}.sh",
            std::process::id()
        ));
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(
                &mock_helper,
                "#!/bin/sh\ndd bs=1 count=5 of=/dev/null 2>/dev/null\nprintf '\\001\\000\\000\\000\\007{\"v\":2}'\ncat >/dev/null\n",
            )
            .unwrap();
            let mut perms = std::fs::metadata(&mock_helper).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&mock_helper, perms).unwrap();
        }

        let peer = answer(
            Offer { sdp, ice_servers: vec![] },
            Options {
                udp_addrs: vec!["127.0.0.1:0".into()],
                include_loopback: true,
                target,
                gather_timeout: Duration::from_secs(2),
                screen_helper: Some(mock_helper.clone()),
            },
            Output::new(tokio::io::sink()),
        )
        .await
        .unwrap();
        phone
            .set_remote_description(RTCSessionDescription::answer(peer.answer.clone()).unwrap())
            .await
            .unwrap();

        // Complete ARD handshake over `rfb` channel
        let mut stage = 0u8;
        let mut acc = Vec::new();
        tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(ev) = rfb.poll().await {
                if let DataChannelEvent::OnMessage(m) = ev {
                    acc.extend_from_slice(&m.data);
                    if stage == 0 && acc.len() >= 12 {
                        rfb.send(BytesMut::from(&b"RFB 003.008\n"[..])).await.unwrap();
                        acc.drain(..12);
                        stage = 1;
                    }
                    if stage == 1 && acc.len() >= 5 {
                        rfb.send(BytesMut::from(&[30u8][..])).await.unwrap();
                        acc.drain(..5);
                        stage = 2;
                    }
                    if stage == 2 && acc.len() >= 20 {
                        rfb.send(BytesMut::from(&[0u8; 4][..])).await.unwrap();
                        acc.drain(..20);
                        stage = 3;
                    }
                    if stage == 3 && acc.len() >= 4 {
                        rfb.send(BytesMut::from(&[1u8][..])).await.unwrap();
                        acc.drain(..4);
                        stage = 4;
                    }
                    if stage == 4 && acc.len() >= 27 {
                        break;
                    }
                }
            }
        })
        .await
        .expect("rfb handshake should finish");

        // Now dynamically open secondary `video` channel WITHOUT renegotiation
        let video = phone.create_data_channel(VIDEO_CHANNEL_LABEL, None).await.unwrap();
        let mut got_hello = false;
        let outcome = tokio::time::timeout(Duration::from_secs(8), async {
            while let Some(ev) = video.poll().await {
                match ev {
                    DataChannelEvent::OnOpen => {
                        // Send CLIENT_HELLO (type 0x10)
                        let payload = br#"{"v":2,"maxW":1280,"maxH":720,"codecs":["h264"]}"#;
                        let mut frame = Vec::with_capacity(5 + payload.len());
                        frame.push(0x10);
                        frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
                        frame.extend_from_slice(payload);
                        let _ = video.send(BytesMut::from(&frame[..])).await;
                    }
                    DataChannelEvent::OnMessage(m) => {
                        if !m.data.is_empty() && m.data[0] == 0x01 {
                            got_hello = true;
                            break;
                        }
                    }
                    DataChannelEvent::OnClose => break,
                    _ => {}
                }
            }
        })
        .await;
        assert!(outcome.is_ok() && got_hello, "secondary video channel must open and deliver HELLO (0x01)");
        peer.close().await;
        let _ = phone.close().await;
        let _ = std::fs::remove_file(&mock_helper);
    }
}
