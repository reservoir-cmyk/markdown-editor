// Tests for src/focus-mode.js: the two-stage full-screen mode.
// Stage 1 ("focus") is an in-page layout mode that fills the browser
// window; stage 2 ("native") adds the browser's own fullscreen via the
// Fullscreen API. The pure state machine (window.tsuzuriFocusMode) is
// tested directly, and the controller is tested against a stub document
// whose fullscreenElement the tests move by hand, firing the same
// fullscreenchange events a browser would. The real Fullscreen API in a
// real browser is not covered here.
// Run with: node --test tests/*.test.mjs  (Node only, no dependencies)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../src/focus-mode.js", import.meta.url), "utf8");
const PREFERENCE_KEY = "tsuzuri-focus-mode-v1";

function makeElement() {
  const classes = new Set();
  const listeners = new Map();
  const element = {
    hidden: false,
    attributes: new Map(),
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle(name, force) {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
      contains: (name) => classes.has(name),
    },
    setAttribute(name, value) { element.attributes.set(name, String(value)); },
    getAttribute(name) { return element.attributes.get(name) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get("click") ?? []) fn({ preventDefault() {} });
    },
  };
  return element;
}

function loadFocusMode({ nativeAvailable = true, rejectNative = false, stored = {}, extraElements = {} } = {}) {
  const toggle = makeElement();
  const exitButton = makeElement();
  const nativeButton = makeElement();
  const body = makeElement();
  const docListeners = new Map();
  const calls = { request: 0, exitNative: 0 };
  const storage = new Map(Object.entries(stored));
  const elements = {
    "#focus-mode-button": toggle,
    "#focus-exit-button": exitButton,
    "#focus-native-button": nativeButton,
    ...extraElements,
  };
  const documentStub = {
    body,
    documentElement: {
      requestFullscreen: nativeAvailable
        ? () => {
            calls.request += 1;
            return rejectNative ? Promise.reject(new Error("denied")) : Promise.resolve();
          }
        : undefined,
    },
    fullscreenElement: null,
    fullscreenEnabled: true,
    exitFullscreen() {
      calls.exitNative += 1;
      return Promise.resolve();
    },
    querySelector: (selector) => elements[selector] ?? null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };
  const sandbox = {
    window: {},
    document: documentStub,
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "focus-mode.js" });
  return {
    api: sandbox.window.tsuzuriFocusMode,
    toggle,
    exitButton,
    nativeButton,
    body,
    calls,
    storage,
    keydown(event) {
      for (const fn of docListeners.get("keydown") ?? []) fn(event);
    },
    fullscreenChange() {
      for (const fn of docListeners.get("fullscreenchange") ?? []) fn({});
    },
    setFullscreenElement(value) {
      documentStub.fullscreenElement = value;
    },
  };
}

function keyEvent(key, extra = {}) {
  return {
    key,
    defaultPrevented: false,
    isComposing: false,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault() { this.defaultPrevented = true; },
    ...extra,
  };
}

test("state machine: enter only leaves the off state", () => {
  const { api } = loadFocusMode();
  assert.equal(api.nextState("off", "enter"), "focus");
  assert.equal(api.nextState("focus", "enter"), "focus");
  assert.equal(api.nextState("native", "enter"), "native");
});

test("state machine: exit always lands on off", () => {
  const { api } = loadFocusMode();
  for (const state of ["off", "focus", "native"]) {
    assert.equal(api.nextState(state, "exit"), "off");
  }
});

test("state machine: native-on only advances stage 1", () => {
  const { api } = loadFocusMode();
  assert.equal(api.nextState("focus", "native-on"), "native");
  assert.equal(api.nextState("off", "native-on"), "off");
  assert.equal(api.nextState("native", "native-on"), "native");
});

test("state machine: native-off lands back in stage 1, never straight out", () => {
  const { api } = loadFocusMode();
  assert.equal(api.nextState("native", "native-off"), "focus");
  assert.equal(api.nextState("focus", "native-off"), "focus");
  // The fullscreenchange caused by exit() itself arrives after the mode is
  // already off, and must not resurrect it.
  assert.equal(api.nextState("off", "native-off"), "off");
});

test("state machine: unknown events change nothing, native exit is flagged only in stage 2", () => {
  const { api } = loadFocusMode();
  assert.equal(api.nextState("focus", "something-else"), "focus");
  assert.equal(api.needsNativeExit("native"), true);
  assert.equal(api.needsNativeExit("focus"), false);
  assert.equal(api.needsNativeExit("off"), false);
});

test("toggle button enters and leaves stage 1, updating class, aria-pressed and the saved preference", () => {
  const world = loadFocusMode();
  world.toggle.click();
  assert.equal(world.body.classList.contains("focus-mode"), true);
  assert.equal(world.toggle.getAttribute("aria-pressed"), "true");
  assert.equal(world.storage.get(PREFERENCE_KEY), "on");
  world.toggle.click();
  assert.equal(world.body.classList.contains("focus-mode"), false);
  assert.equal(world.toggle.getAttribute("aria-pressed"), "false");
  assert.equal(world.storage.get(PREFERENCE_KEY), "off");
});

test("floating exit button leaves the mode", () => {
  const world = loadFocusMode();
  world.toggle.click();
  world.exitButton.click();
  assert.equal(world.body.classList.contains("focus-mode"), false);
});

test("Esc leaves stage 1, and does nothing while the mode is off", () => {
  const world = loadFocusMode();
  world.keydown(keyEvent("Escape"));
  assert.equal(world.body.classList.contains("focus-mode"), false);
  world.toggle.click();
  world.keydown(keyEvent("Escape"));
  assert.equal(world.body.classList.contains("focus-mode"), false);
});

test("Esc yields to an open dialog and to the find panel", () => {
  const dialogWorld = loadFocusMode({
    extraElements: { "dialog[open], #export-menu[open]": makeElement() },
  });
  dialogWorld.toggle.click();
  dialogWorld.keydown(keyEvent("Escape"));
  assert.equal(dialogWorld.body.classList.contains("focus-mode"), true);

  const panel = makeElement();
  panel.hidden = false;
  const searchWorld = loadFocusMode({ extraElements: { "#search-panel": panel } });
  searchWorld.toggle.click();
  searchWorld.keydown(keyEvent("Escape"));
  assert.equal(searchWorld.body.classList.contains("focus-mode"), true);
});

test("F11 toggles stage 1 and swallows the browser default", () => {
  const world = loadFocusMode();
  const first = keyEvent("F11");
  world.keydown(first);
  assert.equal(first.defaultPrevented, true);
  assert.equal(world.body.classList.contains("focus-mode"), true);
  world.keydown(keyEvent("F11"));
  assert.equal(world.body.classList.contains("focus-mode"), false);
});

test("browser fullscreen is a second stage: Esc out of it lands back in stage 1", () => {
  const world = loadFocusMode();
  world.toggle.click();
  world.nativeButton.click();
  assert.equal(world.calls.request, 1);
  // The browser grants fullscreen and reports it.
  world.setFullscreenElement({});
  world.fullscreenChange();
  assert.equal(world.body.classList.contains("focus-mode"), true);
  assert.equal(world.body.classList.contains("focus-native"), true);
  // The user presses Esc: the browser leaves fullscreen on its own.
  world.setFullscreenElement(null);
  world.fullscreenChange();
  assert.equal(world.body.classList.contains("focus-mode"), true);
  assert.equal(world.body.classList.contains("focus-native"), false);
});

test("exiting the mode from stage 2 also leaves browser fullscreen, and the trailing event cannot resurrect it", () => {
  const world = loadFocusMode();
  world.toggle.click();
  world.nativeButton.click();
  world.setFullscreenElement({});
  world.fullscreenChange();
  world.toggle.click();
  assert.equal(world.calls.exitNative, 1);
  assert.equal(world.body.classList.contains("focus-mode"), false);
  world.setFullscreenElement(null);
  world.fullscreenChange();
  assert.equal(world.body.classList.contains("focus-mode"), false);
  assert.equal(world.body.classList.contains("focus-native"), false);
});

test("without the Fullscreen API the native button is hidden and stage 1 still works", () => {
  const world = loadFocusMode({ nativeAvailable: false });
  assert.equal(world.nativeButton.hidden, true);
  world.toggle.click();
  assert.equal(world.body.classList.contains("focus-mode"), true);
  world.nativeButton.click();
  assert.equal(world.calls.request, 0);
});

test("a refused fullscreen request leaves stage 1 in place", async () => {
  const world = loadFocusMode({ rejectNative: true });
  world.toggle.click();
  world.nativeButton.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(world.body.classList.contains("focus-mode"), true);
  assert.equal(world.body.classList.contains("focus-native"), false);
});

test("a saved preference restores stage 1 on load (browser fullscreen is never restored)", () => {
  const world = loadFocusMode({ stored: { [PREFERENCE_KEY]: "on" } });
  assert.equal(world.body.classList.contains("focus-mode"), true);
  assert.equal(world.body.classList.contains("focus-native"), false);
  assert.equal(world.toggle.getAttribute("aria-pressed"), "true");
  assert.equal(world.calls.request, 0);
});
