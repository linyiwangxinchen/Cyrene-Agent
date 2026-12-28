//! Cyrene's private Windows entry for Freefall 0.3.1. No network, credentials,
//! global input backend, or persisted screen frames in this executable.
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
    collections::HashSet,
    io::{self, BufRead, Write},
    sync::mpsc,
    time::Duration,
};

type Result<T> = std::result::Result<T, String>;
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
                    | "1password"
                    | "bitwarden"
                    | "keepass"
                    | "keepassxc"
                    | "dashlane"
                    | "lastpass"
                    | "protonpass"
                    | "systemsettings"
                    | "textinputhost"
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

// Seeing the desktop never gives the input backend global access. A model can
// switch only to an instance visible on the last frame. Every write still
// requires a separately pinned, background-only Desktop and the usual gate.
struct Workspace {
    capture: win::capture::WinCapture,
    offered: HashSet<(String, u32)>,
}
impl Workspace {
    fn observe(&mut self, mut data: Value) -> Result<Value> {
        self.offered.clear();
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
            let mut above = plan.hide;
            for w in self.capture.windows().into_iter().filter(|w| w.on_screen) {
                let Some(rect) = hidden_rects(&[w.rect], region).first().copied() else {
                    continue;
                };
                if let Some((owner, name, _)) = apps.iter().find(|(owner, _, _)| *owner == w.owner)
                {
                    if let Some(part) = visible_parts(rect, &above)
                        .into_iter()
                        .max_by_key(|r| (r[2] * r[3]) as u64)
                        && self.offered.insert((id(*owner), display))
                    {
                        let x =
                            (part[0] + part[2] / 2. - region[0]) * image.width as f64 / region[2];
                        let y =
                            (part[1] + part[3] / 2. - region[1]) * image.height as f64 / region[3];
                        windows.push(json!({"id":id(*owner),"name":name,"title":"",
                            "display":display,"at":[x as u32,y as u32]}));
                    }
                }
                above.push(rect);
            }
        }
        if screens.is_empty() {
            return Err("capture".into());
        }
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
        let monitor = win::monitor::Monitor::start()?;
        client.set_user_monitor(Box::new(move || monitor.drain()));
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

    fn plan(&mut self, line: &str) -> Result<Value> {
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
            points.push([a.round() as i32, b.round() as i32]);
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
        cmd.verb = verb.into();
        let verdict = self.rules.rule_check(&cmd, &[]);
        if verdict.as_ref().is_some_and(|v| v.action == Action::Deny) {
            return Err("denied".into());
        }
        let ask = verdict.is_some_and(|v| v.action == Action::Confirm)
            || self.rules.closes(&cmd, &[]).is_some();
        let wire = json!({"cmd_id":format!("step_{}",self.frame),"mode":"background","frame_seq":self.frame,
            "line":line,"element":element});
        let check = self.rules.needs_risk_check(&cmd, &[]);
        self.pending = Some((wire, cmd, ask));
        Ok(
            json!({"points":points,"hint":hint.chars().take(300).collect::<String>(),"confirm":ask,"verb":verb,
                "check": check,"drag":drag}),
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
        println!("cyrene-multiscreen-v1");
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
        let data = if req["op"] == "observe" {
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
            json!({"ready":true})
        } else if req["op"] == "bind" {
            let ws = workspace.as_mut().ok_or("target")?;
            let key = req["id"].as_str().ok_or("target")?;
            let display = req["display"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or("target")?;
            if !ws.offered.contains(&(key.to_owned(), display)) {
                return Err("target".into());
            }
            ws.offered.clear();
            drop(desktop.take());
            desktop = Some(Desktop::bind(key, Some(display))?);
            json!({"ready":true})
        } else if let Some(d) = &mut desktop {
            match req["op"].as_str() {
                Some("plan") if req["frame"] == d.frame => {
                    d.plan(req["line"].as_str().ok_or("invalid")?)?
                }
                Some("commit") if req["frame"] == d.frame => d.commit(req["approved"] == true)?,
                _ => return Err("stale".into()),
            }
        } else if workspace.is_none() {
            let key = req["target"].as_str().ok_or("target")?;
            if key == "desktop" {
                workspace = Some(Workspace {
                    capture: win::capture::WinCapture::new(None)?,
                    offered: HashSet::new(),
                });
            } else {
                desktop = Some(Desktop::bind(key, None)?);
            }
            json!({"ready":true})
        } else {
            return Err("target".into());
        };
        emit(data);
    }
}
fn main() {
    if let Err(e) = run() {
        let why = [
            "target",
            "capture",
            "denied",
            "moved",
            "secure_field",
            "off_target_window",
            "type_not_delivered",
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
