// Cyrene's changes to Kalino 0.2.1 (Apache-2.0). This file is linked only into
// the Windows host. The agent stays inside a non-inheritable kill-on-close job.
use serde_json::Value;
use std::io::Write;
use std::sync::{mpsc, Mutex, OnceLock};

static INIT: OnceLock<Value> = OnceLock::new();
static INPUT: OnceLock<Mutex<mpsc::Receiver<String>>> = OnceLock::new();

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(attrs: usize, name: usize) -> isize;
    fn SetInformationJobObject(job: isize, class: u32, limits: *const u64, size: u32) -> i32;
    fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
    fn GetStdHandle(which: u32) -> *mut std::ffi::c_void;
    fn GetCurrentProcess() -> isize;
}

pub fn init() {
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 144 bytes on Windows x64.
    // The process owns the sole handle for its entire lifetime.
    unsafe {
        let job = CreateJobObjectW(0, 0);
        let mut limits = [0u64; 18];
        limits[2] = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if job == 0
            || SetInformationJobObject(job, 9, limits.as_ptr(), 144) == 0
            || AssignProcessToJobObject(job, GetCurrentProcess()) == 0
        {
            std::process::exit(41)
        }
    }
    let mut first = String::new();
    use std::io::BufRead;
    use std::os::windows::io::FromRawHandle;
    // Do not hold Rust's global stdin lock during Kalino's terminal probes.
    let mut input = std::io::BufReader::new(unsafe {
        std::fs::File::from_raw_handle(GetStdHandle(-10i32 as u32))
    });
    input.read_line(&mut first).unwrap_or_default();
    let Ok(value) = serde_json::from_str::<Value>(&first) else {
        std::process::exit(42)
    };
    if value["nonce"].as_str().unwrap_or("").len() != 36 {
        std::process::exit(42)
    }
    let _ = INIT.set(value);
    let (tx, rx) = mpsc::sync_channel(1);
    let _ = INPUT.set(Mutex::new(rx));
    std::thread::spawn(move || {
        for line in input.lines() {
            if line.is_err() || tx.try_send(line.unwrap_or_default()).is_err() {
                break;
            }
        }
        std::process::exit(43);
    });
}

pub fn field(name: &str) -> String {
    INIT.get()
        .and_then(|v| v[name].as_str())
        .unwrap_or("")
        .to_owned()
}

// Never treat output from a model, screen or terminal as a reply.
pub fn emit(state: &str, label: &str, detail: Value) {
    let event = serde_json::json!({"state":state,"label":label,"detail":detail});
    let mut out = std::io::stdout().lock();
    if writeln!(
        out,
        "
{}{}",
        field("nonce"),
        event
    )
    .is_err()
        || out.flush().is_err()
    {
        std::process::exit(43);
    }
}

#[cfg(test)]
pub fn simulate_reply() {
    let _ = INIT.set(serde_json::json!({"nonce":"test-only"}));
    let (tx, rx) = mpsc::sync_channel(1);
    let _ = INPUT.set(Mutex::new(rx));
    tx.send(String::from("allow:1")).unwrap();
}

pub fn ask(why: &str, step: &kalino_base::protocol::Step, window: &str, kinds: Vec<&str>) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SERIAL: AtomicU64 = AtomicU64::new(1);
    let id = SERIAL.fetch_add(1, Ordering::Relaxed);
    emit(
        "Approval",
        &step.label,
        serde_json::json!({"id":id,"why":why,"window":window,
        "target":step.target,"kinds":kinds,"action":step.kind}),
    );
    let answer = INPUT
        .get()
        .unwrap()
        .lock()
        .unwrap()
        .recv_timeout(std::time::Duration::from_secs(90));
    if answer.ok().as_deref() != Some(&format!("allow:{}", id)) {
        std::process::exit(44);
    }
}
