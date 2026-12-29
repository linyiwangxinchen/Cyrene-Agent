//! Private, opt-in foreground transport. No keyboard hook. No window handles
//! or unbounded key sequences supplied by the model.
use super::{Result, authorization_pending, emit, interactive_desktop, probe, win};
use freefall_client_core::{
    backend::Input,
    lines::{Line, parse},
    plan::{Mapping, PlannedEvent, plan},
    privacy::TargetBinding,
    protocol::Mode,
};
use serde_json::json;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use windows::Win32::{
    Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, POINT, WPARAM},
    System::{
        Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        DataExchange::*,
        LibraryLoader::GetModuleHandleW,
        Memory::*,
    },
    UI::{Accessibility::*, WindowsAndMessaging::*},
};

static ROOT: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
static ENABLED: AtomicBool = AtomicBool::new(false);
static PAUSED: AtomicBool = AtomicBool::new(false);
static RESET: AtomicBool = AtomicBool::new(false);
pub fn enabled() -> bool {
    ENABLED.load(Ordering::Acquire)
}
pub fn cancel() {
    win::input::CANCEL.store(true, Ordering::Release);
}
pub fn pause(value: bool) {
    RESET.store(true, Ordering::Release);
    PAUSED.store(value, Ordering::Release);
}
pub fn check() -> Result<()> {
    if win::input::CANCEL.load(Ordering::Acquire) {
        return Err("takeover".into());
    }
    if PAUSED.load(Ordering::Acquire) || authorization_pending() {
        return Err("secure_desktop".into());
    }
    interactive_desktop()
}

thread_local! { static ORIGIN: std::cell::Cell<Option<(i32,i32)>> = const { std::cell::Cell::new(None) }; }
unsafe extern "system" fn mouse(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    // Only count physical movement relative to the last injected position.
    // Pass it straight through; never suppress the user's events.
    if code == HC_ACTION as i32 && wp.0 as u32 == WM_MOUSEMOVE {
        let m = unsafe { &*(lp.0 as *const MSLLHOOKSTRUCT) };
        let to = (m.pt.x, m.pt.y);
        let reset = RESET.swap(false, Ordering::AcqRel);
        let mut origin = ORIGIN.get().unwrap_or(to);
        let stop = super::input_guard::take_over(
            &mut origin,
            to,
            m.flags & 1 != 0,
            reset || PAUSED.load(Ordering::Acquire),
        );
        ORIGIN.set(Some(origin));
        if stop {
            cancel();
            unsafe { PostQuitMessage(0) };
        }
    }
    unsafe { CallNextHookEx(None, code, wp, lp) }
}
pub fn start() -> Result<()> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || unsafe {
        let mut p = POINT::default();
        if GetCursorPos(&mut p).is_err() {
            return;
        }
        ORIGIN.set(Some((p.x, p.y)));
        let Ok(module) = GetModuleHandleW(None) else {
            return;
        };
        let Ok(hook) = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), Some(module.into()), 0) else {
            return;
        };
        if tx.send(()).is_err() {
            return;
        }
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            DispatchMessageW(&msg);
        }
        cancel();
        let _ = UnhookWindowsHookEx(hook);
        emit(json!({"error":"takeover"}));
    });
    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|_| "monitor")?;
    ENABLED.store(true, Ordering::Release);
    Ok(())
}

// Only activate the root of the *visible fragment* offered on this monitor.
pub fn activate(t: TargetBinding, at: [i32; 2]) -> Result<()> {
    check()?;
    unsafe {
        let root = GetAncestor(WindowFromPoint(POINT { x: at[0], y: at[1] }), GA_ROOT);
        if root.0.is_null()
            || probe::owner_of(root).0 != t.pid
            || probe::start_time(t.pid) != Some(t.start_time)
        {
            return Err("target".into());
        }
        if GetForegroundWindow() != root {
            let _ = SetForegroundWindow(root);
            for _ in 0..12 {
                if GetForegroundWindow() == root {
                    break;
                }
                thread::sleep(Duration::from_millis(12));
            }
        }
        // Windows may reserve foreground activation for the last interactive
        // process. Show the verified root without synthesizing an Alt key or
        // an extra click. A subsequent, explicitly planned click can focus it.
        if GetForegroundWindow() != root && super::raise_without_focus(root, t) != Some(true) {
            return Err("focus".into());
        }
        ROOT.store(root.0 as isize, Ordering::Release);
        Ok(())
    }
}
// Only a per-process opaque comparison token leaves the helper. Never
// return field text, names, raw accessibility ids or clipboard contents.
#[derive(Clone, Copy, PartialEq)]
pub struct Focus {
    pub rect: [i32; 4],
    pub token: u64,
    pub editor: bool,
}
pub fn focus(t: TargetBinding, edit: bool, hit: Option<[i32; 2]>) -> Option<Focus> {
    use std::hash::{BuildHasher, RandomState};
    static SEED: std::sync::OnceLock<RandomState> = std::sync::OnceLock::new();
    unsafe {
        let root = GetForegroundWindow();
        if root.0 as isize != ROOT.load(Ordering::Acquire) || probe::owner_of(root).0 != t.pid {
            return None;
        }
        let uia: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let el = uia.GetFocusedElement().ok()?;
        if !el.CurrentHasKeyboardFocus().ok()?.as_bool()
            || el.CurrentIsPassword().ok()?.as_bool()
            || el.CurrentIsOffscreen().ok()?.as_bool()
            || !el.CurrentIsEnabled().ok()?.as_bool()
        {
            return None;
        }
        let r = el.CurrentBoundingRectangle().ok()?;
        let [x, y] = hit.unwrap_or([(r.left + r.right) / 2, (r.top + r.bottom) / 2]);
        if x < r.left
            || x >= r.right
            || y < r.top
            || y >= r.bottom
            || GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) != root
        {
            return None;
        }
        if edit {
            let ty = el.CurrentControlType().ok()?;
            if ty != UIA_EditControlTypeId && ty != UIA_DocumentControlTypeId {
                return None;
            }
            if let Ok(value) =
                el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                if value.CurrentIsReadOnly().ok()?.as_bool() {
                    return None;
                }
            } else if ty == UIA_DocumentControlTypeId && el.CurrentProcessId().ok()? as u32 != t.pid
            {
                return None;
            }
        }
        let ty = el.CurrentControlType().ok()?;
        let value = if ty == UIA_EditControlTypeId {
            el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .ok()
                .and_then(|v| v.CurrentValue().ok())
                .map(|v| v.to_string())
        } else {
            None
        };
        let editor = value.is_some();
        let token = SEED.get_or_init(RandomState::new).hash_one((
            el.CurrentProcessId().ok()?,
            ty.0,
            el.CurrentAutomationId().ok().map(|id| id.to_string()),
            el.CurrentName().ok().map(|n| n.to_string()),
            value,
        ));
        Some(Focus {
            rect: [r.left, r.top, r.right, r.bottom],
            token,
            editor,
        })
    }
}

// Borrow the clipboard only for plain, reconstructible text. Leave images,
// file lists, private formats and a concurrent user copy entirely untouched.
struct Clip(HWND);
impl Drop for Clip {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}
struct Lock;
impl Drop for Lock {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}
struct Block(HGLOBAL);
impl Drop for Block {
    fn drop(&mut self) {
        unsafe {
            let _ = GlobalFree(Some(self.0));
        }
    }
}
impl Block {
    unsafe fn copy(ptr: *const u8, len: usize) -> Option<Self> {
        unsafe {
            let block = Self(GlobalAlloc(GMEM_MOVEABLE, len).ok()?);
            let dst = GlobalLock(block.0) as *mut u8;
            if dst.is_null() {
                return None;
            }
            std::ptr::copy_nonoverlapping(ptr, dst, len);
            let _ = GlobalUnlock(block.0);
            Some(block)
        }
    }
    fn give(self) -> bool {
        if unsafe { SetClipboardData(13, Some(HANDLE(self.0.0))) }.is_err() {
            return false;
        }
        std::mem::forget(self);
        true
    }
}
struct Paste {
    owner: Clip,
    before: Option<Block>,
    seq: u32,
    pending: bool,
}
impl Paste {
    fn borrow(text: &str) -> Option<Self> {
        unsafe {
            let owner = Clip(
                CreateWindowExW(
                    Default::default(),
                    windows::core::w!("STATIC"),
                    None,
                    Default::default(),
                    0,
                    0,
                    0,
                    0,
                    Some(HWND_MESSAGE),
                    None,
                    None,
                    None,
                )
                .ok()?,
            );
            OpenClipboard(Some(owner.0)).ok()?;
            let lock = Lock;
            let mut f = EnumClipboardFormats(0);
            let empty = f == 0;
            while f != 0 {
                if !matches!(f, 1 | 7 | 13 | 16) {
                    return None;
                }
                f = EnumClipboardFormats(f);
            }
            let before = if empty {
                None
            } else {
                let h = HGLOBAL(GetClipboardData(13).ok()?.0);
                let n = GlobalSize(h);
                if n == 0 || n > 8 * 1024 * 1024 {
                    return None;
                }
                let old = GlobalLock(h) as *const u8;
                if old.is_null() {
                    return None;
                }
                let data = Block::copy(old, n);
                let _ = GlobalUnlock(h);
                Some(data?)
            };
            let data = super::input_guard::clipboard_text(text);
            let next = Block::copy(data.as_ptr().cast(), data.len() * 2)?;
            EmptyClipboard().ok()?;
            if !next.give() {
                if let Some(old) = before {
                    old.give();
                }
                return None;
            }
            let seq = GetClipboardSequenceNumber();
            drop(lock);
            Some(Self {
                owner,
                before,
                seq,
                pending: true,
            })
        }
    }
}
impl Paste {
    fn restore(&mut self) -> bool {
        for _ in 0..30 {
            unsafe {
                if OpenClipboard(Some(self.owner.0)).is_ok() {
                    let _lock = Lock;
                    self.pending = false;
                    return super::input_guard::restore(
                        self.seq,
                        GetClipboardSequenceNumber(),
                        &mut self.before,
                        |old| EmptyClipboard().is_ok() && old.is_none_or(Block::give),
                    );
                }
            }
            thread::sleep(Duration::from_millis(8));
        }
        false
    }
}
impl Drop for Paste {
    fn drop(&mut self) {
        if self.pending {
            self.restore();
        }
    }
}

pub fn dispatch(
    t: TargetBinding,
    map: &Mapping,
    line: &str,
    hit: Option<[i32; 2]>,
    prior: Option<Focus>,
) -> Result<()> {
    let mut driver = win::input::WinInput::default();
    let mut send = |events: &[PlannedEvent]| -> Result<()> {
        check()?;
        let root = probe::hwnd(ROOT.load(Ordering::Acquire));
        let activating = events
            .iter()
            .any(|e| matches!(e, PlannedEvent::MouseDown { .. }));
        if (!activating && unsafe { GetForegroundWindow() } != root)
            || probe::owner_of(root).0 != t.pid
        {
            return Err("focus".into());
        }
        for event in events {
            if let PlannedEvent::MouseMove { x, y } = event {
                let p = POINT {
                    x: x.floor() as i32,
                    y: y.floor() as i32,
                };
                if unsafe { GetAncestor(WindowFromPoint(p), GA_ROOT) } != root {
                    return Err("off_target_window".into());
                }
            }
        }
        driver
            .post(events, Mode::Drive, Some(t))
            .map(|_| ())
            .map_err(|e| {
                if e.contains("off_target") {
                    e
                } else {
                    "not_delivered".into()
                }
            })
    };
    let cmd = parse(line)?;
    if let Some([x, y]) = hit {
        use freefall_client_core::lines::Button;
        send(&[
            PlannedEvent::MouseMove {
                x: x as f64,
                y: y as f64,
            },
            PlannedEvent::MouseDown {
                button: Button::Left,
            },
            PlannedEvent::MouseUp {
                button: Button::Left,
            },
        ])?;
        if !matches!(cmd, Line::TypeElement { .. }) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(65));
    }
    match cmd {
        Line::Type { ref text } | Line::TypeElement { ref text, .. } => {
            let rect = focus(t, true, hit).ok_or("secure_field")?;
            if hit.is_none() && prior != Some(rect) {
                return Err("focus".into());
            }
            if !text.is_ascii()
                && let Some(mut paste) = Paste::borrow(text)
            {
                if focus(t, true, hit) != Some(rect) {
                    return Err("focus".into());
                }
                // Check after UIA, just before dispatch. Another copy must
                // never be pasted in place of the user's command. No keys
                // have been sent yet, so Unicode remains a safe fallback.
                if unsafe { GetClipboardSequenceNumber() } == paste.seq {
                    send(&plan(&parse("press ctrl+v")?, map)?)?;
                    thread::sleep(Duration::from_millis(110));
                    if !paste.restore() {
                        return Err("clipboard_restore".into());
                    }
                    return Ok(());
                }
                paste.pending = false;
            }
            send(&[PlannedEvent::Unicode { text: text.clone() }])
        }
        Line::Press { .. } => {
            if prior.is_none() || focus(t, false, None) != prior {
                return Err("focus".into());
            }
            send(&plan(&cmd, map)?)
        }
        _ => send(&plan(&cmd, map)?),
    }
}
