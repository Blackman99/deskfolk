//! What every window's app starts with, on every desktop: the launch parameters (`host.params`:
//! the runtime's address and token, and the first window's development checks) and the host
//! functions all shells answer the same way.

use nsh_engine::{HostCall, HostChannel};
use serde_json::{Map, Value, json};

use crate::config::Config;

pub fn params(config: &Config, window_id: u32) -> Map<String, Value> {
    let mut params = Map::new();
    params.insert("origin".into(), config.endpoint.origin.clone().into());
    params.insert("token".into(), config.endpoint.token.clone().into());
    params.insert("windowId".into(), window_id.into());
    params.insert("daemonHub".into(), true.into());
    params.insert("material".into(), material().into());
    #[cfg(target_os = "macos")]
    params.insert("nativeWeb".into(), true.into());
    // Whether a tray shows the app's icon (`window-life.ts`: the close button hides the window only
    // where something can bring it back). Windows and macOS always have one.
    #[cfg(target_os = "linux")]
    params.insert("trayShown".into(), crate::gtk::tray_shown().into());
    if window_id == 1 {
        let mut set = |name: &str, value: Option<&String>| {
            if let Some(value) = value {
                params.insert(name.into(), value.clone().into());
            }
        };
        set("openSession", config.open_session.as_ref());
        set("pane", config.pane.as_ref());
        set("pdfPath", config.pdf.as_ref());
        set("terminal", config.terminal.as_ref());
        set("story", config.story.as_ref());
        if config.scroll_probe {
            params.insert("scrollProbe".into(), true.into());
        }
        // `--quit` that found no copy running: the app ends at once (`window-life.ts`).
        #[cfg(not(target_os = "macos"))]
        if config.quit {
            params.insert("quit".into(), true.into());
        }
        // `--hidden` (a login launch): the app puts its window away as it first renders
        // (`window-life.ts`). NSH no longer reads `defaultVisible` for the window it opens
        // (longbridge/nsh#2307: its own host never shows, and the app's window is the app's).
        #[cfg(not(target_os = "macos"))]
        if config.hidden {
            params.insert("hidden".into(), true.into());
        }
    }
    params
}

/// What is behind the app (`ui/glass.ts`): the sidebar material on macOS (`window.rs`), Mica on
/// Windows 11 22H2 and later (`win.rs`), nothing elsewhere.
fn material() -> &'static str {
    #[cfg(target_os = "macos")]
    let glass = true;
    #[cfg(windows)]
    let glass = crate::win::has_material();
    #[cfg(not(any(target_os = "macos", windows)))]
    let glass = false;
    if glass { "glass" } else { "none" }
}

/// A window's channel: its launch parameters and the host functions every desktop answers.
pub fn channel(config: &Config, window_id: u32) -> HostChannel {
    let host = HostChannel::new();
    host.set_params(params(config, window_id));
    // Read again on every ask: a runtime that started again has a new token, and the messenger asks
    // for the endpoint each time it connects (`local-discovery.ts`).
    let opened_with = config.endpoint.clone();
    let endpoint = move || {
        let now = crate::endpoint::fresh(&opened_with);
        json!({ "origin": now.origin, "token": now.token })
    };
    {
        let endpoint = endpoint.clone();
        host.handle("runtime.endpoint", move |call: HostCall| {
            crate::runtime::mark_window_ran();
            call.resolve(endpoint())
        });
    }
    // The messenger's shell commands (`app/src/platform/shell-bridge.ts`). The
    // app asks for the runtime's address as it starts: a window ran in this process (`gtk.rs`).
    host.handle("shell.local_api_endpoint", move |call: HostCall| {
        crate::runtime::mark_window_ran();
        call.resolve(endpoint())
    });
    host.handle("shell.app_version", |call: HostCall| call.resolve(json!(crate::config::product_version())));
    install_daemon_hub(&host, window_id);
    install_portable(&host);
    host
}

fn install_daemon_hub(host: &HostChannel, window_id: u32) {
    let channel = host.clone();
    host.handle("shell.hub.subscribe", move |call: HostCall| {
        let data = call.data();
        let origin = data["origin"].as_str().unwrap_or_default().to_owned();
        let token = data["token"].as_str().unwrap_or_default().to_owned();
        if origin.is_empty() || token.is_empty() {
            call.reject("missing origin or token");
            return;
        }
        crate::daemon_hub::subscribe(window_id, channel.clone(), origin, token, call);
    });
    host.handle("shell.hub.unsubscribe", move |call: HostCall| {
        crate::daemon_hub::unsubscribe(window_id);
        call.resolve(Value::Null);
    });
    host.handle("shell.hub.snapshot", |call: HostCall| {
        let data = call.data();
        let origin = data["origin"].as_str().unwrap_or_default().to_owned();
        let token = data["token"].as_str().unwrap_or_default().to_owned();
        let force = data["force"].as_bool().unwrap_or(false);
        if origin.is_empty() || token.is_empty() {
            call.reject("missing origin or token");
            return;
        }
        crate::daemon_hub::fetch_snapshot(origin, token, force, call);
    });
}

/// The update check answers the same on every desktop (`updates::check`, on a thread of its own:
/// it waits on the network). The rest of the update and system commands are the macOS shell's
/// (`host_calls.rs`); the other desktops answer what the 0.4.0 app answered there: no in-app
/// install and no independent runtime, launch at login through their own login entry, and remote
/// pairing over the setup channel with the system's owner check (`remote_setup.rs`,
/// `local_confirm.rs`).
fn install_portable(host: &HostChannel) {
    host.handle("shell.check_for_update", |call: HostCall| {
        let force = call.data()["force"].as_bool().unwrap_or(false);
        std::thread::spawn(move || match crate::updates::check(crate::config::product_version(), force) {
            Ok(check) => call.resolve(json!(check)),
            Err(why) => call.reject(why),
        });
    });
    // Windows: the `Run` value the 0.4.0 app's autostart wrote (`win_login.rs`).
    #[cfg(windows)]
    host.handle("shell.set_launch_at_login", |call: HostCall| {
        let enabled = call.data()["enabled"].as_bool().unwrap_or(false);
        match crate::win_login::set(enabled) {
            Ok(now) => call.resolve(json!(now)),
            Err(why) => call.reject(why),
        }
    });
    // Linux: the 0.4.0 app's autostart entry (`linux_login.rs`).
    #[cfg(target_os = "linux")]
    host.handle("shell.set_launch_at_login", |call: HostCall| {
        let enabled = call.data()["enabled"].as_bool().unwrap_or(false);
        match crate::linux_login::set(enabled) {
            Ok(now) => call.resolve(json!(now)),
            Err(why) => call.reject(why),
        }
    });
    // Linux: the tray is the app's (`app/src/platform/linux-tray.ts`, NSH's StatusNotifierItem);
    // the shell gives it the usage lines the macOS and Windows trays show, and Stop Everything.
    #[cfg(target_os = "linux")]
    {
        host.handle("shell.trayLines", |call: HostCall| {
            std::thread::spawn(move || {
                let lines = crate::endpoint::data_dir()
                    .and_then(|dir| crate::endpoint::read(&dir).ok())
                    .and_then(|found| crate::usage_tray::fetch(&found))
                    .map(|usage| crate::usage_tray::usage_entries(&usage))
                    .unwrap_or_default();
                let texts: Vec<_> = lines
                    .iter()
                    .map(|entry| json!({ "text": crate::usage_tray::text_of(entry), "all": matches!(entry, crate::usage_tray::Entry::All) }))
                    .collect();
                call.resolve(json!(texts));
            });
        });
        host.handle("shell.stopAll", |call: HostCall| {
            crate::stop_all::request();
            call.resolve(Value::Null);
        });
        host.handle("shell.stopAllAvailable", |call: HostCall| call.resolve(json!(crate::stop_all::available())));
    }
    #[cfg(not(target_os = "macos"))]
    {
        host.handle("shell.can_install_update", |call: HostCall| call.resolve(json!(false)));
        host.handle("shell.update_install_state", |call: HostCall| call.resolve(idle_install_state()));
        host.handle("shell.cancel_update_install", |call: HostCall| call.resolve(idle_install_state()));
        host.handle("shell.start_update_install", |call: HostCall| call.reject("not-installed"));
        host.handle("shell.independent_runtime", |call: HostCall| call.reject("disabled"));
        // Pairing waits on the daemon and on the person: each on a thread of its own.
        host.handle("shell.remote_local_setup", |call: HostCall| {
            std::thread::spawn(move || match crate::remote_setup::local_setup(!crate::config::RELEASE, call.data()["request"].clone()) {
                Ok(reply) => call.resolve(reply),
                Err(why) => call.reject(why),
            });
        });
        host.handle("shell.remote_native_confirmation", |call: HostCall| {
            std::thread::spawn(move || {
                let data = call.data();
                let operation = data["operation"].as_str().unwrap_or_default().to_owned();
                let challenge = data["challenge"].as_str().map(str::to_owned);
                match crate::local_confirm::confirmation(!crate::config::RELEASE, &operation, challenge.as_deref()) {
                    Ok(done) => call.resolve(json!(done)),
                    Err(why) => call.reject(why),
                }
            });
        });
        host.handle("shell.independent_runtime_status", |call: HostCall| {
            call.resolve(json!({
                "enabled": false, "available": false, "diagnostic": "dev_does_not_install_agent",
                "supervising": true, "writer": "down",
                "drain": { "phase": "running", "remaining": [], "forced": false },
                "error": null, "warning": null,
            }))
        });
        install_notification_commands(host);
        #[cfg(any(windows, target_os = "linux"))]
        install_recording(host);
    }
}

/// Voice input's recording (`recorder_portable.rs`), under `app/src/platform/media.ts`. Opening the
/// microphone waits on the system and stopping waits on the stream, so those answer from threads of
/// their own; the level is one atomic read.
#[cfg(any(windows, target_os = "linux"))]
fn install_recording(host: &HostChannel) {
    use crate::recorder_portable as recorder;
    host.handle("shell.record.start", |call: HostCall| {
        std::thread::spawn(move || match recorder::start() {
            Ok(format) => call.resolve(format),
            Err(why) => call.reject(why),
        });
    });
    host.handle("shell.record.level", |call: HostCall| call.resolve(json!(recorder::level())));
    host.handle("shell.record.stop", |call: HostCall| {
        std::thread::spawn(move || match recorder::stop() {
            Ok(value) => call.resolve(value),
            Err(why) => call.reject(why),
        });
    });
    host.handle("shell.record.cancel", |call: HostCall| {
        std::thread::spawn(move || {
            recorder::cancel();
            call.resolve(Value::Null);
        });
    });
}

/// The notification commands where the shell posts no banners (Windows, Linux): the macOS shell's
/// names and JSON shapes (`notification_loop.rs`), answering a shell that knows its window's focus
/// (`nativeReadingV1`: the app reads it from NSH's `lifecycle()`) but posts no banners
/// (`nativeDeliveryV1` off, permission `default`, no clicked banner). Without an answer to
/// `notification_permission_state` the messenger took the shell for one that cannot tell whether
/// its window is read (`desktopReadingMode` → `explicit_only`), and no conversation was ever marked
/// read on its own. The app now shows the banners there itself, through NSH's `Notifications`
/// (`app/src/platform/app-banners.ts`), and answers these commands before they reach the shell;
/// `report_notification_view` still comes here for the window's facts.
#[cfg(not(target_os = "macos"))]
fn install_notification_commands(host: &HostChannel) {
    host.handle("shell.notification_permission_state", |call: HostCall| call.resolve(permission_state()));
    host.handle("shell.request_notification_permission", |call: HostCall| call.resolve(permission_state()));
    host.handle("shell.take_notification_intent", |call: HostCall| call.resolve(Value::Null));
    host.handle("shell.report_notification_view", |call: HostCall| {
        let facts = view_facts(&call.data()["report"]);
        call.resolve(facts)
    });
}

/// `NotificationPermissionStateDto` for a shell that reads but does not deliver.
#[cfg(not(target_os = "macos"))]
fn permission_state() -> Value {
    json!({
        "permission": "default", "nativeReadingV1": true, "nativeDeliveryV1": false,
        "coldClickQualified": false, "operational": false, "gatedReason": "native_delivery_unavailable",
        "attentionCount": 0,
    })
}

/// `NativeFocusFacts` from the messenger's own report (`visible`, `focused`): with no presence to
/// tell the runtime, the window's facts are the ones the app reported.
#[cfg(not(target_os = "macos"))]
fn view_facts(report: &Value) -> Value {
    let visible = report["visible"].as_bool().unwrap_or(true);
    let focused = visible && report["focused"].as_bool().unwrap_or(false);
    json!({ "visible": visible, "focused": focused, "minimized": !visible, "effectiveFocused": focused })
}

/// `installer::InstallState::idle()` as the card reads it.
#[cfg(not(target_os = "macos"))]
fn idle_install_state() -> Value {
    json!({ "phase": "idle", "downloaded": 0, "total": null, "version": null, "error": null, "detail": null })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::endpoint::Endpoint;

    fn config() -> Config {
        Config {
            bundle: "bundle.js".into(),
            data_dir: "/tmp/dev".into(),
            endpoint: Endpoint { origin: "http://127.0.0.1:17990".into(), port: 17990, token: "t".into() },
            app_name: "Deskfolk Dev".into(),
            bundle_id: "com.real-bot.desktop.nsh-dev".into(),
            watch: false,
            background: false,
            snapshots: None,
            open_session: Some("s1".into()),
            pane: None,
            pdf: None,
            fps: false,
            scroll_probe: false,
            terminal: None,
            story: None,
            hidden: false,
            quit: false,
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_launch_to_quit_tells_the_app_to_end() {
        assert!(params(&config(), 1).get("quit").is_none());
        let quit = Config { quit: true, ..config() };
        assert_eq!(params(&quit, 1)["quit"], true);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_login_launch_tells_the_app_to_start_put_away() {
        assert!(params(&config(), 1).get("hidden").is_none());
        let hidden = Config { hidden: true, ..config() };
        assert_eq!(params(&hidden, 1)["hidden"], true);
    }

    #[test]
    fn the_first_window_carries_the_checks_and_every_window_the_runtime() {
        let first = params(&config(), 1);
        assert_eq!(first["origin"], "http://127.0.0.1:17990");
        assert_eq!(first["openSession"], "s1");
        let second = params(&config(), 2);
        assert_eq!(second["token"], "t");
        assert!(second.get("openSession").is_none());
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_shell_without_banners_still_reads() {
        // `desktopReadingMode` reads `nativeReadingV1`: without it nothing is marked read on its own.
        let state = permission_state();
        assert_eq!(state["nativeReadingV1"], true);
        assert_eq!(state["nativeDeliveryV1"], false);
        assert_eq!(state["permission"], "default");
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn the_view_facts_are_the_reported_ones() {
        let focused = view_facts(&serde_json::json!({ "visible": true, "focused": true }));
        assert_eq!(focused, serde_json::json!({ "visible": true, "focused": true, "minimized": false, "effectiveFocused": true }));
        let hidden = view_facts(&serde_json::json!({ "visible": false, "focused": true }));
        assert_eq!(hidden["effectiveFocused"], false);
        assert_eq!(view_facts(&Value::Null)["focused"], false);
    }
}
