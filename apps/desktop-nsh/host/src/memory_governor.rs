//! Dual-process physical memory governor (macOS).
//!
//! Polls `proc_pid_rusage(RUSAGE_INFO_V4).ri_phys_footprint` for both `deskfolk-nsh` and its
//! paired local daemon (PID read from `data_dir/local-api.json`). When the combined footprint
//! approaches the target budget (200 MiB in release, 300 MiB in non-lean dev), it:
//! 1. Tightens `nsh_core`'s decoded image budget to 4 MiB, clears unused images, and runs
//!    `mimalloc` `mi_collect(true)`;
//! 2. Broadcasts `shell.memory.pressure` to all windows via `DaemonHub` so JS trims active/cached
//!    conversation histories and tool logs immediately;
//! 3. If `deskfolk-nsh` stays pinned above its high-water-mark ceiling (e.g. NSH `slab`/`Vec`
//!    doubled during an extreme transient spike) for 15 s while all windows are hidden or minimized,
//!    triggers a clean hidden-window reload to physically reset high-water-mark slabs with zero
//!    visible transition.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, Instant};

use serde_json::json;

const POLL_INTERVAL: Duration = Duration::from_secs(5);
const PRESSURE_BROADCAST_INTERVAL: Duration = Duration::from_secs(60);
const HIDDEN_RECYCLE_COOLDOWN: Duration = Duration::from_secs(600);
const HIDDEN_RECYCLE_DELTA_BYTES: u64 = 32 << 20;
const TIGHT_IMAGE_BUDGET_BYTES: usize = 4 << 20;
const HIDDEN_RECYCLE_TICKS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PressureLevel {
    Normal,
    Tight,
    Critical,
}

#[derive(Debug, Clone, Copy)]
pub struct BudgetPolicy {
    pub tight_total: u64,
    pub critical_total: u64,
    pub relax_total: u64,
    pub hidden_recycle_ui: u64,
    pub per_extra_window_ui: u64,
}

impl BudgetPolicy {
    pub const fn for_build(release: bool) -> Self {
        if release {
            Self {
                tight_total: 175 << 20,
                critical_total: 190 << 20,
                relax_total: 155 << 20,
                hidden_recycle_ui: 140 << 20,
                per_extra_window_ui: 75 << 20,
            }
        } else {
            Self {
                tight_total: 265 << 20,
                critical_total: 285 << 20,
                relax_total: 240 << 20,
                hidden_recycle_ui: 215 << 20,
                per_extra_window_ui: 110 << 20,
            }
        }
    }

    pub fn hidden_recycle_threshold(&self, window_count: usize) -> u64 {
        let extra = window_count.saturating_sub(1) as u64;
        self.hidden_recycle_ui.saturating_add(extra.saturating_mul(self.per_extra_window_ui))
    }

    pub fn evaluate(&self, current: PressureLevel, total: u64) -> PressureLevel {
        if total >= self.critical_total {
            PressureLevel::Critical
        } else if total >= self.tight_total {
            PressureLevel::Tight
        } else if current != PressureLevel::Normal && total > self.relax_total {
            PressureLevel::Tight
        } else {
            PressureLevel::Normal
        }
    }
}

/// Reads a process's macOS `phys_footprint` (the exact Activity Monitor / `footprint` metric) in
/// bytes using `proc_pid_rusage(RUSAGE_INFO_V4)`.
pub fn phys_footprint(pid: u32) -> Option<u64> {
    let mut info: libc::rusage_info_v4 = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V4,
            (&raw mut info).cast::<libc::rusage_info_t>(),
        )
    };
    if rc == 0 { Some(info.ri_phys_footprint) } else { None }
}

fn daemon_pid(data_dir: &Path) -> Option<u32> {
    let raw = std::fs::read_to_string(data_dir.join(crate::endpoint::DESCRIPTOR_NAME)).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let pid = value.get("pid")?.as_u64()?;
    u32::try_from(pid).ok().filter(|&p| p > 0)
}

#[derive(Default)]
struct RecycleGuard {
    last_recycle_at: Option<Instant>,
    baseline_after_recycle: Option<u64>,
}

/// Starts the single process-wide background memory governor thread.
pub fn start(data_dir: PathBuf) {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        let policy = BudgetPolicy::for_build(crate::config::RELEASE);
        let _ = std::thread::Builder::new()
            .name("deskfolk-mem-governor".into())
            .spawn(move || run_loop(data_dir, policy));
    });
}

fn run_loop(data_dir: PathBuf, policy: BudgetPolicy) {
    let mut level = PressureLevel::Normal;
    let mut last_pressure_emit: Option<Instant> = None;
    let mut hidden_high_ticks: u32 = 0;
    let recycle_guard = Arc::new(Mutex::new(RecycleGuard::default()));

    loop {
        std::thread::sleep(POLL_INTERVAL);
        let Some(ui) = phys_footprint(std::process::id()) else { continue };
        let daemon = daemon_pid(&data_dir).and_then(phys_footprint).unwrap_or(0);
        let total = ui.saturating_add(daemon);
        let next = policy.evaluate(level, total);

        if next != PressureLevel::Normal {
            let escalated = (level == PressureLevel::Normal)
                || (level == PressureLevel::Tight && next == PressureLevel::Critical);
            let periodic_due = last_pressure_emit.is_none_or(|t| t.elapsed() >= PRESSURE_BROADCAST_INTERVAL);
            if escalated || periodic_due {
                last_pressure_emit = Some(Instant::now());
                nsh_core::image::budget().set_limit(TIGHT_IMAGE_BUDGET_BYTES);
                crate::image_cache::clear_unused();
                crate::collect_heap();
                let label = if next == PressureLevel::Critical { "critical" } else { "tight" };
                crate::daemon_hub::broadcast(
                    "shell.memory.pressure",
                    json!({
                        "level": label,
                        "uiMb": ui / (1 << 20),
                        "daemonMb": daemon / (1 << 20),
                        "totalMb": total / (1 << 20),
                    }),
                );
                if next != level {
                    log::info!(
                        "memory governor -> {label} (ui={} MiB, daemon={} MiB, total={} MiB)",
                        ui / (1 << 20),
                        daemon / (1 << 20),
                        total / (1 << 20),
                    );
                }
            }
        } else if level != PressureLevel::Normal {
            last_pressure_emit = None;
            nsh_core::image::budget().set_limit(crate::image_cache::DECODED_IMAGE_BUDGET_BYTES);
            log::info!(
                "memory governor -> normal (ui={} MiB, daemon={} MiB, total={} MiB)",
                ui / (1 << 20),
                daemon / (1 << 20),
                total / (1 << 20),
            );
        }
        level = next;

        // If NSH's non-shrinking slab/Vec tables stayed stuck above the UI ceiling after an
        // extreme spike, recycle silently once every window is hidden or minimized — gated by
        // window count, a 10-minute cooldown, and a +32 MiB delta over the post-recycle baseline
        // so multi-window or large-DB steady states never loop.
        let recycle_allowed = {
            let mut g = recycle_guard.lock().unwrap_or_else(|e| e.into_inner());
            if g.last_recycle_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(15))
                && g.baseline_after_recycle.is_none()
            {
                g.baseline_after_recycle = Some(ui);
            }
            let cooled = g.last_recycle_at.is_none_or(|t| t.elapsed() >= HIDDEN_RECYCLE_COOLDOWN);
            let above_baseline = g.baseline_after_recycle.is_none_or(|b| ui >= b.saturating_add(HIDDEN_RECYCLE_DELTA_BYTES));
            cooled && above_baseline
        };

        if ui >= policy.hidden_recycle_ui && recycle_allowed {
            hidden_high_ticks = hidden_high_ticks.saturating_add(1);
            if hidden_high_ticks >= HIDDEN_RECYCLE_TICKS {
                hidden_high_ticks = 0;
                let guard = recycle_guard.clone();
                dispatch2::DispatchQueue::main().exec_async(move || {
                    if let Some(mtm) = objc2::MainThreadMarker::new()
                        && let Some(count) = crate::window::hidden_window_count()
                        && ui >= policy.hidden_recycle_threshold(count)
                    {
                        {
                            let mut g = guard.lock().unwrap_or_else(|e| e.into_inner());
                            g.last_recycle_at = Some(Instant::now());
                            g.baseline_after_recycle = None;
                        }
                        log::info!(
                            "memory governor: recycling {count} hidden window(s) to reset high-water slabs (ui={} MiB)",
                            ui / (1 << 20),
                        );
                        crate::window::reload_all(mtm);
                    }
                });
            }
        } else {
            hidden_high_ticks = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_phys_footprint_is_readable_and_positive() {
        let bytes = phys_footprint(std::process::id()).expect("proc_pid_rusage should succeed for self");
        assert!(bytes > 0);
    }

    #[test]
    fn budget_policy_uses_hysteresis_between_tight_and_normal() {
        let p = BudgetPolicy::for_build(true);
        assert_eq!(p.evaluate(PressureLevel::Normal, 160 << 20), PressureLevel::Normal);
        assert_eq!(p.evaluate(PressureLevel::Normal, 176 << 20), PressureLevel::Tight);
        // Hysteresis: stays Tight until below relax_total (155 MiB).
        assert_eq!(p.evaluate(PressureLevel::Tight, 165 << 20), PressureLevel::Tight);
        assert_eq!(p.evaluate(PressureLevel::Tight, 150 << 20), PressureLevel::Normal);
        assert_eq!(p.evaluate(PressureLevel::Tight, 192 << 20), PressureLevel::Critical);
        // Hidden recycle scales with window count so multi-window hidden apps do not thrash.
        assert_eq!(p.hidden_recycle_threshold(1), 140 << 20);
        assert_eq!(p.hidden_recycle_threshold(2), 215 << 20);
    }
}
