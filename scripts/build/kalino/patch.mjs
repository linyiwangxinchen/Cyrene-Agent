// Changes to the upstream Apache-2.0 Windows CLI. Only patch the verified tag,
// never a user's installation. Fail the build if a seam is no longer unique.
import { appendFileSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
export function patch(root) {
  function replace(path, needle, value) {
    const file = join(root, path);
    const text = readFileSync(file, "utf8");
    if (text.split(needle).length !== 2) throw Error("Kalino 源码版本不匹配 " + path + " " + needle.slice(0, 40));
    writeFileSync(file, text.replace(needle, value));
  }
  copyFileSync(new URL("./bridge.rs", import.meta.url), join(root, "engine/src/cyrene.rs"));
  replace("engine/src/lib.rs", "pub mod machine;", "pub mod machine;\npub mod cyrene;");
  replace("kalino/src/main.rs", "    one_heap();", "    kalino_engine::cyrene::init();\n    one_heap();");
  // Neither the instruction nor the API key is ever parsed as CLI switches.
  replace(
    "kalino/src/cli.rs",
    'text: list(ns, "text", &[]).join(" "), think:',
    'text: kalino_engine::cyrene::field("task"), think:',
  );
  replace(
    "kalino/src/start.rs",
    "let key = if asked.key_file.is_empty() {\n        String::new()",
    'let key = if asked.key_file.is_empty() {\n        kalino_engine::cyrene::field("key")',
  );
  replace(
    "kalino/src/start.rs",
    "    let store = providers_file();\n    if !asked.model.is_empty()",
    [
      "    if !url.is_empty() && !asked.model.is_empty() {",
      "        let mut cfg = Cfg::new();",
      '        for (k,v) in [("model", asked.model.as_str()), ("url", url.as_str()), ("key", key)] {',
      "            cfg.insert(k.into(), json!(v));",
      "        }",
      '        return Ok(Some(("server".into(), cfg)));',
      "    }",
      "    let store = providers_file();",
      "    if !asked.model.is_empty()",
    ].join("\n"),
  );
  // The host owns this pipe. A console probe on a synchronous Windows handle
  // would wait behind the reader until someone approved a step.
  replace("kalino/src/live.rs", "std::io::stdin().is_terminal()", "false");
  replace("kalino/src/screen.rs", "io::stdin().is_terminal()", "false");
  replace("engine/src/terminal.rs", "std::io::stdin().is_terminal()", "false");
  replace(
    "kalino/src/live.rs",
    '    put("says", json!(result.says));',
    [
      '    if result.status == "done" || result.status == "replied" {',
      '        let last = result.says.last().map(String::as_str).unwrap_or("");',
      '        kalino_engine::cyrene::emit("Result", &last.chars().take(240).collect::<String>(), json!(result.steps.iter().filter(|s| !s.kind.is_empty() && s.status == "done").count()));',
      "    }",
      '    put("says", json!(result.says));',
    ].join("\n"),
  );
  // v0.2.1 omits this upstream test file from its source archive. Exclude
  // only that missing cfg(test) module, not any production engine code.
  replace(
    "engine/src/live.rs",
    '#[cfg(test)]\n#[path = "../../../tests/rust/engine/streamed.rs"]\nmod streamed;',
    "",
  );
  replace("kalino/src/live.rs", "use std::io::IsTerminal;", "");
  replace(
    "engine/src/terminal.rs",
    "        use std::io::IsTerminal;\n        let tty = false;",
    "        let tty = false;",
  );
  replace("engine/src/terminal.rs", "        #[cfg(test)]\n        tests::between();", "");
  const machine = "engine/src/machine.rs";
  appendFileSync(join(root, machine), "\n" + readFileSync(new URL("./approval-test.rs", import.meta.url), "utf8"));
  replace(
    machine,
    "fn show(status: &str, label: &str) -> Effect {",
    "fn show(status: &str, label: &str) -> Effect {\n    crate::cyrene::emit(status, label, serde_json::Value::Null);",
  );
  replace(
    machine,
    "        let a = self.action(t, &step, version, el.as_ref());\n        if let Some(s)",
    '        crate::cyrene::emit("Acting", &step.label, serde_json::json!(step.kind));\n        let a = self.action(t, &step, version, el.as_ref());\n        if let Some(s)',
  );
  // Leave both refusal checks intact. A reply can release exactly this
  // refused step, once, after a fresh observation. Never approve a re-plan.
  replace(
    machine,
    "        self.asked_at = t;",
    [
      '        if !crate::cyrene::field("nonce").is_empty() {',
      "            let el = self.element_of(&step);",
      '            let hint = Step { kind: "click".into(), label: why.into(), ..Step::default() };',
      "            let kinds = self.cfg.asks.iter().map(String::as_str).filter(|k| {",
      "                !refuse(&step, el.as_ref(), true, &[*k]).is_empty() || !refuse(&hint, None, true, &[*k]).is_empty()",
      "            }).collect();",
      "            if step_parts(&step.kind, &step.args).len() != 1 { std::process::exit(44) }",
      '            let caption = self.obs.as_ref().and_then(|o| o.focused_window()).map(|w| format!("{} {}", w.app, w.title));',
      "            crate::cyrene::ask(why, &step, caption.as_deref().unwrap_or(window), kinds);",
      "            self.yes = Some((why.into(), step, window.into(), on.into()));",
      '            let id = format!("cyrene-{}", self.next("o"));',
      "            self.observing = Some(id.clone());",
      '            return vec![Effect::Observe(Observe {request:id, reason:"confirm".into()})];',
      "        }",
      "        self.asked_at = t;",
    ].join("\n"),
  );
  replace(
    machine,
    "        self.observing = None;\n        match &ev.observation {",
    [
      "        self.observing = None;",
      '        if ev.request.starts_with("cyrene-") {',
      "            let Some((_, step, window, _)) = self.yes.clone() else { std::process::exit(44) };",
      "            let Some(obs) = ev.observation.as_ref() else { std::process::exit(44) };",
      "            if self.cancelled || self.paused || self.speaking || obs.focused != window { std::process::exit(44) }",
      "            if let Some(prior) = self.obs.as_ref().and_then(|o| o.focused_window()) {",
      "                let Some(now) = obs.focused_window() else { std::process::exit(44) };",
      "                if prior.app != now.app || prior.title != now.title || prior.document != now.document { std::process::exit(44) }",
      "            }",
      "            self.obs = Some(obs.clone());",
      "            let el = self.element_of(&step);",
      "            if !self.yes_for(&step) || !self.blocked(&step, el.as_ref()).is_empty() ||",
      "               (ELEMENT_BOUND.contains(&step.kind.as_str()) && el.is_none()) { std::process::exit(44) }",
      "            return self.commit(ev.t, step, self.version, el);",
      "        }",
      "        match &ev.observation {",
    ].join("\n"),
  );
}
