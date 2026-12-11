//! Process-wide shared daemon sync hub for multi-window desktop shells.
//!
//! Each NSH window runs its own QuickJS engine, so opening N windows previously opened N separate
//! WebSockets to the local daemon and triggered N separate `GET /v1/snapshot` SQLite reads + N
//! copies of every broadcast event.
//!
//! `DaemonHub` collapses all open windows in this `deskfolk-nsh` process onto:
//! - **One** localhost WebSocket (`sync-v1`) maintained on a single background reader thread,
//!   fanning frames out to every subscribed window's `HostChannel` (`shell.hub.frame`);
//! - **One** short-lived cached `GET /v1/snapshot` payload (coalesced across concurrent windows
//!   and invalidated immediately on `resnapshot` or disconnect).
//!
//! When the last window closes or unsubscribes, the upstream WebSocket is torn down cleanly so a
//! tray-only process holds zero open sockets.

use std::collections::HashMap;
use std::io::Read;
use std::net::{Shutdown, TcpStream};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use nsh_engine::{HostCall, HostChannel};
use serde_json::{Value, json};
use tungstenite::Message;

const SNAPSHOT_CACHE_TTL: Duration = Duration::from_millis(1500);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const READ_POLL_TIMEOUT: Duration = Duration::from_millis(250);

struct CachedSnapshot {
    origin: String,
    token: String,
    body: Arc<String>,
    fetched_at: Instant,
}

type SnapshotWaiter = Box<dyn FnOnce(Result<Arc<String>, String>) + Send>;

struct InFlightSnapshot {
    origin: String,
    token: String,
    waiters: Vec<SnapshotWaiter>,
}

struct Upstream {
    origin: String,
    token: String,
    generation: u64,
    ready_frame: Option<String>,
    /// Tracks latest sequenced cursor so a 2nd window joining mid-stream receives an up-to-date
    /// `ready` cursor without opening another WebSocket.
    last_instance: Option<String>,
    last_seq: u64,
    /// Cloned handle to the underlying TCP socket so `unsubscribe` / `shutdown_all` can unblock
    /// the reader thread immediately.
    socket_handle: Option<TcpStream>,
    waiters: Vec<(u32, HostCall)>,
}

struct HubState {
    subscribers: HashMap<u32, HostChannel>,
    upstream: Option<Upstream>,
    next_generation: u64,
    snapshot: Option<CachedSnapshot>,
    snapshot_in_flight: Option<InFlightSnapshot>,
}

pub struct DaemonHub {
    state: Mutex<HubState>,
}

impl DaemonHub {
    fn new() -> Self {
        Self {
            state: Mutex::new(HubState {
                subscribers: HashMap::new(),
                upstream: None,
                next_generation: 1,
                snapshot: None,
                snapshot_in_flight: None,
            }),
        }
    }
}

fn hub() -> &'static Arc<DaemonHub> {
    static HUB: OnceLock<Arc<DaemonHub>> = OnceLock::new();
    HUB.get_or_init(|| Arc::new(DaemonHub::new()))
}

/// Registers `window_id` to receive frames from the shared upstream daemon WebSocket, connecting
/// lazily on the first subscriber and resolving `call` with `{ "ready": <raw ready JSON> }`.
pub fn subscribe(window_id: u32, channel: HostChannel, origin: String, token: String, call: HostCall) {
    let h = hub().clone();
    let spawn_gen = {
        let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
        st.subscribers.insert(window_id, channel);

        let same_endpoint = st
            .upstream
            .as_ref()
            .is_some_and(|u| u.origin == origin && u.token == token);

        if same_endpoint {
            if let Some(u) = st.upstream.as_mut() {
                if let Some(ready) = current_ready_frame(u) {
                    call.resolve(json!({ "ready": ready }));
                    return;
                }
                u.waiters.push((window_id, call));
                return;
            }
        }

        // Endpoint changed (e.g., daemon restarted with a new token) or no upstream yet.
        if let Some(old) = st.upstream.take() {
            if let Some(sock) = old.socket_handle {
                let _ = sock.shutdown(Shutdown::Both);
            }
            for (_, waiter) in old.waiters {
                waiter.reject("daemon endpoint changed");
            }
        }
        st.snapshot = None;
        let epoch = st.next_generation;
        st.next_generation += 1;
        st.upstream = Some(Upstream {
            origin: origin.clone(),
            token: token.clone(),
            generation: epoch,
            ready_frame: None,
            last_instance: None,
            last_seq: 0,
            socket_handle: None,
            waiters: vec![(window_id, call)],
        });
        epoch
    };

    std::thread::Builder::new()
        .name(format!("deskfolk-daemon-hub-{spawn_gen}"))
        .spawn(move || run_upstream(h, spawn_gen, origin, token))
        .ok();
}

/// Removes `window_id` from the shared hub; tears down the upstream WebSocket if no windows remain.
pub fn unsubscribe(window_id: u32) {
    let h = hub();
    let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
    st.subscribers.remove(&window_id);
    if let Some(u) = st.upstream.as_mut() {
        let mut i = 0;
        while i < u.waiters.len() {
            if u.waiters[i].0 == window_id {
                let (_, waiter) = u.waiters.remove(i);
                waiter.reject("unsubscribed");
            } else {
                i += 1;
            }
        }
    }
    if st.subscribers.is_empty() {
        if let Some(old) = st.upstream.take() {
            if let Some(sock) = old.socket_handle {
                let _ = sock.shutdown(Shutdown::Both);
            }
        }
        st.snapshot = None;
    }
}

/// Sends a host-originated event (such as `shell.memory.pressure`) to every subscribed window.
pub fn broadcast(event: &str, payload: Value) {
    let channels: Vec<HostChannel> = {
        let st = hub().state.lock().unwrap_or_else(|e| e.into_inner());
        st.subscribers.values().cloned().collect()
    };
    for ch in channels {
        let _ = ch.send(event, payload.clone());
    }
}

/// Tears down all subscribers and the upstream WebSocket (app quit).
pub fn shutdown_all() {
    let h = hub();
    let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
    st.subscribers.clear();
    if let Some(old) = st.upstream.take() {
        if let Some(sock) = old.socket_handle {
            let _ = sock.shutdown(Shutdown::Both);
        }
        for (_, waiter) in old.waiters {
            waiter.reject("app quitting");
        }
    }
    st.snapshot = None;
    if let Some(in_flight) = st.snapshot_in_flight.take() {
        for waiter in in_flight.waiters {
            waiter(Err("app quitting".into()));
        }
    }
}

fn prune_expired_snapshot(st: &mut HubState) {
    if st
        .snapshot
        .as_ref()
        .is_some_and(|cached| cached.fetched_at.elapsed() >= SNAPSHOT_CACHE_TTL)
    {
        st.snapshot = None;
    }
}

/// Fetches `/v1/snapshot` for `(origin, token)`, sharing a fresh cached response AND coalescing
/// concurrent in-flight requests across windows opening or reconnecting together.
pub fn fetch_snapshot(origin: String, token: String, force: bool, call: HostCall) {
    let h = hub().clone();
    fetch_snapshot_on(
        h,
        origin,
        token,
        force,
        Box::new(move |res| match res {
            Ok(shared) => call.resolve(Value::String((*shared).clone())),
            Err(err) => call.reject(err),
        }),
    );
}

fn fetch_snapshot_on(h: Arc<DaemonHub>, origin: String, token: String, force: bool, waiter: SnapshotWaiter) {
    {
        let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
        prune_expired_snapshot(&mut st);
        if !force {
            if let Some(cached) = &st.snapshot {
                if cached.origin == origin && cached.token == token {
                    let body = Arc::clone(&cached.body);
                    drop(st);
                    waiter(Ok(body));
                    return;
                }
            }
            if let Some(in_flight) = st.snapshot_in_flight.as_mut() {
                if in_flight.origin == origin && in_flight.token == token {
                    in_flight.waiters.push(waiter);
                    return;
                }
            }
        }
        if st.snapshot_in_flight.is_none() {
            st.snapshot_in_flight = Some(InFlightSnapshot {
                origin: origin.clone(),
                token: token.clone(),
                waiters: vec![waiter],
            });
        } else {
            // Forced refresh or different endpoint while another request is in flight: run directly
            // without joining the stale waiter batch.
            drop(st);
            spawn_direct_snapshot(h, origin, token, waiter);
            return;
        }
    }
    std::thread::spawn(move || {
        let result = http_get_snapshot(&origin, &token);
        let waiters = {
            let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
            let taken = st.snapshot_in_flight.take();
            if let Ok(ref shared) = result {
                st.snapshot = Some(CachedSnapshot {
                    origin,
                    token,
                    body: Arc::clone(shared),
                    fetched_at: Instant::now(),
                });
            }
            taken.map(|f| f.waiters).unwrap_or_default()
        };
        match result {
            Ok(shared) => {
                for waiter in waiters {
                    waiter(Ok(Arc::clone(&shared)));
                }
            }
            Err(err) => {
                for waiter in waiters {
                    waiter(Err(err.clone()));
                }
            }
        }
    });
}

fn spawn_direct_snapshot(h: Arc<DaemonHub>, origin: String, token: String, waiter: SnapshotWaiter) {
    std::thread::spawn(move || match http_get_snapshot(&origin, &token) {
        Ok(shared) => {
            {
                let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
                st.snapshot = Some(CachedSnapshot {
                    origin,
                    token,
                    body: Arc::clone(&shared),
                    fetched_at: Instant::now(),
                });
            }
            waiter(Ok(shared));
        }
        Err(err) => waiter(Err(err)),
    });
}

fn http_get_snapshot(origin: &str, token: &str) -> Result<Arc<String>, String> {
    let url = format!("{}/v1/snapshot", origin.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout_read(Duration::from_secs(15))
        .build();
    let response = agent
        .get(&url)
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .map_err(|err| format!("snapshot fetch failed: {err}"))?;
    let mut text = String::new();
    response
        .into_reader()
        .read_to_string(&mut text)
        .map_err(|err| format!("snapshot read failed: {err}"))?;
    Ok(Arc::new(text))
}

fn current_ready_frame(u: &Upstream) -> Option<String> {
    if let (Some(inst), seq) = (&u.last_instance, u.last_seq) {
        return Some(
            json!({
                "type": "ready",
                "event_instance_id": inst,
                "watermark_seq": seq,
            })
            .to_string(),
        );
    }
    u.ready_frame.clone()
}

fn ws_url_for(origin: &str) -> Result<(String, String), String> {
    let trimmed = origin.trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| format!("unsupported daemon origin: {origin}"))?;
    let host_port = rest.split('/').next().unwrap_or(rest).to_owned();
    Ok((host_port, format!("ws://{rest}/v1/events")))
}

fn run_upstream(h: Arc<DaemonHub>, epoch: u64, origin: String, token: String) {
    let result = connect_and_pump(&h, epoch, &origin, &token);
    if let Err(why) = &result {
        log::debug!("daemon_hub epoch {epoch} ended: {why}");
    }
    let (waiters, channels) = {
        let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.upstream.as_ref().is_none_or(|u| u.generation != epoch) {
            return;
        }
        let old = st.upstream.take().unwrap();
        st.snapshot = None;
        let channels: Vec<HostChannel> = st.subscribers.values().cloned().collect();
        (old.waiters, channels)
    };
    let err_msg = result.err().unwrap_or_else(|| "event socket closed".to_string());
    for (_, waiter) in waiters {
        waiter.reject(&err_msg);
    }
    for ch in channels {
        let _ = ch.send("shell.hub.closed", Value::Null);
    }
}

fn connect_and_pump(h: &Arc<DaemonHub>, epoch: u64, origin: &str, token: &str) -> Result<(), String> {
    let (addr, ws_url) = ws_url_for(origin)?;
    let sock_addr: std::net::SocketAddr = addr
        .parse()
        .map_err(|e| format!("invalid daemon address {addr}: {e}"))?;
    let stream = TcpStream::connect_timeout(&sock_addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("daemon connect failed: {e}"))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = stream.set_write_timeout(Some(CONNECT_TIMEOUT));
    let shutdown_clone = stream.try_clone().ok();

    {
        let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(u) = st.upstream.as_mut().filter(|u| u.generation == epoch) else {
            return Ok(());
        };
        u.socket_handle = shutdown_clone;
    }

    let (mut ws, _) = tungstenite::client(ws_url, stream)
        .map_err(|e| format!("daemon ws handshake failed: {e}"))?;

    let auth = json!({
        "type": "auth",
        "token": token,
        "protocol": "sync-v1",
    })
    .to_string();
    ws.send(Message::Text(auth.into()))
        .map_err(|e| format!("daemon auth send failed: {e}"))?;

    // Wait for initial `ready` frame.
    let first = ws
        .read()
        .map_err(|e| format!("daemon ready read failed: {e}"))?;
    let ready_text = match first {
        Message::Text(t) => t.to_string(),
        other => return Err(format!("unexpected first daemon frame: {other:?}")),
    };
    let parsed_ready: Value = serde_json::from_str(&ready_text)
        .map_err(|e| format!("invalid ready json: {e}"))?;
    if parsed_ready.get("type").and_then(Value::as_str) != Some("ready") {
        return Err("first daemon frame was not ready".into());
    }
    let init_inst = parsed_ready
        .get("event_instance_id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let init_seq = parsed_ready
        .get("watermark_seq")
        .and_then(Value::as_u64)
        .unwrap_or(0);

    // Switch to periodic read timeout so an empty subscriber set exits promptly.
    let _ = ws.get_ref().set_read_timeout(Some(READ_POLL_TIMEOUT));

    let waiters = {
        let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(u) = st.upstream.as_mut().filter(|u| u.generation == epoch) else {
            return Ok(());
        };
        u.ready_frame = Some(ready_text.clone());
        u.last_instance = init_inst;
        u.last_seq = init_seq;
        std::mem::take(&mut u.waiters)
    };
    for (_, waiter) in waiters {
        waiter.resolve(json!({ "ready": ready_text }));
    }

    loop {
        match ws.read() {
            Ok(Message::Text(text)) => {
                let raw = text.to_string();
                let channels = {
                    let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
                    if st.subscribers.is_empty()
                        || st.upstream.as_ref().is_none_or(|u| u.generation != epoch)
                    {
                        return Ok(());
                    }
                    // Lightweight cursor tracking without full deserialization of payload bodies.
                    let mut invalidate_snapshot = false;
                    if raw.contains("\"type\":\"event\"") || raw.contains("\"type\":\"resnapshot\"") {
                        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                            if let Some(u) = st.upstream.as_mut() {
                                match v.get("type").and_then(Value::as_str) {
                                    Some("event") => {
                                        if let Some(inst) = v.get("event_instance_id").and_then(Value::as_str) {
                                            if u.last_instance.as_deref() != Some(inst) {
                                                u.last_instance = Some(inst.to_owned());
                                            }
                                        }
                                        if let Some(seq) = v.get("seq").and_then(Value::as_u64) {
                                            if seq > u.last_seq {
                                                u.last_seq = seq;
                                            }
                                        }
                                        invalidate_snapshot = true;
                                    }
                                    Some("resnapshot") => {
                                        u.last_instance = v
                                            .get("event_instance_id")
                                            .and_then(Value::as_str)
                                            .map(str::to_owned);
                                        u.last_seq = v.get("watermark_seq").and_then(Value::as_u64).unwrap_or(0);
                                        invalidate_snapshot = true;
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    if invalidate_snapshot {
                        st.snapshot = None;
                    }
                    st.subscribers.values().cloned().collect::<Vec<_>>()
                };
                let payload = Value::String(raw);
                for ch in channels {
                    let _ = ch.send("shell.hub.frame", payload.clone());
                }
            }
            Ok(Message::Ping(data)) => {
                let _ = ws.send(Message::Pong(data));
            }
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(ref err))
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                let active = {
                    let mut st = h.state.lock().unwrap_or_else(|e| e.into_inner());
                    prune_expired_snapshot(&mut st);
                    st.upstream.as_ref().is_some_and(|u| u.generation == epoch)
                        && !st.subscribers.is_empty()
                };
                if !active {
                    let _ = ws.close(None);
                    return Ok(());
                }
            }
            Err(err) => return Err(format!("daemon ws read error: {err}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn ws_url_converts_http_origin() {
        let (addr, url) = ws_url_for("http://127.0.0.1:17890/").unwrap();
        assert_eq!(addr, "127.0.0.1:17890");
        assert_eq!(url, "ws://127.0.0.1:17890/v1/events");
        assert!(ws_url_for("https://example.com").is_err());
    }

    #[test]
    fn multiple_windows_share_one_upstream_websocket() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().unwrap().port();
        let connections = Arc::new(AtomicUsize::new(0));
        let conns = connections.clone();

        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            conns.fetch_add(1, Ordering::SeqCst);
            let mut ws = tungstenite::accept(stream).unwrap();
            let auth = ws.read().unwrap().into_text().unwrap();
            let parsed: Value = serde_json::from_str(&auth).unwrap();
            assert_eq!(parsed["type"], "auth");
            assert_eq!(parsed["protocol"], "sync-v1");
            ws.send(Message::Text(
                json!({
                    "type": "ready",
                    "event_instance_id": "a".repeat(32),
                    "watermark_seq": 3,
                })
                .to_string()
                .into(),
            ))
            .unwrap();
            // Keep open briefly while second window subscribes, then send one event and close.
            std::thread::sleep(Duration::from_millis(80));
            ws.send(Message::Text(
                json!({
                    "type": "event",
                    "event_instance_id": "a".repeat(32),
                    "seq": 4,
                    "payload": { "event": "routine.removed", "occurred_at": "now", "id": "r1" },
                })
                .to_string()
                .into(),
            ))
            .unwrap();
            std::thread::sleep(Duration::from_millis(60));
            let _ = ws.close(None);
        });

        let origin = format!("http://127.0.0.1:{port}");
        let ch1 = HostChannel::new();
        let ch2 = HostChannel::new();

        let h = Arc::new(DaemonHub::new());
        // Drive directly against our isolated hub instance to verify single upstream connection.
        {
            let mut st = h.state.lock().unwrap();
            st.subscribers.insert(1, ch1.clone());
            st.subscribers.insert(2, ch2.clone());
            st.upstream = Some(Upstream {
                origin: origin.clone(),
                token: "tok".into(),
                generation: 1,
                ready_frame: None,
                last_instance: None,
                last_seq: 0,
                socket_handle: None,
                waiters: Vec::new(),
            });
        }
        let h2 = h.clone();
        let o2 = origin.clone();
        let reader = std::thread::spawn(move || run_upstream(h2, 1, o2, "tok".into()));
        server.join().unwrap();
        reader.join().unwrap();
        assert_eq!(connections.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn expired_snapshot_cache_is_pruned() {
        let mut st = HubState {
            subscribers: HashMap::new(),
            upstream: None,
            next_generation: 1,
            snapshot: Some(CachedSnapshot {
                origin: "http://127.0.0.1:17890".into(),
                token: "tok".into(),
                body: Arc::new("{}".into()),
                fetched_at: Instant::now() - SNAPSHOT_CACHE_TTL - Duration::from_millis(10),
            }),
            snapshot_in_flight: None,
        };
        prune_expired_snapshot(&mut st);
        assert!(st.snapshot.is_none());

        st.snapshot = Some(CachedSnapshot {
            origin: "http://127.0.0.1:17890".into(),
            token: "tok".into(),
            body: Arc::new("{}".into()),
            fetched_at: Instant::now(),
        });
        prune_expired_snapshot(&mut st);
        assert!(st.snapshot.is_some());
    }

    #[test]
    fn concurrent_fetch_snapshot_coalesces_into_one_http_request() {
        use std::io::Write;
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = hits.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            hits_srv.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            // Hold briefly so concurrent callers join `snapshot_in_flight`.
            std::thread::sleep(Duration::from_millis(60));
            let body = r#"{"ok":true}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        });

        let origin = format!("http://127.0.0.1:{port}");
        let h = Arc::new(DaemonHub::new());
        let results = Arc::new(Mutex::new(Vec::<Result<Arc<String>, String>>::new()));
        let make_waiter = |out: Arc<Mutex<Vec<Result<Arc<String>, String>>>>| -> SnapshotWaiter {
            Box::new(move |res| out.lock().unwrap().push(res))
        };
        fetch_snapshot_on(h.clone(), origin.clone(), "tok".into(), false, make_waiter(results.clone()));
        fetch_snapshot_on(h.clone(), origin.clone(), "tok".into(), false, make_waiter(results.clone()));
        fetch_snapshot_on(h.clone(), origin.clone(), "tok".into(), false, make_waiter(results.clone()));

        server.join().unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while results.lock().unwrap().len() < 3 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        let got = results.lock().unwrap();
        assert_eq!(got.len(), 3);
        for item in got.iter() {
            assert_eq!(item.as_ref().unwrap().as_str(), r#"{"ok":true}"#);
        }
    }
}
