//! Cyrene's private Windows entry for Freefall 0.3.1. No network, credentials,
//! or persisted screen frames. Foreground control requires explicit opt-in.
mod foreground;
mod input_guard;
use data_encoding::BASE64;
use freefall_client_core::{
    Client, ClientConfig,
    backend::Capture,
    lines::{Line, parse},
    media,
    plan::Mapping,
    privacy::{
        CaptureScope, TargetBinding, hidden_rects, plan_capture, private_display, visible_parts,
    },
    protocol::{Mode, encode, ev},
    transport::{Incoming, MemTransport, Transport, mem_pair},
};
use freefall_gate::{Action, Command, Platform, Rules};
use freefall_windows::{
    CLIENT_NAME,
    win::{self, probe},
    winlist,
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead, Write},
    sync::mpsc,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, String>;
// Never switch to (or take screenshots of) another input desktop. A secure
// prompt is not a missing window that should be retried by the model.
fn interactive_desktop() -> Result<()> {
    use windows::Win32::{
        Foundation::HANDLE,
        System::{StationsAndDesktops::*, Threading::GetCurrentThreadId},
    };
    let mut active = 0i32;
    // SAFETY: GetThreadDesktop returns a borrowed handle. UOI_IO writes
    // one BOOL. We do not open or interact with the secure desktop.
    unsafe {
        let own = GetThreadDesktop(GetCurrentThreadId()).map_err(|_| "secure_desktop")?;
        GetUserObjectInformationW(
            HANDLE(own.0),
            UOI_IO,
            Some((&mut active as *mut i32).cast()),
            4,
            None,
        )
        .map_err(|_| "secure_desktop")?;
    }
    if active == 0 {
        return Err("secure_desktop".into());
    }
    Ok(())
}

// Verify an ordinary, focused search input on this process. Field values
// never leave the helper; a submit requires an exact read-back. This cannot
// authorize Return in arbitrary text fields or a different application.
fn search_box(binding: TargetBinding, expected: &str) -> Option<[i32; 4]> {
    use windows::Win32::{
        Foundation::POINT,
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::{Accessibility::*, WindowsAndMessaging::*},
    };
    // SAFETY: COM initialized by win::init. Read-only UIA and owner checks.
    unsafe {
        if probe::pid_of(GetForegroundWindow()) != binding.pid {
            return None;
        }
        let uia: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let el = uia.GetFocusedElement().ok()?;
        if el.CurrentProcessId().ok()? as u32 != binding.pid
            || !el.CurrentHasKeyboardFocus().ok()?.as_bool()
            || el.CurrentIsPassword().ok()?.as_bool()
            || el.CurrentIsOffscreen().ok()?.as_bool()
            || !el.CurrentIsEnabled().ok()?.as_bool()
            || el.CurrentControlType().ok()? != UIA_EditControlTypeId
        {
            return None;
        }
        let name = el.CurrentName().ok()?.to_string().to_lowercase();
        if !["搜索", "查找", "搜尋", "搜索栏", "検索", "search", "find"]
            .iter()
            .any(|label| name.contains(label))
        {
            return None;
        }
        let r = el.CurrentBoundingRectangle().ok()?;
        if r.right <= r.left
            || r.bottom <= r.top
            || probe::pid_of(WindowFromPoint(POINT {
                x: (r.left + r.right) / 2,
                y: (r.top + r.bottom) / 2,
            })) != binding.pid
        {
            return None;
        }
        let value = el
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .ok()?;
        if value.CurrentIsReadOnly().ok()?.as_bool()
            || value.CurrentValue().ok()?.to_string() != expected
        {
            return None;
        }
        Some([r.left, r.top, r.right, r.bottom])
    }
}
fn emit(v: Value) {
    let mut out = io::stdout().lock();
    if writeln!(out, "{v}").and_then(|_| out.flush()).is_err() {
        std::process::exit(1);
    }
}
fn id(t: TargetBinding) -> String {
    format!("{}-{}", t.pid, t.start_time)
}
fn targets() -> Vec<(TargetBinding, String, String)> {
    let windows = probe::windows();
    let mut seen = HashSet::new();
    windows
        .iter()
        .filter_map(|(hwnd, w)| {
            if !w.on_screen || !seen.insert(w.owner.pid) {
                return None;
            }
            let name = probe::image_path(w.owner.pid)?
                .rsplit(['\\', '/'])
                .next()?
                .to_owned();
            let stem = name.to_ascii_lowercase();
            let stem = stem.trim_end_matches(".exe");
            if matches!(
                stem,
                "cyrene"
                    | "electron"
                    | "cyrene-freefall"
                    | "explorer"
                    | "cmd"
                    | "conhost"
                    | "powershell"
                    | "powershell_ise"
                    | "pwsh"
                    | "windowsterminal"
                    | "applicationframehost"
                    | "taskmgr"
                    | "regedit"
                    | "credentialuibroker"
                    | "consent"
                    | "logonui"
                    | "lockapp"
                    | "1password"
                    | "bitwarden"
                    | "keepass"
                    | "keepassxc"
                    | "dashlane"
                    | "lastpass"
                    | "protonpass"
                    | "systemsettings"
                    | "textinputhost"
                    | "startmenuexperiencehost"
                    | "searchhost"
                    | "searchapp"
                    | "shellexperiencehost"
            ) {
                return None;
            }
            // Respect Freefall's own refusals, including multi-program terminal hosts.
            if winlist::find_target(&windows, &name, &probe::image_path).ok()? != w.owner {
                return None;
            }
            // XAML tooltips also have HWNDs. Label the application using its
            // largest visible window, not a transient popup above it.
            let title_hwnd = windows
                .iter()
                .filter(|(_, other)| other.owner == w.owner && other.on_screen)
                .max_by_key(|(_, other)| (other.rect[2] * other.rect[3]) as u64)
                .map(|(handle, _)| *handle)
                .unwrap_or(*hwnd);
            Some((
                w.owner,
                name,
                probe::title(title_hwnd).chars().take(100).collect(),
            ))
        })
        .take(100)
        .collect()
}

// A fixed shell action, never a model-provided point, HWND or key combination.
// Only the actual Start control on the shell's taskbar can be invoked. The
// menu is read through normal masked observations, not a shell input backend.
fn start_button() -> Option<(
    [i32; 2],
    windows::Win32::UI::Accessibility::IUIAutomationElement,
)> {
    use windows::Win32::{
        Foundation::POINT,
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            Variant::VARIANT,
        },
        UI::{Accessibility::*, WindowsAndMessaging::*},
    };
    // SAFETY: COM is initialized by win::init. All returned handles are
    // borrowed; no pointer to window data is retained across requests.
    unsafe {
        let tray = FindWindowW(windows::core::w!("Shell_TrayWnd"), None).ok()?;
        let owner = probe::pid_of(GetShellWindow());
        if owner == 0 || probe::pid_of(tray) != owner {
            return None;
        }
        let uia: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let bar = uia.ElementFromHandle(tray).ok()?;
        let button = ["StartButton", "Start"].into_iter().find_map(|id| {
            let condition = uia
                .CreatePropertyCondition(UIA_AutomationIdPropertyId, &VARIANT::from(id))
                .ok()?;
            bar.FindFirst(TreeScope_Descendants, &condition).ok()
        })?;
        if button.CurrentProcessId().ok()? as u32 != owner
            || !button.CurrentIsEnabled().ok()?.as_bool()
            || button.CurrentIsOffscreen().ok()?.as_bool()
        {
            return None;
        }
        let r = button.CurrentBoundingRectangle().ok()?;
        if r.right <= r.left || r.bottom <= r.top {
            return None;
        }
        let x = r.left + (r.right - r.left) / 2;
        let y = r.top + (r.bottom - r.top) / 2;
        if GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) != tray {
            return None;
        }
        Some(([x, y], button))
    }
}

fn menu_foreground() -> bool {
    // SAFETY: foreground window query only.
    let pid =
        probe::pid_of(unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() });
    probe::image_path(pid).is_some_and(|p| {
        p.to_ascii_lowercase()
            .ends_with("\\startmenuexperiencehost.exe")
    })
}

fn menu_visible() -> bool {
    use windows::Win32::UI::Accessibility::*;
    // With background input the menu can outlive its foreground activation.
    // Query only the actual shell button; never synthesize a global Escape.
    menu_foreground()
        || start_button().is_some_and(|(_, button)| unsafe {
            button
                .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .and_then(|toggle| toggle.CurrentToggleState())
                .ok()
                == Some(ToggleState_On)
        })
}

fn change_start(expected: [i32; 2], dismiss: bool) -> Result<Value> {
    use windows::Win32::UI::Accessibility::*;
    if authorization_pending() || menu_visible() != dismiss {
        return Ok(json!({"changed":true}));
    }
    let Some((point, button)) = start_button().filter(|(p, _)| *p == expected) else {
        return Ok(json!({"changed":true}));
    };
    // SAFETY: re-resolved the same Start button. Do not fall back to a second
    // invocation if the first one fails with an uncertain delivery status.
    unsafe {
        if let Ok(toggle) =
            button.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
        {
            let before = if dismiss {
                ToggleState_On
            } else {
                ToggleState_Off
            };
            if toggle.CurrentToggleState().map_err(|_| "unsupported")? != before {
                return Ok(json!({"changed":true}));
            }
            toggle.Toggle().map_err(|_| "unsupported")?;
        } else if let Ok(invoke) =
            button.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
        {
            if menu_foreground() != dismiss {
                return Ok(json!({"changed":true}));
            }
            invoke.Invoke().map_err(|_| "unsupported")?;
        } else {
            return Ok(json!({"unavailable":true}));
        }
    }
    Ok(json!({"ok":true,"point":point}))
}

fn authorization_pending() -> bool {
    // Only detect presence. Never inspect or interact with the prompt.
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::FindWindowW(
            windows::core::w!("$$$Secure UAP Dummy Window Class For Interim Dialog"),
            None,
        )
        .is_ok()
    }
}

fn foreground() -> isize {
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow().0 as isize }
}

// A shell launch can leave its new window entirely behind a maximized app.
// Only a single, newly visible top-level window of the verified executable
// may be raised once. Never activate, restore, move or resize a window.
struct LaunchView {
    existing: HashSet<isize>,
    foreground: isize,
    since: Instant,
}

impl LaunchView {
    fn snapshot() -> Option<Self> {
        let foreground = foreground();
        if foreground == 0 {
            return None;
        }
        Some(Self {
            existing: probe::raw_windows().into_iter().map(|w| w.hwnd).collect(),
            foreground,
            since: Instant::now(),
        })
    }

    fn eligible(&self) -> bool {
        // Respect a switch to another existing window. A session-wide last
        // input timestamp also changes on unrelated events and is not proof
        // of takeover. No keyboard/mouse hook or activation is needed.
        let active = foreground();
        active != 0
            && self.since.elapsed() < Duration::from_secs(12)
            && (active == self.foreground || !self.existing.contains(&active))
            && !authorization_pending()
    }

    fn reveal(&self, req: &Value) -> Option<bool> {
        use windows::Win32::UI::WindowsAndMessaging::*;
        if !self.eligible() {
            return None;
        }
        let expected = req["executable"].as_str()?;
        let aliases = req["processes"].as_array()?;
        let store = req["store"].as_str();
        let valid = targets();
        let mut candidates = probe::raw_windows().into_iter().filter_map(|w| {
            if !w.on_screen()
                || w.tool
                || w.excluded_from_capture
                || self.existing.contains(&w.hwnd)
            {
                return None;
            }
            let hwnd = probe::hwnd(w.hwnd);
            if unsafe { GetAncestor(hwnd, GA_ROOTOWNER) } != hwnd {
                return None;
            }
            let pid = winlist::owner(&w).0;
            let (owner, name, _) = valid.iter().find(|(owner, _, _)| owner.pid == pid)?;
            if !aliases
                .iter()
                .any(|v| v.as_str().is_some_and(|s| name.eq_ignore_ascii_case(s)))
            {
                return None;
            }
            let path = probe::image_path(pid)?;
            if !same_executable(&path, expected, store) {
                return None;
            }
            Some((hwnd, *owner))
        });
        let (hwnd, owner) = candidates.next()?;
        if candidates.next().is_some() || !self.eligible() {
            return None;
        }
        raise_without_focus(hwnd, owner)
    }
}

fn raise_without_focus(
    hwnd: windows::Win32::Foundation::HWND,
    owner: TargetBinding,
) -> Option<bool> {
    use windows::Win32::UI::WindowsAndMessaging::*;
    if probe::owner_of(hwnd).0 != owner.pid
        || probe::start_time(owner.pid)? != owner.start_time
        || authorization_pending()
        || interactive_desktop().is_err()
    {
        return None;
    }
    // HWND_TOP alone can leave a non-activating window behind the
    // foreground window. Return it to the front of the normal band in
    // two adjacent requests. Leave originally topmost windows alone.
    // SAFETY: Rechecked root window, no activation or layout changes.
    // The host must take another masked observation before acting.
    unsafe {
        let mut info = WINDOWINFO {
            cbSize: size_of::<WINDOWINFO>() as u32,
            ..Default::default()
        };
        GetWindowInfo(hwnd, &mut info).ok()?;
        if info.dwExStyle.contains(WS_EX_TOPMOST) || GetForegroundWindow() == hwnd {
            return None;
        }
        let flags =
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS;
        SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags).ok()?;
        if SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags).is_err() {
            if probe::owner_of(hwnd).0 != owner.pid {
                return None;
            }
            SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                flags & !SWP_ASYNCWINDOWPOS,
            )
            .ok()?;
        }
    }
    Some(true)
}

// A background click never activates a window. Keep a private hit-test of
// the already visible fragment, never accept a window handle or point from
// the planner. Discard this hint on observation, switch or layout change.
struct Fragment {
    root: isize,
    point: [i32; 2],
    active: isize,
    at: Instant,
}
impl Fragment {
    fn hit([x, y]: [i32; 2]) -> isize {
        use windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::*};
        // SAFETY: read-only hit test, a missing window yields a null handle.
        unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT).0 as isize }
    }
    fn capture(part: [f64; 4], owner: TargetBinding) -> Option<Self> {
        let point = [
            (part[0] + part[2] / 2.).floor() as i32,
            (part[1] + part[3] / 2.).floor() as i32,
        ];
        let root = Self::hit(point);
        if root == 0 || probe::owner_of(probe::hwnd(root)).0 != owner.pid {
            return None;
        }
        Some(Self {
            root,
            point,
            active: foreground(),
            at: Instant::now(),
        })
    }
    fn reveal(self, owner: TargetBinding) -> Option<bool> {
        use windows::Win32::UI::WindowsAndMessaging::*;
        let hwnd = probe::hwnd(self.root);
        let raw = probe::raw_windows()
            .into_iter()
            .find(|w| w.hwnd == self.root)?;
        if !raw.on_screen()
            || raw.tool
            || raw.excluded_from_capture
            || unsafe { GetAncestor(hwnd, GA_ROOTOWNER) } != hwnd
            || self.at.elapsed() > Duration::from_secs(30)
            || self.active == 0
            || self.active != foreground()
            || Self::hit(self.point) != self.root
        {
            return None;
        }
        raise_without_focus(hwnd, owner)
    }
}

fn same_executable(path: &str, expected: &str, store: Option<&str>) -> bool {
    // Windows system launchers may hand off to their packaged application.
    // In that case require a matching host-provided executable name above
    // and the Microsoft package identity under the system store directory.
    path.eq_ignore_ascii_case(expected)
        || store.is_some_and(|root| {
            let lower = path.to_ascii_lowercase();
            let Some(relative) = lower.strip_prefix(&root.to_ascii_lowercase()) else {
                return false;
            };
            let Some((package, _)) = relative.split_once('\\') else {
                return false;
            };
            package.starts_with("microsoft.") && package.ends_with("__8wekyb3d8bbwe")
        })
}

#[test]
fn only_verified_launch_paths_can_be_revealed() {
    let exe = r"C:\Program Files\Viewer\App.exe";
    assert!(same_executable(
        r"c:\program files\Viewer\app.exe",
        exe,
        None
    ));
    assert!(!same_executable(r"D:\Temp\App.exe", exe, None));
    let store = Some("C:\\Program Files\\WindowsApps\\");
    let package = r"C:\Program Files\WindowsApps\Microsoft.Viewer_1__8wekyb3d8bbwe\App.exe";
    assert!(same_executable(package, exe, store));
    assert!(!same_executable(package, exe, None));
    assert!(!same_executable(
        &package.replace("WindowsApps", "WindowsAppsFake"),
        exe,
        store
    ));
    assert!(!same_executable(
        &package.replace("8wekyb3d8bbwe", "unknown"),
        exe,
        store
    ));
}

// General input remains restricted to a pinned application. The shell,
// its search box and the desktop are never general input targets.
struct Workspace {
    capture: win::capture::WinCapture,
    points: HashMap<(String, u32), [i32; 2]>,
    offered: HashMap<(String, u32), Option<Fragment>>,
    start: Option<([i32; 2], bool)>,
    launch: Option<LaunchView>,
}
impl Workspace {
    fn observe(&mut self, mut data: Value) -> Result<Value> {
        self.offered.clear();
        self.points.clear();
        self.capture.refresh();
        let apps = targets();
        let mut screens = Vec::new();
        let mut windows = Vec::new();
        let mut bytes = 0;
        for info in self.capture.displays() {
            let display = info.id;
            let region = self.capture.display_bounds(display).ok_or("capture")?;
            let mut plan = plan_capture(&CaptureScope::FullScreen { display }, region, &[])
                .map_err(|_| "capture")?;
            plan.hide = hidden_rects(&probe::password_manager_windows_for(None), region);
            plan.hide_password_managers = true;
            let image = self.capture.grab(display, &plan)?;
            bytes += image.jpeg.len();
            if bytes > 10_000_000 {
                return Err("capture".into());
            }
            screens.push(json!({"display":display,"size":[image.width,image.height],
                "region":region,"jpeg":BASE64.encode(&image.jpeg)}));
            let mut above = plan.hide.clone();
            for w in self.capture.windows().into_iter().filter(|w| w.on_screen) {
                let Some(rect) = hidden_rects(&[w.rect], region).first().copied() else {
                    continue;
                };
                if let Some((owner, name, _)) = apps.iter().find(|(owner, _, _)| *owner == w.owner)
                {
                    let mut parts = visible_parts(rect, &above);
                    // A click-through HUD may span the entire virtual desktop.
                    // A bounding box alone does not prove occlusion. Recover a
                    // *real* hit, never a window hidden behind another owner.
                    // Keep the vault mask and the captured images unchanged.
                    let mut exposed = false;
                    if parts.is_empty() {
                        for safe in visible_parts(rect, &plan.hide) {
                            let [left, top, width, height] = safe;
                            let mut first = None;
                            // Only a hint for whether to offer a non-activating
                            // reveal. Never use this to expand the sampled point
                            // into a region, grant input or remove a mask.
                            let mut clear = safe == rect;
                            // The centre may also be behind a real window.
                            // Recover a *point*, not the entire bounding box.
                            for (dx, dy) in [
                                (0.5, 0.5),
                                (0.96, 0.5),
                                (0.04, 0.5),
                                (0.5, 0.04),
                                (0.5, 0.96),
                                (0.04, 0.04),
                                (0.96, 0.96),
                                (0.04, 0.96),
                                (0.96, 0.04),
                            ] {
                                let sample = [
                                    (left + dx * width).floor(),
                                    (top + dy * height).floor(),
                                    1.,
                                    1.,
                                ];
                                if Fragment::capture(sample, *owner).is_some() {
                                    first.get_or_insert(sample);
                                } else {
                                    clear = false;
                                }
                                if !clear && first.is_some() {
                                    break;
                                }
                            }
                            if let Some(sample) = first {
                                parts.push(sample);
                                exposed = clear;
                                break;
                            }
                        }
                    }
                    if let Some(part) = parts.iter().copied().max_by_key(|r| (r[2] * r[3]) as u64)
                        && let std::collections::hash_map::Entry::Vacant(slot) =
                            self.offered.entry((id(*owner), display))
                    {
                        let fraction =
                            parts.iter().map(|r| r[2] * r[3]).sum::<f64>() / (rect[2] * rect[3]);
                        let hint = if !exposed && fraction < 0.96 {
                            Fragment::capture(part, *owner)
                        } else {
                            None
                        };
                        let covered = hint.is_some();
                        slot.insert(hint);
                        self.points.insert(
                            (id(*owner), display),
                            [
                                (part[0] + part[2] / 2.).floor() as i32,
                                (part[1] + part[3] / 2.).floor() as i32,
                            ],
                        );
                        let x =
                            (part[0] + part[2] / 2. - region[0]) * image.width as f64 / region[2];
                        let y =
                            (part[1] + part[3] / 2. - region[1]) * image.height as f64 / region[3];
                        windows.push(json!({"id":id(*owner),"name":name,"title":"",
                            "display":display,"at":[x as u32,y as u32],"covered":covered}));
                    }
                }
                above.push(rect);
            }
        }
        if screens.is_empty() {
            return Err("capture".into());
        }
        data["authorizationPending"] = json!(authorization_pending());
        data["startVisible"] = json!(menu_visible());
        data["screens"] = Value::Array(screens);
        data["windows"] = Value::Array(windows);
        Ok(data)
    }
}

struct Desktop {
    client: Client<MemTransport>,
    peer: MemTransport,
    binding: TargetBinding,
    display: u32,
    frame: u32,
    mapping: Mapping,
    table: Value,
    rules: Rules,
    pending: Option<(Value, Command, bool)>,
    hit: Option<[i32; 2]>,
    focused: Option<foreground::Focus>,
    search: Option<([i32; 4], String)>,
}
impl Desktop {
    fn bind(target: &str, monitor: Option<u32>) -> Result<Self> {
        let (binding, name, _) = targets()
            .into_iter()
            .find(|(t, _, _)| id(*t) == target)
            .ok_or("target")?;
        let backends = win::backends(Some(binding), true)?;
        let display = monitor
            .or_else(|| {
                private_display(
                    binding,
                    &backends.capture.displays(),
                    &backends.capture.windows(),
                )
            })
            .ok_or("target")?;
        let mut cfg = ClientConfig::new(CLIENT_NAME);
        cfg.mode = Mode::Background;
        cfg.hide_password_managers = true;
        cfg.scope = CaptureScope::Private {
            display,
            binding,
            name,
        };
        let (local, mut peer) = mem_pair();
        let mut client = Client::new(cfg, local, backends);
        peer.send_text(encode(
            ev::SESSION_CREATED,
            Some("cyrene"),
            0.,
            1,
            &json!({"session":"cyrene","brain":"Cyrene"}),
        ))?;
        client.start(Duration::from_secs(2))?;
        // Background-only input never owns the user's mouse or keyboard.
        // Electron must register the stop chord before it starts this pipe.
        // Do not treat the user's ordinary typing, Esc or Alt+Tab as a stop.
        Ok(Self {
            client,
            peer,
            binding,
            display,
            frame: 0,
            mapping: Mapping {
                region: [0.; 4],
                frame: [0; 2],
            },
            table: Value::Null,
            rules: Rules::new(Platform::Windows),
            pending: None,
            hit: None,
            focused: None,
            search: None,
        })
    }
    fn check(&mut self) -> Result<()> {
        self.client.poll_user()?;
        if self.client.stopped() {
            return Err("stop".into());
        }
        if probe::start_time(self.binding.pid) != Some(self.binding.start_time) {
            return Err("target".into());
        }
        Ok(())
    }
    fn observe(&mut self) -> Result<Value> {
        self.pending = None;
        self.search = None;
        self.check()?;
        if !self.client.capture_once()? {
            return Err("capture".into());
        }
        let mut jpeg = None;
        let mut meta = Value::Null;
        while let Some(item) = self.peer.recv(Duration::ZERO)? {
            match item {
                Incoming::Binary(data) => {
                    let (_, _, _, image) = media::decode(&data)?;
                    if image.len() > 8_000_000 {
                        return Err("capture".into());
                    }
                    jpeg = Some(BASE64.encode(image));
                }
                Incoming::Text(text) => {
                    let v: Value = serde_json::from_str(&text).map_err(|_| "frame")?;
                    if v["type"] == ev::FRAME_META {
                        meta = v["data"].clone()
                    }
                    if v["type"] == ev::AX_ELEMENTS
                        && !v["data"]["unchanged"].as_bool().unwrap_or(false)
                    {
                        self.table = v["data"].clone();
                    }
                }
                _ => return Err("pipe".into()),
            }
        }
        self.frame = meta["seq"].as_u64().ok_or("frame")? as u32;
        self.mapping = Mapping {
            frame: [
                meta["width"].as_u64().ok_or("frame")? as u32,
                meta["height"].as_u64().ok_or("frame")? as u32,
            ],
            region: serde_json::from_value(meta["region"].clone()).map_err(|_| "frame")?,
        };
        Ok(
            json!({"frame":self.frame,"size":self.mapping.frame,"jpeg":jpeg.ok_or("capture")?,
            "display":self.display,"region":self.mapping.region,
            "elements":self.table["elements"].as_array().map(|e|&e[..e.len().min(160)])}),
        )
    }

    fn plan(&mut self, line: &str, query: Option<&str>) -> Result<Value> {
        if self.frame == 0
            || self.pending.is_some()
            || line.len() > 8192
            || line.contains(['\r', '\n', '\0'])
        {
            return Err("bad_command".into());
        }
        let mut cmd = Command::default();
        let mut points = vec![];
        let mut drag = None;
        let mut element = Value::Null;
        let mut hint = String::new();
        let mut point = |x, y| -> Result<()> {
            let (a, b) = self.mapping.to_global(x, y)?;
            points.push([a.floor() as i32, b.floor() as i32]);
            Ok(())
        };
        let action = parse(line)?;
        let verb = match &action {
            Line::Move { x, y } => {
                point(*x, *y)?;
                "move"
            }
            Line::Click { x, y, count, .. } if *count == 1 => {
                point(*x, *y)?;
                "click"
            }
            Line::Double { x, y } => {
                point(*x, *y)?;
                "double"
            }
            Line::Drag { x1, y1, x2, y2 } => {
                point(*x1, *y1)?;
                point(*x2, *y2)?;
                drag = Some([*x1, *y1, *x2, *y2]);
                "drag"
            }
            Line::Scroll { x, y, .. } => {
                point(*x, *y)?;
                "scroll"
            }
            Line::Type { text } => {
                cmd.text = Some(text.clone());
                "type"
            }
            Line::Press { keys } => {
                cmd.keys = Some(keys.clone());
                "press"
            }
            Line::PressElement { n } | Line::TypeElement { n, .. } => {
                let row = self.table["elements"]
                    .as_array()
                    .and_then(|rows| rows.iter().find(|r| r["n"] == *n))
                    .ok_or("stale_element")?;
                if row["enabled"] == false {
                    return Err("disabled".into());
                }
                if row["role"] == "password" {
                    return Err("secure_field".into());
                }
                let num = |k: &str| row[k].as_i64().ok_or("stale_element");
                point(num("x")? + num("w")? / 2, num("y")? + num("h")? / 2)?;
                element = json!({"table":self.table["table"],"n":n});
                hint = ["title", "label", "dialog"]
                    .iter()
                    .filter_map(|k| row[*k].as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                if let Line::TypeElement { text, .. } = &action {
                    cmd.text = Some(text.clone());
                    "el_type"
                } else {
                    "el_press"
                }
            }
            // Focus, shell/open, arbitrary holds and unbound actions are out of scope.
            _ => return Err("unsupported".into()),
        };
        self.hit = if element.is_null() {
            None
        } else {
            points.first().copied()
        };
        self.focused = if foreground::enabled() && matches!(verb, "type" | "press") {
            if verb == "press"
                && !matches!(
                    line,
                    "press enter"
                        | "press tab"
                        | "press left"
                        | "press right"
                        | "press up"
                        | "press down"
                        | "press home"
                        | "press end"
                        | "press pageup"
                        | "press pagedown"
                        | "press ctrl+a"
                        | "press ctrl+f"
                        | "press ctrl+l"
                        | "press ctrl+c"
                        | "press shift+tab"
                        | "press escape"
                )
            {
                return Err("unsupported".into());
            }
            let Some(focus) = foreground::focus(self.binding, verb == "type", None) else {
                return Ok(json!({"missingFocus":true}));
            };
            Some(focus)
        } else {
            None
        };
        if matches!(verb, "click" | "double")
            && let Some([x, y]) = points.first().copied()
        {
            // Do not let a coordinate sidestep a high-risk named button.
            let hit = self.table["elements"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|e| {
                    let Some(l) = e["x"].as_i64() else {
                        return false;
                    };
                    let Some(t) = e["y"].as_i64() else {
                        return false;
                    };
                    let (a, b) = (
                        (x as f64 - self.mapping.region[0]) * self.mapping.frame[0] as f64
                            / self.mapping.region[2],
                        (y as f64 - self.mapping.region[1]) * self.mapping.frame[1] as f64
                            / self.mapping.region[3],
                    );
                    a >= l as f64
                        && a < (l + e["w"].as_i64().unwrap_or(0)) as f64
                        && b >= t as f64
                        && b < (t + e["h"].as_i64().unwrap_or(0)) as f64
                });
            for e in hit {
                if e["role"] == "password" {
                    return Err("secure_field".into());
                }
                if e["role"] == "button" {
                    for name in ["title", "label", "dialog"]
                        .into_iter()
                        .filter_map(|key| e[key].as_str())
                    {
                        hint.push_str(name);
                        hint.push(' ');
                    }
                }
            }
        }
        cmd.verb = verb.into();
        if let Some(q) = query
            .filter(|s| !s.is_empty() && s.chars().count() <= 96 && !s.contains(['\r', '\n', '\0']))
        {
            let expected = match verb {
                "type" if cmd.text.as_deref() == Some(q) => "",
                "press" if line == "press enter" => q,
                _ => return Err("denied".into()),
            };
            self.search =
                search_box(self.binding, expected).map(|rect| (rect, expected.to_owned()));
        }
        if line == "press enter" && self.search.is_none() && !foreground::enabled() {
            return Ok(json!({"unverifiedSearch":true}));
        }
        let verdict = self.rules.rule_check(&cmd, &[]);
        if verdict.as_ref().is_some_and(|v| v.action == Action::Deny) {
            return Err("denied".into());
        }
        let ask = (line == "press enter" && self.search.is_none())
            || verdict.is_some_and(|v| v.action == Action::Confirm)
            || self.rules.closes(&cmd, &[]).is_some();
        let wire = json!({"cmd_id":format!("step_{}",self.frame),"mode":"background","frame_seq":self.frame,
            "line":line,"element":element});
        let check = self.rules.needs_risk_check(&cmd, &[]);
        self.pending = Some((wire, cmd, ask));
        Ok(
            json!({"focusBox": self.focused.map(|v|v.rect),"focusToken":self.focused.map(|v|v.token.to_string()), "editor":self.focused.is_some_and(|v|v.editor),"points":points,"hint":hint.chars().take(300).collect::<String>(),"confirm":ask,"verb":verb,
                "check": check,"drag":drag,"searchBox":self.search.as_ref().map(|(r,_)|r)}),
        )
    }
    fn commit(&mut self, approved: bool) -> Result<Value> {
        self.check()?;
        let (wire, cmd, ask) = self.pending.take().ok_or("stale")?;
        if ask && !approved {
            return Err("denied".into());
        }
        // Refuse a moved window. Freefall also checks the target process,
        // destination HWND, element identity and protected fields at dispatch.
        let backend = win::capture::WinCapture::new(Some(self.binding))?;
        use freefall_client_core::backend::Capture;
        let current = freefall_client_core::privacy::plan_capture(
            &self.client.cfg.scope,
            backend.display_bounds(self.display).ok_or("target")?,
            &backend.windows(),
        )
        .map_err(|_| "target")?;
        if current.region != self.mapping.region {
            return Err("moved".into());
        }
        interactive_desktop()?;
        if let Some((rect, expected)) = self.search.take()
            && search_box(self.binding, &expected) != Some(rect)
        {
            self.frame = 0;
            return Ok(json!({"notDispatched":true}));
        }
        if foreground::enabled() {
            let sent = foreground::dispatch(
                self.binding,
                &self.mapping,
                wire["line"].as_str().ok_or("invalid")?,
                self.hit,
                self.focused,
            );
            // A plain key or text plan has no preliminary click. Only a
            // focus refusal before WinInput::post is safe to observe again.
            // A driver error or a partially executed field action is final.
            if self.focused.is_some()
                && self.hit.is_none()
                && matches!(&sent, Err(reason) if reason == "focus")
            {
                self.frame = 0;
                return Ok(json!({"notDispatched":true}));
            }
            sent?;
            self.rules.note_ran(&cmd);
            self.frame = 0;
            return Ok(json!({"ok":true}));
        }
        let n = self.client.results.len();
        self.peer.send_text(encode(
            ev::COMMANDS,
            Some("cyrene"),
            self.client.now(),
            self.frame as u64 + 1,
            &json!({"cmds":[wire]}),
        ))?;
        self.client.pump(Duration::from_secs(1))?;
        let result = self.client.results.get(n).ok_or("stopped")?;
        if !result.ok {
            return Err(result.error.clone().unwrap_or_default());
        }
        self.rules.note_ran(&cmd);
        self.frame = 0;
        Ok(json!({"ok":true}))
    }
}

fn run() -> Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--capabilities") {
        println!("cyrene-dual-input-v3");
        return Ok(());
    }
    win::init()?;
    if std::env::args().nth(1).as_deref() == Some("--list") {
        let rows = targets()
            .into_iter()
            .map(|(t, name, title)| json!({"id":id(t),"name":name,"title":title}))
            .collect::<Vec<_>>();
        emit(json!(rows));
        return Ok(());
    }
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for s in io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            if s.len() > 32768 || tx.send(s).is_err() {
                break;
            }
        }
        foreground::cancel();
    });
    let mut desktop = None;
    let mut workspace: Option<Workspace> = None;
    loop {
        if let Some(d) = &mut desktop {
            Desktop::check(d)?
        }
        let request = match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(v) => v,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Ok(()),
        };
        let req: Value = serde_json::from_str(&request).map_err(|_| "invalid")?;
        interactive_desktop()?;
        let planned_start = workspace.as_mut().and_then(|ws| ws.start.take());
        if foreground::enabled() && req["op"] != "approval" {
            foreground::check()?;
        }
        let data = if req["op"] == "approval" && foreground::enabled() {
            foreground::pause(req["waiting"] == true);
            json!({"ok":true})
        } else if req["op"] == "start_plan" && desktop.is_none() {
            let ws = workspace.as_mut().ok_or("target")?;
            let dismiss = req["dismiss"] == true;
            let visible = menu_visible();
            if visible != dismiss || authorization_pending() {
                json!({"visible":visible})
            } else {
                ws.start = start_button().map(|(point, _)| (point, dismiss));
                json!({"point":ws.start.map(|s|s.0)})
            }
        } else if req["op"] == "start_open" && desktop.is_none() {
            let (point, dismiss) = planned_start.ok_or("stale")?;
            change_start(point, dismiss)?
        } else if req["op"] == "observe" {
            let frame = match &mut desktop {
                Some(d) => d.observe()?,
                None => json!({"frame":0,"elements":null}),
            };
            match &mut workspace {
                Some(ws) => ws.observe(frame)?,
                None if desktop.is_some() => frame,
                None => return Err("invalid".into()),
            }
        } else if req["op"] == "overview" {
            let ws = workspace.as_mut().ok_or("target")?;
            ws.offered.clear();
            drop(desktop.take());
            ws.launch = LaunchView::snapshot();
            json!({"ready":true, "canReveal":ws.launch.is_some()})
        } else if req["op"] == "reveal_new" && desktop.is_none() {
            let ws = workspace.as_mut().ok_or("target")?;
            ws.offered.clear();
            let raised = ws
                .launch
                .take()
                .and_then(|s| s.reveal(&req))
                .unwrap_or(false);
            json!({"raised":raised})
        } else if req["op"] == "bind" {
            let ws = workspace.as_mut().ok_or("target")?;
            let key = req["id"].as_str().ok_or("target")?;
            let display = req["display"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or("target")?;
            let fragment = ws
                .offered
                .remove(&(key.to_owned(), display))
                .ok_or("target")?;
            ws.offered.clear();
            ws.launch = None;
            drop(desktop.take());
            let bound = Desktop::bind(key, Some(display))?;
            if foreground::enabled() {
                foreground::activate(
                    bound.binding,
                    ws.points
                        .remove(&(key.to_owned(), display))
                        .ok_or("target")?,
                )?;
            }
            let raised = !foreground::enabled()
                && req["reveal"] == true
                && fragment
                    .and_then(|f| f.reveal(bound.binding))
                    .unwrap_or(false);
            desktop = Some(bound);
            json!({"ready":true,"raised":raised})
        } else if let Some(d) = &mut desktop {
            match req["op"].as_str() {
                Some("plan") if req["frame"] == d.frame => d.plan(
                    req["line"].as_str().ok_or("invalid")?,
                    req["query"].as_str(),
                )?,
                Some("commit") if req["frame"] == d.frame => d.commit(req["approved"] == true)?,
                _ => return Err("stale".into()),
            }
        } else if workspace.is_none() {
            let key = req["target"].as_str().ok_or("target")?;
            if key == "desktop" {
                if req["foreground"] == true {
                    foreground::start()?;
                }
                workspace = Some(Workspace {
                    points: HashMap::new(),
                    capture: win::capture::WinCapture::new(None)?,
                    offered: HashMap::new(),
                    start: None,
                    launch: None,
                });
            } else {
                desktop = Some(Desktop::bind(key, None)?);
            }
            json!({"ready":true,"foreground":foreground::enabled()})
        } else {
            return Err("target".into());
        };
        emit(data);
    }
}
fn main() {
    if let Err(e) = run() {
        let why = [
            "clipboard_restore",
            "takeover",
            "focus",
            "monitor",
            "type_not_delivered",
            "not_delivered",
            "off_target_window",
            "target",
            "capture",
            "denied",
            "moved",
            "secure_field",
            "secure_desktop",
            "stale_element",
            "stop",
            "unsupported",
            "bad_command",
            "disabled",
        ]
        .into_iter()
        .find(|s| e.contains(s))
        .unwrap_or("failed");
        emit(json!({"error":why}));
        std::process::exit(1);
    }
}
