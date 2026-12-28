// OpenSky v0.9.19, MIT (vendor/opensky/LICENSE). Adapted for Cyrene.
// Only pure action validation, control references, and coordinate transforms.
// App resolution is performed by the host after validation. No OS input here.
const { effects } = require("./cost");
const chordPattern =
  "(?:(?:primary|ctrl|alt|shift|meta)\\s*\\+\\s*){0,4}(?:[a-z0-9,./=[\\]-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)";
const chordOnly = new RegExp("^" + chordPattern + "$", "i");
// Models and people spell the same keys many ways. Map every alias onto a
// canonical chord the drivers and chordPattern already accept.
const aliasKeys = {
  control: "ctrl",
  ctl: "ctrl",
  cmd: "primary",
  command: "primary",
  win: "meta",
  windows: "meta",
  super: "meta",
  os: "meta",
  gui: "meta",
  option: "alt",
  opt: "alt",
  return: "enter",
  cr: "enter",
  esc: "escape",
  del: "delete",
  bs: "backspace",
  spacebar: "space",
  "space bar": "space",
  arrowup: "up",
  arrow_up: "up",
  "arrow up": "up",
  arrowdown: "down",
  arrow_down: "down",
  "arrow down": "down",
  arrowleft: "left",
  arrow_left: "left",
  "arrow left": "left",
  arrowright: "right",
  arrow_right: "right",
  "arrow right": "right",
  pgup: "pageup",
  page_up: "pageup",
  "page up": "pageup",
  prior: "pageup",
  pgdn: "pagedown",
  page_down: "pagedown",
  "page down": "pagedown",
  next: "pagedown",
  equal: "=",
  equals: "=",
  minus: "-",
  dash: "-",
  hyphen: "-",
  comma: ",",
  period: ".",
  dot: ".",
  slash: "/",
  forwardslash: "/",
  bracketleft: "[",
  leftbracket: "[",
  bracketright: "]",
  rightbracket: "]",
};
// Empty components stay in the result so chordOnly and the drivers reject
// "+delete", "ctrl++a" and "ctrl+enter+" instead of dropping them. A literal
// plus stays unsupported: unshifted "=" types "=" on a US layout.
function normalizeShortcut(value) {
  return value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*\+\s*/g, "+")
    .split("+")
    .map((part) => (Object.hasOwn(aliasKeys, part) ? aliasKeys[part] : part))
    .join("+");
}
const actions = [
  "open",
  "move",
  "click",
  "double_click",
  "scroll",
  "press",
  "type",
  "wait",
  "drag",
  "lookup",
  "sketch",
  "window",
];
const maxSteps = 8;
class InvalidPlan extends Error {
  constructor(message, hint) {
    super(message);
    this.hint = hint;
  }
}
class InvalidPosition extends InvalidPlan {
  constructor(message) {
    super(
      message,
      "Give x and y from 0 to 1000 on the latest image. For copy_region give x, y, w and h of the requested image. To copy text, use the app's Copy command. If the target is unclear, ask the user.",
    );
  }
}
class InvalidStepCount extends InvalidPlan {}
class InvalidEffect extends InvalidPlan {
  constructor(message) {
    super(
      message,
      "Give every step an effect from the list, also a label or a box. Use none if it causes nothing.",
    );
  }
}
class UnsupportedCommand extends InvalidPlan {}
// The same actions in nearly the same places.
const repeats = (before, now) =>
  before.length === now.length &&
  now.every((step, i) => {
    const old = before[i];
    return (
      step.action === old.action &&
      step.ref === old.ref &&
      step.text === old.text &&
      step.dy === old.dy &&
      step.x2 === old.x2 &&
      step.y2 === old.y2 &&
      Math.abs((step.x ?? 0) - (old.x ?? 0)) <= 25 &&
      Math.abs((step.y ?? 0) - (old.y ?? 0)) <= 25
    );
  });

// Only a client with the person's permission and a one-use observation can
// resolve a reference. Raw references must never reach the input executor.
const supportsReferences = (client) =>
  client?.controlRefs === true && typeof client.observe === "function" && typeof client.bind === "function";
const usesReference = (s) => s?.action === "click_control" || (s != null && Object.hasOwn(s, "ref"));
function referenceStep(steps) {
  // A misplaced reference isn't an ordinary batch-size mistake. It must
  // never trigger the provider's automatic correction of malformed lists.
  if (usesReference(steps)) throw Error("Unsupported action");
  if (!Array.isArray(steps) || !steps.some(usesReference)) return null;
  const [step] = steps;
  if (
    steps.length !== 1 ||
    step?.action !== "click_control" ||
    typeof step.ref !== "string" ||
    !/^c[0-9a-f]{12}-[1-9][0-9]?$/.test(step.ref) ||
    !effects.includes(step.effect) ||
    Object.keys(step).some((k) => !["action", "ref", "effect"].includes(k))
  )
    throw Error("Unsupported action");
  return step;
}
function modelSteps(steps, client, binding) {
  if (!referenceStep(steps)) return validateModel(steps);
  if (!supportsReferences(client) || typeof binding !== "function") throw Error("Unsupported action");
  return steps;
}
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw new InvalidStepCount(`Expected 1–${maxSteps} actions`);
  for (const s of steps) {
    if (usesReference(s)) throw Error("Unsupported action");
    if (!s || !actions.includes(s.action))
      throw new InvalidPlan("Unsupported action", "Use only the actions that the tool lists.");
    const { action: a, x, y } = s;
    if (
      ["open", "type", "press", "lookup"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw new InvalidPlan("Invalid text", "open, type, press and lookup need text.");
    if (a === "press") {
      s.text = normalizeShortcut(s.text);
      if (!chordOnly.test(s.text)) throw new UnsupportedCommand("Unsupported shortcut");
    }
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw new InvalidPlan("Invalid scroll amount", "Give dy as a whole number from -3000 to 3000.");
    if (["move", "drag", "click", "double_click", "scroll"].includes(a)) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw new InvalidPosition("Invalid position");
      if (a === "drag" && ![s.x2, s.y2].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw new InvalidPosition("Invalid end position");
    }
  }
  return steps;
}
const mutates = (s) =>
  s.action.includes("click") || ["type", "press", "scroll", "open", "drag"].includes(s.action);
// The result of a click, scroll or app change cannot be the picture used to
// choose a subsequent point. So a plan runs up to that click, and the AI looks
// again before it decides about the rest.
function nextLook(steps) {
  let changes = false;
  const end = steps.findIndex((step) => {
    if (changes && step.action.includes("click")) return true;
    changes ||= mutates(step);
    return false;
  });
  return end < 0 ? steps.length : end;
}
// Only model tool calls must declare an effect. Opensky's own commands
// are checked locally without a model supplying their consequences.
function validateModel(steps) {
  validate(steps);
  if (steps.some((step) => !effects.includes(step.effect)))
    throw new InvalidEffect("The model sent an invalid response.");
  // A click without a place lands wherever the person's mouse is. If it names
  // a target, that isn't what the AI meant, unless it moved there itself.
  // Later clicks can't have a place yet. They aren't sent.
  let moved = false;
  for (const { action, x, text } of steps.slice(0, nextLook(steps))) {
    const named = typeof text === "string" && text.trim();
    if (action.includes("click") && x == null && named && !moved)
      throw new InvalidPosition("Invalid position");
    moved ||= action === "move";
  }
  return steps;
}
function toScreen(bounds, { x, y }) {
  return {
    x: bounds.x + Math.min(bounds.width - 1, Math.round((x * bounds.width) / 1000)),
    y: bounds.y + Math.min(bounds.height - 1, Math.round((y * bounds.height) / 1000)),
  };
}
module.exports = { modelSteps, nextLook, repeats, toScreen };
