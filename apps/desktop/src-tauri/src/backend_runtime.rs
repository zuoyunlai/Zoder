//! Per-backend runtime metadata for P0 (T001/T003/T004/T005/T009).
//!
//! One `BackendRuntime` entry exists per backend id. It tracks the public
//! reconnect generation, a monotonic incarnation (a new process/session
//! binding), liveness (only `exited` with proof), and a per-backend restart
//! gate so runtime commands on one backend never block another.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Process/session evidence, deliberately three-valued (NFR-002).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Liveness {
    Live,
    Unverifiable,
    Exited,
}

impl Liveness {
    pub fn name(self) -> &'static str {
        match self {
            Liveness::Live => "live",
            Liveness::Unverifiable => "unverifiable",
            Liveness::Exited => "exited",
        }
    }
}

/// Snapshot exposed to status/bootstrap views and tests.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSnapshot {
    pub backend_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub generation: u64,
    pub incarnation: u64,
    pub liveness: Liveness,
}

/// One backend's runtime state (P0 T001/T002): metadata plus the loopback
/// `AcpBridge` it owns, so two runtimes keep independent ports and tickets.
pub struct BackendRuntime {
    kind: Option<String>,
    generation: u64,
    incarnation: u64,
    liveness: Liveness,
    proxy: Option<crate::acp_bridge::AcpBridge>,
}

impl Default for BackendRuntime {
    fn default() -> Self {
        Self {
            kind: None,
            generation: 0,
            incarnation: 0,
            // A backend that has not started yet has no exit proof.
            liveness: Liveness::Unverifiable,
            proxy: None,
        }
    }
}

/// Holds the per-backend restart gate until dropped.
pub struct RestartGuard {
    gate: Arc<AtomicBool>,
}

impl Drop for RestartGuard {
    fn drop(&mut self) {
        self.gate.store(false, Ordering::SeqCst);
    }
}

#[derive(Default)]
pub struct RuntimeRegistry {
    entries: Mutex<HashMap<String, BackendRuntime>>,
    gates: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl RuntimeRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn with_entry<R>(&self, backend_id: &str, f: impl FnOnce(&mut BackendRuntime) -> R) -> R {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = entries.entry(backend_id.to_string()).or_default();
        f(entry)
    }

    pub fn ensure(&self, backend_id: &str) {
        self.with_entry(backend_id, |_| {});
    }

    pub fn set_kind(&self, backend_id: &str, kind: &str) {
        self.with_entry(backend_id, |entry| {
            entry.kind = Some(kind.to_string());
        });
    }

    pub fn generation(&self, backend_id: &str) -> u64 {
        self.with_entry(backend_id, |entry| entry.generation)
    }

    /// Bumps and returns the public reconnect generation for one backend.
    pub fn bump_generation(&self, backend_id: &str) -> u64 {
        self.with_entry(backend_id, |entry| {
            entry.generation = entry.generation.wrapping_add(1);
            entry.generation
        })
    }

    #[cfg(test)]
    pub fn set_generation(&self, backend_id: &str, value: u64) {
        self.with_entry(backend_id, |entry| entry.generation = value);
    }

    pub fn incarnation(&self, backend_id: &str) -> u64 {
        self.with_entry(backend_id, |entry| entry.incarnation)
    }

    /// Starts a new runtime instance: bumps the incarnation and marks liveness
    /// unverifiable until the start reports a live process or an exit proof.
    pub fn begin_incarnation(&self, backend_id: &str) -> u64 {
        self.with_entry(backend_id, |entry| {
            entry.incarnation = entry.incarnation.wrapping_add(1);
            entry.liveness = Liveness::Unverifiable;
            entry.incarnation
        })
    }

    pub fn set_liveness(&self, backend_id: &str, liveness: Liveness) {
        self.with_entry(backend_id, |entry| entry.liveness = liveness);
    }

    pub fn liveness(&self, backend_id: &str) -> Liveness {
        self.with_entry(backend_id, |entry| entry.liveness)
    }

    /// The loopback bridge owned by this backend runtime, if one is up.
    pub fn proxy_target(&self, backend_id: &str) -> Option<(u16, String)> {
        self.with_entry(backend_id, |entry| {
            entry
                .proxy
                .as_ref()
                .map(|bridge| (bridge.port, bridge.ticket.clone()))
        })
    }

    pub fn proxy_port(&self, backend_id: &str) -> Option<u16> {
        self.with_entry(backend_id, |entry| {
            entry.proxy.as_ref().map(|bridge| bridge.port)
        })
    }

    pub fn set_proxy(&self, backend_id: &str, bridge: Option<crate::acp_bridge::AcpBridge>) {
        self.with_entry(backend_id, |entry| entry.proxy = bridge);
    }

    /// Takes the bridge out of this backend runtime; dropping it closes the
    /// listener and every tunnel that pointed at that upstream.
    pub fn take_proxy(&self, backend_id: &str) -> Option<crate::acp_bridge::AcpBridge> {
        self.with_entry(backend_id, |entry| entry.proxy.take())
    }

    /// Drops every runtime's bridge (used on application exit so each loopback
    /// listener and live tunnel is closed even for pooled runtimes).
    pub fn drop_all_proxies(&self) {
        let proxies: Vec<crate::acp_bridge::AcpBridge> = {
            let mut entries = self
                .entries
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            entries
                .values_mut()
                .filter_map(|entry| entry.proxy.take())
                .collect()
        };
        drop(proxies);
    }

    pub fn snapshot(&self, backend_id: &str) -> RuntimeSnapshot {
        self.with_entry(backend_id, |entry| RuntimeSnapshot {
            backend_id: backend_id.to_string(),
            kind: entry.kind.clone(),
            generation: entry.generation,
            incarnation: entry.incarnation,
            liveness: entry.liveness,
        })
    }

    fn gate(&self, backend_id: &str) -> Arc<AtomicBool> {
        self.gates
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .entry(backend_id.to_string())
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .clone()
    }

    /// Claims the one runtime command slot for `backend_id`. Other backends keep
    /// their own slots.
    pub fn try_enter(&self, backend_id: &str) -> Option<RestartGuard> {
        let gate = self.gate(backend_id);
        gate.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| RestartGuard { gate })
    }

    #[cfg(test)]
    pub fn is_gate_held(&self, backend_id: &str) -> bool {
        self.gate(backend_id).load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generations_and_incarnations_are_per_backend() {
        let registry = RuntimeRegistry::new();
        assert_eq!(registry.generation("a"), 0);
        assert_eq!(registry.bump_generation("a"), 1);
        assert_eq!(registry.bump_generation("a"), 2);
        assert_eq!(registry.generation("b"), 0);
        assert_eq!(registry.generation("a"), 2);

        assert_eq!(registry.begin_incarnation("a"), 1);
        assert_eq!(registry.incarnation("a"), 1);
        assert_eq!(registry.incarnation("b"), 0);
        assert_eq!(registry.begin_incarnation("a"), 2);
    }

    #[test]
    fn liveness_is_three_valued_and_never_inferred_from_silence() {
        let registry = RuntimeRegistry::new();
        assert_eq!(registry.liveness("a"), Liveness::Unverifiable);
        registry.set_liveness("a", Liveness::Live);
        assert_eq!(registry.liveness("a"), Liveness::Live);
        assert_eq!(registry.begin_incarnation("a"), 1);
        assert_eq!(registry.liveness("a"), Liveness::Unverifiable);
        registry.set_liveness("a", Liveness::Exited);
        assert_eq!(registry.snapshot("a").liveness, Liveness::Exited);
        assert_eq!(Liveness::Live.name(), "live");
    }

    #[test]
    fn restart_gate_is_per_backend_and_released_on_drop() {
        let registry = RuntimeRegistry::new();
        let guard_a = registry.try_enter("a").expect("first claim on a");
        assert!(registry.try_enter("a").is_none());
        assert!(registry.is_gate_held("a"));
        // Another backend is not blocked by A's in-flight command.
        let guard_b = registry.try_enter("b").expect("b is independent");
        assert!(registry.is_gate_held("b"));
        drop(guard_a);
        assert!(!registry.is_gate_held("a"));
        assert!(registry.try_enter("a").is_some());
        drop(guard_b);
    }
}
