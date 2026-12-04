(() => {
  'use strict';

  // Full-screen mode, in two stages:
  //   1. "focus"  — the editor fills the whole browser window. This is a
  //      pure layout change (a class on <body>); no document state, scroll
  //      position, selection or undo history is touched.
  //   2. "native" — stage 1 plus the browser's own fullscreen, entered via
  //      the Fullscreen API from inside stage 1.
  // The state machine below is the single source of truth for how the two
  // layers combine, so they can never disagree about whether the mode is
  // on. It is pure, and exported as window.tsuzuriFocusMode for the tests.

  const OFF = 'off';
  const FOCUS = 'focus';
  const NATIVE = 'native';

  function nextState(state, event) {
    switch (event) {
      case 'enter':
        return state === OFF ? FOCUS : state;
      case 'exit':
        return OFF;
      case 'native-on':
        // The browser entered fullscreen while the mode is on.
        return state === FOCUS ? NATIVE : state;
      case 'native-off':
        // Leaving browser fullscreen (the browser spends Esc on this)
        // lands back in stage 1, never straight out of the mode. Arriving
        // when the mode is already off — because exit() asked the browser
        // to leave fullscreen — is a no-op, which keeps the layers in sync.
        return state === NATIVE ? FOCUS : state;
      default:
        return state;
    }
  }

  function needsNativeExit(state) {
    // Exiting the mode from stage 2 must also leave browser fullscreen.
    return state === NATIVE;
  }

  window.tsuzuriFocusMode = { nextState, needsNativeExit };

  const toggleButton = document.querySelector('#focus-mode-button');
  const exitButton = document.querySelector('#focus-exit-button');
  const nativeButton = document.querySelector('#focus-native-button');
  if (!toggleButton || !exitButton) return;

  const preferenceKey = 'tsuzuri-focus-mode-v1';
  const root = document.documentElement;
  const nativeAvailable = typeof root?.requestFullscreen === 'function'
    && document.fullscreenEnabled !== false;
  if (nativeButton && !nativeAvailable) nativeButton.hidden = true;

  let state = OFF;

  function persist() {
    try {
      localStorage.setItem(preferenceKey, state === OFF ? 'off' : 'on');
    } catch {
      // The mode also works in browsers that restrict file storage.
    }
  }

  function render() {
    document.body.classList.toggle('focus-mode', state !== OFF);
    document.body.classList.toggle('focus-native', state === NATIVE);
    toggleButton.setAttribute('aria-pressed', String(state !== OFF));
  }

  function setState(event) {
    const next = nextState(state, event);
    if (next === state) return;
    state = next;
    render();
    persist();
  }

  function enter() {
    setState('enter');
  }

  function exit() {
    const wasNative = needsNativeExit(state);
    setState('exit');
    if (wasNative && document.fullscreenElement) {
      const result = document.exitFullscreen?.();
      result?.catch?.(() => {});
    }
  }

  function toggle() {
    if (state === OFF) enter();
    else exit();
  }

  function enterNative() {
    if (state === OFF) enter();
    if (!nativeAvailable || document.fullscreenElement) return;
    try {
      // The state advances in the fullscreenchange handler, not here: the
      // browser is the authority on whether fullscreen actually began. A
      // refusal simply leaves stage 1 in place.
      const result = root.requestFullscreen();
      result?.catch?.(() => {});
    } catch {
      // Stage 1 keeps working where fullscreen is unavailable or refused.
    }
  }

  toggleButton.addEventListener('click', toggle);
  exitButton.addEventListener('click', exit);
  nativeButton?.addEventListener('click', enterNative);

  document.addEventListener('fullscreenchange', () => {
    setState(document.fullscreenElement ? 'native-on' : 'native-off');
  });

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'F11' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // F11 is the browser's own fullscreen key; here it toggles stage 1,
      // and the browser fullscreen stays one explicit click away.
      event.preventDefault();
      if (!event.repeat) toggle();
      return;
    }
    if (event.key !== 'Escape' || state !== FOCUS) return;
    // Esc first closes whatever is open above the editor; only a bare Esc
    // leaves the mode. In native fullscreen the browser spends Esc on
    // leaving fullscreen itself, and fullscreenchange lands the mode back
    // in stage 1, so this handler only ever sees the stage 1 case.
    if (document.querySelector('dialog[open], #export-menu[open]')) return;
    const panel = document.querySelector('#search-panel');
    if (panel && !panel.hidden) return;
    const outline = document.querySelector('#outline-panel');
    if (outline && !outline.hidden) return;
    exit();
  });

  try {
    if (localStorage.getItem(preferenceKey) === 'on') enter();
  } catch {
    // Storage may be unavailable; the mode then starts off.
  }
})();
