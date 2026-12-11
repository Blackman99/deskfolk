//! Deskfolk's native shell: the released app (`config::RELEASE`) or the dev build beside it. See
//! `apps/desktop-nsh/README.md`.

// A release build on Windows is a windowed program: no console opens beside it (as the 0.4.0 app's
// `main.rs`). Its log still reaches a parent that hands it pipes (`scripts/package.ts --smoke`).
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Forces mimalloc to purge abandoned/free segments back to the OS immediately (e.g. after an
/// engine retires or under macOS memory pressure).
pub(crate) fn collect_heap() {
    unsafe extern "C" {
        fn mi_collect(force: bool);
    }
    // SAFETY: `mi_collect` is provided by the linked `mimalloc` runtime and is thread-safe.
    unsafe { mi_collect(true) };
}

#[cfg(target_os = "macos")]
mod app;
mod config;
mod daemon_hub;
#[cfg(target_os = "macos")]
mod dev_build;
mod endpoint;
#[cfg(target_os = "linux")]
mod gtk;
mod image_cache;
#[cfg(target_os = "macos")]
mod ime_keys;
#[cfg(target_os = "macos")]
mod ime_rect;
#[cfg(target_os = "macos")]
mod independent;
#[cfg(target_os = "macos")]
mod installer;
mod launch;
#[cfg(target_os = "linux")]
mod linux_login;
mod local_confirm;
#[cfg(target_os = "macos")]
mod login_item;
#[cfg(target_os = "macos")]
mod memory_governor;
#[cfg(target_os = "macos")]
mod host_calls;
#[cfg(target_os = "macos")]
mod notification_loop;
#[cfg(target_os = "macos")]
mod notifications;
#[cfg(target_os = "macos")]
mod notify;
#[cfg(target_os = "macos")]
mod press;
#[cfg(target_os = "macos")]
mod recorder;
// Opus builds libopus from source (cmake): only where it records, Windows and Linux, so a Mac needs
// no cmake for the shell; its tests run there (CI's Linux and Windows legs).
#[cfg(any(windows, target_os = "linux"))]
mod recorder_ogg;
#[cfg(any(test, windows, target_os = "linux"))]
mod recorder_pcm;
#[cfg(any(windows, target_os = "linux"))]
mod recorder_portable;
#[cfg(target_os = "macos")]
mod remote_native;
mod remote_setup;
mod runtime;
#[cfg(target_os = "macos")]
mod snapshot;
mod stop_all;
#[cfg(target_os = "macos")]
mod system;
#[cfg(target_os = "macos")]
mod traffic_lights;
#[cfg(target_os = "macos")]
mod update_commands;
mod updates;
mod usage_tray;
#[cfg(windows)]
mod win;
#[cfg(windows)]
mod win_login;
#[cfg(windows)]
mod win_tray;
#[cfg(windows)]
mod win_wheel;
#[cfg(target_os = "macos")]
mod wheel;
#[cfg(target_os = "macos")]
mod window;
#[cfg(target_os = "macos")]
mod window_state;

struct Logger;

impl log::Log for Logger {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        let target = metadata.target();
        metadata.level() <= log::Level::Warn
            || target == "js"
            || target.starts_with("deskfolk")
            || (target.starts_with("nsh") && metadata.level() <= log::Level::Info)
    }

    fn log(&self, record: &log::Record<'_>) {
        if self.enabled(record.metadata()) {
            eprintln!("{:>5} {} {}", record.level(), record.target(), record.args());
        }
    }

    fn flush(&self) {}
}

static LOGGER: Logger = Logger;

fn main() -> std::process::ExitCode {
    let _ = log::set_logger(&LOGGER).map(|()| log::set_max_level(log::LevelFilter::Info));
    // What this build is, for `scripts/package.ts` to check before it signs anything.
    if std::env::args().any(|arg| arg == "--identity") {
        println!("{}", config::identity());
        return std::process::ExitCode::SUCCESS;
    }
    let config = match config::from_args(std::env::args()) {
        Ok(config) => config,
        Err(why) => {
            eprintln!("deskfolk-nsh: {why}");
            // Opened from Finder there is no terminal to read that line in.
            #[cfg(target_os = "macos")]
            if config::RELEASE {
                app::alert("Deskfolk could not start", &why);
            }
            #[cfg(windows)]
            if config::RELEASE {
                win::alert("Deskfolk could not start", &why);
            }
            return std::process::ExitCode::FAILURE;
        }
    };
    // macOS ends a running app itself (the menu's Quit, `osascript`); `--quit` is for the others.
    #[cfg(target_os = "macos")]
    if std::env::args().any(|arg| arg == "--quit") {
        return std::process::ExitCode::SUCCESS;
    }
    image_cache::configure();
    #[cfg(target_os = "macos")]
    return app::run(config);
    #[cfg(windows)]
    return win::run(config);
    #[cfg(target_os = "linux")]
    return gtk::run(config);
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        let _ = config;
        eprintln!("deskfolk-nsh runs on macOS, Windows and Linux");
        std::process::ExitCode::FAILURE
    }
}
