//! Persistent cross-backend orchestration model (P3 T040 / FR-014).
//!
//! `orchestration.json` stores Tasks, Dispatches, Messages and Gates through the
//! shared `persist.rs` store (per-file lock, atomic writes, size cap, corrupt
//! backups). The first phase has no Run entity and no dependency DAG: a Task
//! owns Dispatches (attempts), completion authority comes from the current
//! Dispatch (`taskId + dispatchId`), stale or duplicate reports are rejected,
//! missing `worker_done` fails the attempt, an unverifiable/lost runtime blocks
//! it instead of failing it, and three consecutive failures open the circuit.

#![allow(dead_code)] // wired into Zoder MCP tools in T041/T042

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const ORCHESTRATION_FILE: &str = "orchestration.json";
pub const VERSION: u32 = 1;
pub const MAX_BYTES: usize = crate::persist::DEFAULT_MAX_BYTES;
pub const MAX_CONSECUTIVE_FAILURES: u32 = 3;
const CORRUPT_PREFIX: &str = "orchestration.corrupt-";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pending,
    Ready,
    Dispatched,
    Completed,
    Failed,
    Blocked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DispatchOutcome {
    Succeeded,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub task_id: String,
    pub spec: String,
    pub status: TaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_thread_id: Option<String>,
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_dispatch_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dispatch {
    pub dispatch_id: String,
    pub task_id: String,
    pub backend_id: String,
    pub thread_id: String,
    pub attempt: u32,
    pub idempotency_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requested: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<DispatchOutcome>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub message_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dispatch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub kind: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gate {
    pub gate_id: String,
    pub task_id: String,
    pub question: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationFile {
    pub version: u32,
    #[serde(default)]
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub dispatches: Vec<Dispatch>,
    #[serde(default)]
    pub messages: Vec<Message>,
    #[serde(default)]
    pub gates: Vec<Gate>,
}

impl Default for OrchestrationFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            tasks: Vec::new(),
            dispatches: Vec::new(),
            messages: Vec::new(),
            gates: Vec::new(),
        }
    }
}

/// How a dispatched turn ended when no `worker_done` report arrived.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TurnSettlement {
    /// The backend exited or the turn ended normally without a report.
    ExitedWithoutDone,
    /// Runtime liveness is `unverifiable` / `lost`: never treated as failure.
    Unverifiable,
}

pub fn orchestration_path(root: &Path) -> PathBuf {
    root.join(ORCHESTRATION_FILE)
}

pub fn load(root: &Path) -> Result<OrchestrationFile, String> {
    let path = orchestration_path(root);
    match crate::persist::load_json::<OrchestrationFile>(&path, MAX_BYTES, CORRUPT_PREFIX)? {
        Some(file) if file.version == VERSION => Ok(file),
        Some(file) => Err(format!(
            "{} 的版本 {} 不受支持",
            path.display(),
            file.version
        )),
        None => Ok(OrchestrationFile::default()),
    }
}

fn mutate<R>(
    root: &Path,
    edit: impl FnOnce(&mut OrchestrationFile) -> Result<R, String>,
) -> Result<R, String> {
    crate::persist::with_locked_file::<OrchestrationFile, Result<R, String>>(
        &orchestration_path(root),
        MAX_BYTES,
        CORRUPT_PREFIX,
        |file| {
            if file.version != VERSION {
                return Err(format!("编排状态版本 {} 不受支持", file.version));
            }
            edit(file)
        },
    )?
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn find_task_mut<'a>(
    file: &'a mut OrchestrationFile,
    task_id: &str,
) -> Result<&'a mut Task, String> {
    file.tasks
        .iter_mut()
        .find(|task| task.task_id == task_id)
        .ok_or_else(|| format!("任务不存在：{task_id}"))
}

pub fn create_task(
    root: &Path,
    task_id: &str,
    spec: &str,
    parent_thread_id: Option<String>,
    now: &str,
) -> Result<Task, String> {
    if !valid_id(task_id) {
        return Err("taskId 不合法".to_string());
    }
    if spec.trim().is_empty() {
        return Err("任务描述不能为空".to_string());
    }
    let task = Task {
        task_id: task_id.to_string(),
        spec: spec.to_string(),
        status: TaskStatus::Pending,
        result: None,
        blocked_reason: None,
        failure_reason: None,
        parent_thread_id,
        consecutive_failures: 0,
        current_dispatch_id: None,
        created_at: now.to_string(),
        updated_at: now.to_string(),
    };
    mutate(root, |file| {
        if file.tasks.iter().any(|task| task.task_id == task_id) {
            return Err(format!("任务已存在：{task_id}"));
        }
        file.tasks.push(task.clone());
        Ok(task.clone())
    })
}

/// Moves a `pending` task to `ready` (or retries a `failed` task). Blocked,
/// completed and already-dispatched tasks cannot be re-readied.
pub fn mark_ready(root: &Path, task_id: &str, now: &str) -> Result<Task, String> {
    mutate(root, |file| {
        let task = find_task_mut(file, task_id)?;
        match task.status {
            TaskStatus::Pending | TaskStatus::Failed => {
                task.status = TaskStatus::Ready;
                task.failure_reason = None;
                task.updated_at = now.to_string();
                Ok(task.clone())
            }
            other => Err(format!("任务状态 {other:?} 不能转为 ready")),
        }
    })
}

/// Creates one dispatch attempt for a ready task and makes it the completion
/// authority. Duplicate dispatch ids and duplicate idempotency keys are
/// rejected so retries cannot double-report.
#[allow(clippy::too_many_arguments)]
pub fn dispatch_task(
    root: &Path,
    dispatch_id: &str,
    task_id: &str,
    backend_id: &str,
    thread_id: &str,
    idempotency_key: &str,
    requested: Option<String>,
    effective: Option<String>,
    now: &str,
) -> Result<Dispatch, String> {
    if !valid_id(dispatch_id) || !valid_id(task_id) || !valid_id(backend_id) {
        return Err("dispatch 标识不合法".to_string());
    }
    if idempotency_key.trim().is_empty() {
        return Err("缺少幂等键".to_string());
    }
    mutate(root, |file| {
        if file
            .dispatches
            .iter()
            .any(|dispatch| dispatch.dispatch_id == dispatch_id)
        {
            return Err(format!("重复的 dispatchId：{dispatch_id}"));
        }
        let dispatch_count = file
            .dispatches
            .iter()
            .filter(|dispatch| dispatch.task_id == task_id)
            .count();
        if file.dispatches.iter().any(|dispatch| {
            dispatch.task_id == task_id && dispatch.idempotency_key == idempotency_key
        }) {
            return Err("重复的幂等键".to_string());
        }
        let task = find_task_mut(file, task_id)?;
        if task.status != TaskStatus::Ready {
            return Err("任务未处于 ready 状态".to_string());
        }
        let dispatch = Dispatch {
            dispatch_id: dispatch_id.to_string(),
            task_id: task_id.to_string(),
            backend_id: backend_id.to_string(),
            thread_id: thread_id.to_string(),
            attempt: dispatch_count as u32 + 1,
            idempotency_key: idempotency_key.to_string(),
            requested,
            effective,
            outcome: None,
        };
        task.status = TaskStatus::Dispatched;
        task.current_dispatch_id = Some(dispatch_id.to_string());
        task.updated_at = now.to_string();
        file.dispatches.push(dispatch.clone());
        Ok(dispatch)
    })
}

fn current_dispatch_mut<'a>(
    file: &'a mut OrchestrationFile,
    task_id: &str,
    dispatch_id: &str,
) -> Result<(&'a mut Task, &'a mut Dispatch), String> {
    // Validate both exist and that the dispatch is the task's current authority.
    let current = file
        .tasks
        .iter()
        .find(|task| task.task_id == task_id)
        .ok_or_else(|| format!("任务不存在：{task_id}"))?
        .current_dispatch_id
        .clone();
    if current.as_deref() != Some(dispatch_id) {
        return Err(format!(
            "陈旧或不属于该任务的 dispatch：{task_id}/{dispatch_id}"
        ));
    }
    let task_index = file
        .tasks
        .iter()
        .position(|task| task.task_id == task_id)
        .unwrap();
    let dispatch_index = file
        .dispatches
        .iter()
        .position(|dispatch| dispatch.dispatch_id == dispatch_id && dispatch.task_id == task_id)
        .ok_or_else(|| format!("dispatch 不存在或与任务不匹配：{task_id}/{dispatch_id}"))?;
    if file.tasks[task_index].status != TaskStatus::Dispatched {
        return Err("任务当前不在 dispatched 状态".to_string());
    }
    if file.dispatches[dispatch_index].outcome.is_some() {
        return Err("重复的完成回报".to_string());
    }
    let (tasks, dispatches) = (&mut file.tasks, &mut file.dispatches);
    Ok((&mut tasks[task_index], &mut dispatches[dispatch_index]))
}

fn apply_failure(task: &mut Task, now: &str, reason: Option<String>) {
    task.consecutive_failures = task.consecutive_failures.saturating_add(1);
    task.updated_at = now.to_string();
    if task.consecutive_failures >= MAX_CONSECUTIVE_FAILURES {
        task.status = TaskStatus::Blocked;
        task.blocked_reason = Some("circuit_open".to_string());
        task.failure_reason = reason;
    } else {
        task.status = TaskStatus::Failed;
        task.failure_reason = reason;
    }
}

/// Records the authoritative `worker_done` outcome for the current dispatch.
/// `succeeded` means only "completed", not "correct".
pub fn complete_dispatch(
    root: &Path,
    task_id: &str,
    dispatch_id: &str,
    outcome: DispatchOutcome,
    result: Option<String>,
    now: &str,
) -> Result<Task, String> {
    mutate(root, |file| {
        let (task, dispatch) = current_dispatch_mut(file, task_id, dispatch_id)?;
        dispatch.outcome = Some(outcome);
        match outcome {
            DispatchOutcome::Succeeded => {
                task.consecutive_failures = 0;
                task.status = TaskStatus::Completed;
                task.result = result;
                task.failure_reason = None;
                task.blocked_reason = None;
                task.updated_at = now.to_string();
            }
            DispatchOutcome::Failed => {
                apply_failure(task, now, Some("worker_done_failed".to_string()));
            }
        }
        Ok(task.clone())
    })
}

/// Settles a dispatched turn that ended without `worker_done`. Exited or
/// silently ended turns fail as `missing_worker_done` (and count toward the
/// circuit breaker); `unverifiable`/`lost` runtimes become `blocked` instead.
pub fn settle_turn_without_done(
    root: &Path,
    task_id: &str,
    dispatch_id: &str,
    settlement: TurnSettlement,
    now: &str,
) -> Result<Task, String> {
    mutate(root, |file| {
        let (task, dispatch) = current_dispatch_mut(file, task_id, dispatch_id)?;
        match settlement {
            TurnSettlement::Unverifiable => {
                task.status = TaskStatus::Blocked;
                task.blocked_reason = Some("unverifiable".to_string());
                task.updated_at = now.to_string();
                Ok(task.clone())
            }
            TurnSettlement::ExitedWithoutDone => {
                dispatch.outcome = Some(DispatchOutcome::Failed);
                apply_failure(task, now, Some("missing_worker_done".to_string()));
                Ok(task.clone())
            }
        }
    })
}

/// Cancels an unfinished task: a dispatched attempt records `failed` while the
/// task becomes visibly `blocked` with reason `cancelled`.
pub fn cancel_task(root: &Path, task_id: &str, now: &str) -> Result<Task, String> {
    mutate(root, |file| {
        let task_index = file
            .tasks
            .iter()
            .position(|task| task.task_id == task_id)
            .ok_or_else(|| format!("任务不存在：{task_id}"))?;
        match file.tasks[task_index].status {
            TaskStatus::Completed | TaskStatus::Blocked => {
                return Err("任务已结束，不能取消".to_string());
            }
            _ => {}
        }
        let current = file.tasks[task_index].current_dispatch_id.clone();
        if let Some(dispatch_id) = current {
            if let Some(dispatch) = file
                .dispatches
                .iter_mut()
                .find(|dispatch| dispatch.dispatch_id == dispatch_id && dispatch.task_id == task_id)
            {
                if dispatch.outcome.is_none() {
                    dispatch.outcome = Some(DispatchOutcome::Failed);
                }
            }
        }
        let task = &mut file.tasks[task_index];
        task.status = TaskStatus::Blocked;
        task.blocked_reason = Some("cancelled".to_string());
        task.updated_at = now.to_string();
        Ok(task.clone())
    })
}

/// Records a worker/parent message (e.g. `task_ask`). Message ids are unique.
pub fn record_message(root: &Path, message: Message) -> Result<Message, String> {
    if !valid_id(&message.message_id) {
        return Err("messageId 不合法".to_string());
    }
    if let Some(task_id) = message.task_id.as_deref() {
        if !valid_id(task_id) {
            return Err("taskId 不合法".to_string());
        }
    }
    mutate(root, |file| {
        if file
            .messages
            .iter()
            .any(|existing| existing.message_id == message.message_id)
        {
            return Err("重复的 messageId".to_string());
        }
        file.messages.push(message.clone());
        Ok(message)
    })
}

/// First answer wins; repeating the same answer is idempotent, a different
/// answer reports `answer_conflict`.
pub fn answer_message(
    root: &Path,
    message_id: &str,
    answer: &str,
    answered_by: &str,
) -> Result<Message, String> {
    if answer.trim().is_empty() || answered_by.trim().is_empty() {
        return Err("回答与回答者不能为空".to_string());
    }
    mutate(root, |file| {
        let message = file
            .messages
            .iter_mut()
            .find(|message| message.message_id == message_id)
            .ok_or_else(|| format!("消息不存在：{message_id}"))?;
        if let Some(existing) = message.answer.as_deref() {
            if existing == answer {
                return Ok(message.clone());
            }
            return Err("answer_conflict".to_string());
        }
        message.answer = Some(answer.to_string());
        message.answered_by = Some(answered_by.to_string());
        Ok(message.clone())
    })
}

pub fn create_gate(root: &Path, gate: Gate) -> Result<Gate, String> {
    if !valid_id(&gate.gate_id) || !valid_id(&gate.task_id) {
        return Err("gateId 或 taskId 不合法".to_string());
    }
    if gate.question.trim().is_empty() {
        return Err("决策门问题不能为空".to_string());
    }
    mutate(root, |file| {
        if file
            .gates
            .iter()
            .any(|existing| existing.gate_id == gate.gate_id)
        {
            return Err("重复的 gateId".to_string());
        }
        if !file.tasks.iter().any(|task| task.task_id == gate.task_id) {
            return Err(format!("任务不存在：{}", gate.task_id));
        }
        let gate = Gate {
            resolution: None,
            answered_by: None,
            ..gate
        };
        file.gates.push(gate.clone());
        Ok(gate)
    })
}

/// First resolution wins; repeating the same answer is idempotent, a different
/// answer reports `answer_conflict`. Permission approvals are not gates and
/// have no MCP tool.
pub fn resolve_gate(
    root: &Path,
    gate_id: &str,
    answer: &str,
    answered_by: &str,
) -> Result<Gate, String> {
    if answer.trim().is_empty() || answered_by.trim().is_empty() {
        return Err("决议与回答者不能为空".to_string());
    }
    mutate(root, |file| {
        let gate = file
            .gates
            .iter_mut()
            .find(|gate| gate.gate_id == gate_id)
            .ok_or_else(|| format!("决策门不存在：{gate_id}"))?;
        if let Some(existing) = gate.resolution.as_deref() {
            if existing == answer {
                return Ok(gate.clone());
            }
            return Err("answer_conflict".to_string());
        }
        if !gate.options.is_empty() && !gate.options.iter().any(|option| option == answer) {
            return Err("决议不在选项中".to_string());
        }
        gate.resolution = Some(answer.to_string());
        gate.answered_by = Some(answered_by.to_string());
        Ok(gate.clone())
    })
}

#[tauri::command]
pub fn orchestration_list() -> Result<OrchestrationFile, String> {
    load(&crate::data_root()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-orch-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn dispatch_ready(
        root: &Path,
        task_id: &str,
        dispatch_id: &str,
        key: &str,
    ) -> Result<Dispatch, String> {
        mark_ready(root, task_id, "2")?;
        dispatch_task(
            root,
            dispatch_id,
            task_id,
            "claude-code",
            "child-thread",
            key,
            Some("requested-model".to_string()),
            Some("effective-model".to_string()),
            "3",
        )
    }

    #[test]
    fn task_moves_pending_ready_dispatched_completed_and_rejects_stale_duplicate_reports() {
        let root = temp_root("lifecycle");
        let task = create_task(&root, "t1", "do work", Some("parent".to_string()), "1").unwrap();
        assert_eq!(task.status, TaskStatus::Pending);
        // Dispatching before ready is rejected.
        assert!(
            dispatch_task(&root, "d1", "t1", "claude", "child", "k1", None, None, "2").is_err()
        );
        let dispatch = dispatch_ready(&root, "t1", "d1", "k1").unwrap();
        assert_eq!(dispatch.attempt, 1);
        assert_eq!(dispatch.requested.as_deref(), Some("requested-model"));
        assert_eq!(dispatch.effective.as_deref(), Some("effective-model"));
        let task = complete_dispatch(
            &root,
            "t1",
            "d1",
            DispatchOutcome::Succeeded,
            Some("done".to_string()),
            "4",
        )
        .unwrap();
        assert_eq!(task.status, TaskStatus::Completed);
        assert_eq!(task.result.as_deref(), Some("done"));

        // Duplicate report and mismatched pair are rejected.
        assert!(
            complete_dispatch(&root, "t1", "d1", DispatchOutcome::Succeeded, None, "5").is_err()
        );
        assert!(
            complete_dispatch(&root, "t2", "d1", DispatchOutcome::Succeeded, None, "5").is_err()
        );
        // Duplicate dispatch idempotency key is rejected on retry.
        let file = load(&root).unwrap();
        assert_eq!(file.tasks.len(), 1);
        assert_eq!(file.dispatches.len(), 1);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn three_consecutive_failures_open_circuit_and_block_task() {
        let root = temp_root("circuit");
        create_task(&root, "t1", "work", None, "1").unwrap();
        for (index, dispatch_id) in ["d1", "d2", "d3"].iter().enumerate() {
            let _ = dispatch_ready(&root, "t1", dispatch_id, &format!("k{index}")).unwrap();
            let task =
                complete_dispatch(&root, "t1", dispatch_id, DispatchOutcome::Failed, None, "4")
                    .unwrap();
            if index < 2 {
                assert_eq!(task.status, TaskStatus::Failed);
                assert_eq!(task.consecutive_failures as usize, index + 1);
            } else {
                assert_eq!(task.status, TaskStatus::Blocked);
                assert_eq!(task.blocked_reason.as_deref(), Some("circuit_open"));
                assert_eq!(task.consecutive_failures, 3);
            }
        }
        assert!(mark_ready(&root, "t1", "9").is_err());
        // Duplicate idempotency key on a ready retry is rejected.
        create_task(&root, "t2", "work2", None, "1").unwrap();
        dispatch_ready(&root, "t2", "a1", "same").unwrap();
        complete_dispatch(&root, "t2", "a1", DispatchOutcome::Failed, None, "4").unwrap();
        mark_ready(&root, "t2", "5").unwrap();
        assert!(
            dispatch_task(&root, "a2", "t2", "claude", "child", "same", None, None, "6").is_err()
        );
        // Re-using a dispatch id is rejected too.
        assert!(
            dispatch_task(&root, "a1", "t2", "claude", "child", "other", None, None, "6").is_err()
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn missing_worker_done_fails_but_unverifiable_blocks_without_failure_count() {
        let root = temp_root("settle");
        create_task(&root, "t1", "work", None, "1").unwrap();
        dispatch_ready(&root, "t1", "d1", "k1").unwrap();
        let task =
            settle_turn_without_done(&root, "t1", "d1", TurnSettlement::Unverifiable, "4").unwrap();
        assert_eq!(task.status, TaskStatus::Blocked);
        assert_eq!(task.blocked_reason.as_deref(), Some("unverifiable"));
        assert_eq!(task.consecutive_failures, 0);
        // A blocked task does not accept further reports.
        assert!(
            complete_dispatch(&root, "t1", "d1", DispatchOutcome::Succeeded, None, "5").is_err()
        );

        create_task(&root, "t2", "work", None, "1").unwrap();
        dispatch_ready(&root, "t2", "d2", "k2").unwrap();
        let task =
            settle_turn_without_done(&root, "t2", "d2", TurnSettlement::ExitedWithoutDone, "4")
                .unwrap();
        assert_eq!(task.status, TaskStatus::Failed);
        assert_eq!(task.failure_reason.as_deref(), Some("missing_worker_done"));
        let file = load(&root).unwrap();
        let dispatch = file
            .dispatches
            .iter()
            .find(|dispatch| dispatch.dispatch_id == "d2")
            .unwrap();
        assert_eq!(dispatch.outcome, Some(DispatchOutcome::Failed));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn gates_and_asks_take_the_first_answer_and_report_conflicts() {
        let root = temp_root("gates");
        create_task(&root, "t1", "work", None, "1").unwrap();
        let gate = create_gate(
            &root,
            Gate {
                gate_id: "g1".to_string(),
                task_id: "t1".to_string(),
                question: "Use A or B?".to_string(),
                options: vec!["A".to_string(), "B".to_string()],
                resolution: Some("ignored".to_string()),
                answered_by: None,
            },
        )
        .unwrap();
        assert_eq!(gate.resolution, None);
        assert!(resolve_gate(&root, "g1", "C", "user").is_err());
        let resolved = resolve_gate(&root, "g1", "A", "user").unwrap();
        assert_eq!(resolved.resolution.as_deref(), Some("A"));
        assert_eq!(resolved.answered_by.as_deref(), Some("user"));
        assert_eq!(
            resolve_gate(&root, "g1", "A", "other")
                .unwrap()
                .resolution
                .as_deref(),
            Some("A")
        );
        assert_eq!(
            resolve_gate(&root, "g1", "B", "user").unwrap_err(),
            "answer_conflict"
        );
        assert!(create_gate(
            &root,
            Gate {
                gate_id: "g1".to_string(),
                task_id: "t1".to_string(),
                question: "dup".to_string(),
                options: vec![],
                resolution: None,
                answered_by: None,
            }
        )
        .is_err());

        let message = record_message(
            &root,
            Message {
                message_id: "m1".to_string(),
                dispatch_id: Some("d1".to_string()),
                task_id: Some("t1".to_string()),
                kind: "ask".to_string(),
                body: "Which branch?".to_string(),
                answer: None,
                answered_by: None,
            },
        )
        .unwrap();
        assert_eq!(message.kind, "ask");
        assert!(record_message(&root, message.clone()).is_err());
        assert_eq!(
            answer_message(&root, "m1", "main", "parent")
                .unwrap()
                .answer
                .as_deref(),
            Some("main")
        );
        assert_eq!(
            answer_message(&root, "m1", "main", "parent")
                .unwrap()
                .answer
                .as_deref(),
            Some("main")
        );
        assert_eq!(
            answer_message(&root, "m1", "other", "parent").unwrap_err(),
            "answer_conflict"
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn persistence_round_trip_versions_corrupt_and_size_caps() {
        let root = temp_root("persist");
        create_task(&root, "t1", "work", None, "1").unwrap();
        let loaded = load(&root).unwrap();
        assert_eq!(loaded.version, VERSION);
        assert_eq!(loaded.tasks.len(), 1);

        let path = orchestration_path(&root);
        crate::persist::save_json(
            &path,
            &serde_json::json!({"version": 9, "tasks": []}),
            MAX_BYTES,
        )
        .unwrap();
        assert!(load(&root).is_err());
        fs::write(&path, b"{broken").unwrap();
        assert!(load(&root).is_err());
        let backup = fs::read_dir(&root).unwrap().flatten().any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with(CORRUPT_PREFIX)
        });
        assert!(backup);
        fs::write(&path, vec![b' '; MAX_BYTES + 1]).unwrap();
        assert!(load(&root).is_err());
        fs::remove_dir_all(root).ok();
    }
}
