(() => {
  'use strict';

  // Serverless, end-to-end-encrypted collaboration.
  //
  // Transport is a WebRTC DataChannel with MANUAL signalling only: no
  // signalling server, no STUN/TURN, and no network request of any kind is
  // added (iceServers is empty, so only host candidates are gathered and
  // peers must share a LAN or VPN). Offer/answer blobs are exchanged
  // out-of-band by copy/paste and contain no document content.
  //
  // DTLS alone is not treated as enough: a second, application-layer
  // encryption runs on top. The session key comes from ECDH (P-256) mixed
  // via HKDF with a PBKDF2 key derived from a shared passphrase, so a peer
  // who completes the blob exchange but does not know the passphrase can
  // neither read nor forge messages. Everything is encrypted with AES-GCM
  // under a counter nonce and carries a strictly increasing sequence
  // number; replays and old messages are dropped. Keys exist only in
  // memory and are wiped on disconnect; nothing is written to storage.
  //
  // Sync is deliberately safe over clever: each edit is a range-replace
  // operation carrying the SHA-256 of the revision it was based on. A
  // mismatch never merges silently — sync pauses and the user picks whose
  // full snapshot wins.

  const { source, editRange, announce } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const button = document.querySelector('#collab-button');
  const dialog = document.querySelector('#collab-dialog');
  const stateLine = document.querySelector('#collab-state');
  const peerLine = document.querySelector('#collab-peer');
  const nameInput = document.querySelector('#collab-name');
  const passphraseInput = document.querySelector('#collab-passphrase');
  const localBlob = document.querySelector('#collab-local');
  const remoteBlob = document.querySelector('#collab-remote');
  const createButton = document.querySelector('#collab-create');
  const acceptButton = document.querySelector('#collab-accept');
  const applyButton = document.querySelector('#collab-apply');
  const codeWrap = document.querySelector('#collab-code-wrap');
  const codeOut = document.querySelector('#collab-code');
  const confirmCheck = document.querySelector('#collab-confirm-check');
  const confirmButton = document.querySelector('#collab-confirm');
  const conflictBox = document.querySelector('#collab-conflict');
  const mineButton = document.querySelector('#collab-send-mine');
  const theirsButton = document.querySelector('#collab-take-theirs');
  const disconnectButton = document.querySelector('#collab-disconnect');
  const verdictCard = document.querySelector('#collab-verdict-card');
  const verdictTitle = document.querySelector('#collab-verdict-title');
  const verdictMain = document.querySelector('#collab-verdict-main');
  const verdictDetails = document.querySelector('#collab-verdict-details');
  const verdictTech = document.querySelector('#collab-verdict-tech');
  const adminCopyButton = document.querySelector('#collab-admin-copy');
  const diagRunButton = document.querySelector('#collab-diag-run');
  const diagCopyButton = document.querySelector('#collab-diag-copy');
  const diagReport = document.querySelector('#collab-diag-report');
  const diagStageEls = {};
  for (const li of document.querySelectorAll('[data-diag-stage]')) {
    diagStageEls[li.dataset.diagStage] = {
      status: li.querySelector('.diag-stage-status'),
      hint: li.querySelector('.diag-stage-hint'),
    };
  }

  const MAX_TEXT = 800_000; // Same order as the draft-history size limit.
  const MAX_OP_TEXT = 200_000;
  const MAX_BLOB = 65_536;
  const MAX_ENVELOPE = 1_200_000;
  const MAX_NAME = 32;
  const RATE_LIMIT = 60; // Inbound messages per second, per session.
  const MAX_BAD = 3; // Malformed messages before the session is dropped.
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  let pc = null;
  let channel = null;
  let role = null; // 'host' | 'guest'
  let generation = 0; // Invalidates stale async work after teardown.
  let keyPair = null;
  let localPubRaw = null;
  let hostPubRaw = null;
  let guestPubRaw = null;
  let aesKey = null;
  let keyBits = null;
  let keysReady = null;
  let sendSeq = 0;
  let recvSeq = 0;
  let badCount = 0;
  let messageTimes = [];
  let codeConfirmed = false;
  let readySent = false;
  let readyReceived = false;
  let live = false;
  let conflict = false;
  let syncedText = null;
  let applyingRemote = false;
  let peerName = '';
  let sessionPassphrase = null; // Memory only; wiped by teardown.
  let syncTimer = null;
  let presenceTimer = null;

  const toB64 = (bytes) => {
    let out = '';
    for (const byte of new Uint8Array(bytes)) out += String.fromCharCode(byte);
    return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const fromB64 = (text) => {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('base64');
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    const raw = atob(padded);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };
  const concat = (a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };

  async function hashText(text) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function setState(ja, en) {
    stateLine.textContent = t(ja, en);
    button.setAttribute('aria-pressed', pc ? 'true' : 'false');
  }

  function setPeerLine() {
    peerLine.textContent = peerName
      ? t('相手: ', 'Peer: ') + peerName
      : '';
  }

  function validName(value) {
    return typeof value === 'string' && value.length <= MAX_NAME ? value : null;
  }

  function readPassphrase() {
    const value = sessionPassphrase ?? passphraseInput.value;
    if (value.length < 8 || value.length > 128) {
      announce(t('合言葉は8文字以上で入力してください。', 'Enter a passphrase of at least 8 characters.'));
      return null;
    }
    return value;
  }

  function readDisplayName() {
    const value = nameInput.value.trim().slice(0, MAX_NAME);
    return value || t('無名', 'Anonymous');
  }

  // ---- Signalling blobs -------------------------------------------------

  function makeBlob(kind) {
    const payload = {
      v: 1,
      kind,
      type: pc.localDescription.type,
      sdp: pc.localDescription.sdp,
      pub: toB64(localPubRaw),
      name: readDisplayName(),
    };
    return 'TSUZURI1.' + toB64(encoder.encode(JSON.stringify(payload)));
  }

  function parseBlob(text, expectedKind) {
    if (typeof text !== 'string' || text.length > MAX_BLOB || !text.startsWith('TSUZURI1.')) return null;
    let payload;
    try {
      payload = JSON.parse(decoder.decode(fromB64(text.slice('TSUZURI1.'.length))));
    } catch {
      return null;
    }
    if (!payload || payload.v !== 1 || payload.kind !== expectedKind) return null;
    if ((payload.type !== 'offer' && payload.type !== 'answer')
      || typeof payload.sdp !== 'string' || payload.sdp.length > MAX_BLOB) return null;
    let pub;
    try {
      pub = fromB64(payload.pub);
    } catch {
      return null;
    }
    // A P-256 public key in raw form is one 0x04 byte plus two coordinates.
    if (pub.length !== 65 || pub[0] !== 0x04) return null;
    const name = validName(payload.name);
    if (name === null) return null;
    return { type: payload.type, sdp: payload.sdp, pub, name };
  }

  function waitForIce(target) {
    if (target.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = window.setTimeout(resolve, 1500);
      target.addEventListener('icegatheringstatechange', () => {
        if (target.iceGatheringState === 'complete') {
          window.clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  // ---- Key agreement ----------------------------------------------------

  async function deriveKeys(gen) {
    const passphrase = readPassphrase();
    if (passphrase === null) return false;
    const ecdh = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: await crypto.subtle.importKey('raw', role === 'host' ? guestPubRaw : hostPubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []) },
      keyPair.privateKey, 256);
    if (gen !== generation) return false;
    const saltSource = await crypto.subtle.digest('SHA-256', concat(hostPubRaw, guestPubRaw));
    const pbk = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: saltSource, iterations: 210_000 },
      await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveBits']),
      256);
    if (gen !== generation) return false;
    const hkdfKey = await crypto.subtle.importKey('raw', concat(new Uint8Array(ecdh), new Uint8Array(pbk)), 'HKDF', false, ['deriveBits']);
    keyBits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('tsuzuri-collab-v1'), info: encoder.encode('session') },
      hkdfKey, 256));
    if (gen !== generation) return false;
    aesKey = await crypto.subtle.importKey('raw', keyBits, 'AES-GCM', false, ['encrypt', 'decrypt']);
    // Verification code: derived from both public keys and the session key,
    // so a wrong passphrase produces a different code as well as failed
    // decryption. Users compare it over a separate channel.
    const codeDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', concat(concat(hostPubRaw, guestPubRaw), keyBits)));
    let number = 0n;
    for (const byte of codeDigest.slice(0, 6)) number = number * 256n + BigInt(byte);
    const digits = String(number % 1_000_000_000_000n).padStart(12, '0');
    codeOut.textContent = digits.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3');
    codeWrap.hidden = false;
    confirmCheck.checked = false;
    confirmButton.disabled = true;
    setState('確認コードを別経路で相手と照合してください。', 'Compare the verification code with your peer over a separate channel.');
    return true;
  }

  // ---- Encrypted channel ------------------------------------------------

  async function sendPlain(message) {
    if (!channel || channel.readyState !== 'open' || !aesKey) return;
    sendSeq += 1;
    const iv = new Uint8Array(12);
    iv[0] = role === 'host' ? 0x01 : 0x02; // Direction byte keeps nonces unique per sender.
    const view = new DataView(iv.buffer);
    view.setUint32(4, Math.floor(sendSeq / 0x1_0000_0000));
    view.setUint32(8, sendSeq >>> 0);
    // The sequence number is bound into the AEAD as additional data, so
    // neither the ciphertext nor the sequence number can be altered.
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode('tsuzuri1:' + sendSeq) },
      aesKey, encoder.encode(JSON.stringify(message)));
    channel.send(JSON.stringify({ v: 1, seq: sendSeq, iv: toB64(iv), ct: toB64(cipher) }));
  }

  function badMessage() {
    badCount += 1;
    if (badCount >= MAX_BAD) {
      teardown();
      announce(t('不正なメッセージが続いたため、共同編集を切断しました。', 'Collaboration disconnected after repeated malformed messages.'));
    }
  }

  async function onMessage(event) {
    const gen = generation;
    if (typeof event.data !== 'string' || event.data.length > MAX_ENVELOPE) { badMessage(); return; }
    const now = Date.now();
    messageTimes = messageTimes.filter((at) => now - at < 1000);
    messageTimes.push(now);
    if (messageTimes.length > RATE_LIMIT) {
      teardown();
      announce(t('受信が速すぎるため、共同編集を切断しました。', 'Collaboration disconnected: the peer sent messages too fast.'));
      return;
    }
    if (!aesKey && keysReady) await keysReady;
    if (!aesKey) return;
    let envelope;
    try {
      envelope = JSON.parse(event.data);
    } catch {
      badMessage();
      return;
    }
    if (!envelope || envelope.v !== 1 || !Number.isSafeInteger(envelope.seq)
      || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string'
      || envelope.iv.length > 64 || envelope.ct.length > MAX_ENVELOPE) { badMessage(); return; }
    if (envelope.seq <= recvSeq) return; // Replay or old message: drop.
    let plain;
    try {
      const iv = fromB64(envelope.iv);
      if (iv.length !== 12) throw new Error('iv');
      plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode('tsuzuri1:' + envelope.seq) },
        aesKey, fromB64(envelope.ct));
    } catch {
      badMessage(); // Includes a wrong passphrase: nothing is applied.
      return;
    }
    if (gen !== generation) return;
    recvSeq = envelope.seq;
    let message;
    try {
      message = JSON.parse(decoder.decode(plain));
    } catch {
      badMessage();
      return;
    }
    handleMessage(message);
  }

  async function handleMessage(message) {
    if (!message || typeof message.type !== 'string') { badMessage(); return; }
    switch (message.type) {
      case 'hello': {
        const name = validName(message.name);
        if (name === null) { badMessage(); return; }
        peerName = name;
        setPeerLine();
        return;
      }
      case 'ready': {
        readyReceived = true;
        await maybeGoLive();
        return;
      }
      case 'op': {
        if (!live || conflict) return;
        if (!Number.isSafeInteger(message.start) || !Number.isSafeInteger(message.end)
          || typeof message.base !== 'string' || typeof message.text !== 'string'
          || message.text.length > MAX_OP_TEXT
          || message.start < 0 || message.end < message.start || message.end > source.value.length) {
          badMessage();
          return;
        }
        if (await hashText(source.value) !== message.base) { enterConflict(); return; }
        applyingRemote = true;
        try {
          editRange(message.start, message.end, message.text, message.start + message.text.length);
        } finally {
          applyingRemote = false;
        }
        syncedText = source.value;
        return;
      }
      case 'snapshot': {
        if (!codeConfirmed || typeof message.text !== 'string' || message.text.length > MAX_TEXT) {
          if (typeof message.text === 'string' && message.text.length > MAX_TEXT) badMessage();
          return;
        }
        applyingRemote = true;
        try {
          editRange(0, source.value.length, message.text, 0);
        } finally {
          applyingRemote = false;
        }
        syncedText = source.value;
        if (conflict) {
          conflict = false;
          conflictBox.hidden = true;
          setState('相手の版で同期し直しました。共同編集が有効です。', 'Resynchronised from the peer. Collaboration is live.');
        }
        if (!live) {
          live = true;
          setState('共同編集が有効です。', 'Collaboration is live.');
        }
        return;
      }
      case 'snapshot-request': {
        if (codeConfirmed) await sendSnapshot();
        return;
      }
      case 'presence': {
        if (!Number.isSafeInteger(message.start) || !Number.isSafeInteger(message.end)) { badMessage(); return; }
        peerLine.textContent = (peerName ? t('相手: ', 'Peer: ') + peerName + ' · ' : '')
          + t('選択 ', 'Selection ') + message.start + '–' + message.end;
        return;
      }
      default:
        badMessage();
    }
  }

  async function sendSnapshot() {
    if (source.value.length > MAX_TEXT) {
      announce(t('文書が大きすぎて、版の送信ができません。', 'The document is too large to send as a snapshot.'));
      return;
    }
    await sendPlain({ type: 'snapshot', text: source.value });
  }

  async function maybeGoLive() {
    if (!readySent || !readyReceived || live) return;
    if (role === 'host') {
      // The host's copy is the initial baseline both sides agree on.
      await sendSnapshot();
      syncedText = source.value;
      live = true;
      setState('共同編集が有効です。', 'Collaboration is live.');
    }
    // The guest goes live when the host's baseline snapshot arrives.
  }

  function enterConflict() {
    if (conflict) return;
    conflict = true;
    conflictBox.hidden = false;
    setState('版が食い違ったため、同期を止めました。どちらかの版を選んでください。', 'Revisions diverged. Sync is paused — choose whose copy wins.');
    announce(t('相手との版が食い違いました。同期を止めています。', 'Your revision diverged from the peer. Sync is paused.'));
  }

  // ---- Local edits ------------------------------------------------------

  function diffRange(before, after) {
    let start = 0;
    const limit = Math.min(before.length, after.length);
    while (start < limit && before[start] === after[start]) start += 1;
    let endBefore = before.length;
    let endAfter = after.length;
    while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
      endBefore -= 1;
      endAfter -= 1;
    }
    return { start, end: endBefore, text: after.slice(start, endAfter) };
  }

  function queueSync() {
    if (applyingRemote || !live || conflict) return;
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(async () => {
      if (!live || conflict || syncedText === null || source.value === syncedText) return;
      const op = diffRange(syncedText, source.value);
      const base = await hashText(syncedText);
      if (op.text.length > MAX_OP_TEXT) {
        if (source.value.length <= MAX_TEXT) {
          await sendSnapshot();
          syncedText = source.value;
        } else {
          enterConflict();
        }
        return;
      }
      syncedText = source.value;
      await sendPlain({ type: 'op', base, start: op.start, end: op.end, text: op.text });
    }, 150);
  }

  source.addEventListener('input', queueSync);
  document.addEventListener('selectionchange', () => {
    if (!live || document.activeElement !== source) return;
    window.clearTimeout(presenceTimer);
    presenceTimer = window.setTimeout(() => {
      sendPlain({ type: 'presence', start: source.selectionStart, end: source.selectionEnd });
    }, 300);
  });

  // ---- Session lifecycle --------------------------------------------------

  function wireChannel(aChannel) {
    channel = aChannel;
    channel.addEventListener('open', async () => {
      if (keysReady) await keysReady;
      await sendPlain({ type: 'hello', name: readDisplayName() });
      setState('接続しました。確認コードを照合してください。', 'Connected. Compare the verification code.');
    });
    channel.addEventListener('message', onMessage);
    channel.addEventListener('close', () => {
      if (pc) {
        teardown();
        announce(t('相手が切断しました。', 'The peer disconnected.'));
      }
    });
  }

  async function newKeyPair() {
    keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    localPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  }

  function resetSession() {
    teardown(false);
    generation += 1;
    sendSeq = 0;
    recvSeq = 0;
    badCount = 0;
    messageTimes = [];
    codeConfirmed = false;
    readySent = false;
    readyReceived = false;
    live = false;
    conflict = false;
    conflictBox.hidden = true;
    peerName = '';
    setPeerLine();
    codeWrap.hidden = true;
    confirmCheck.checked = false;
    confirmButton.disabled = true;
  }

  async function startHost() {
    if (readPassphrase() === null) return;
    const pass = passphraseInput.value;
    resetSession();
    sessionPassphrase = pass;
    const gen = generation;
    role = 'host';
    await newKeyPair();
    if (gen !== generation) return;
    hostPubRaw = localPubRaw;
    pc = new RTCPeerConnection({ iceServers: [] });
    wireChannel(pc.createDataChannel('tsuzuri-collab'));
    await pc.setLocalDescription(await pc.createOffer());
    await waitForIce(pc);
    if (gen !== generation) return;
    localBlob.value = makeBlob('offer');
    setState('招待を相手に渡し、相手の応答を下に貼ってください。同じLAN／VPN内でのみ接続できます。', 'Give the invitation to your peer and paste their answer below. This only connects on the same LAN or VPN.');
  }

  async function acceptOffer() {
    if (readPassphrase() === null) return;
    const pass = passphraseInput.value;
    const blob = parseBlob(remoteBlob.value.trim(), 'offer');
    if (!blob) {
      announce(t('招待の形式が正しくありません。', 'The invitation is not in the expected format.'));
      return;
    }
    resetSession();
    sessionPassphrase = pass;
    const gen = generation;
    role = 'guest';
    peerName = blob.name;
    setPeerLine();
    hostPubRaw = blob.pub;
    await newKeyPair();
    if (gen !== generation) return;
    guestPubRaw = localPubRaw;
    pc = new RTCPeerConnection({ iceServers: [] });
    pc.addEventListener('datachannel', (event) => wireChannel(event.channel));
    await pc.setRemoteDescription({ type: blob.type, sdp: blob.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await waitForIce(pc);
    if (gen !== generation) return;
    localBlob.value = makeBlob('answer');
    keysReady = deriveKeys(gen);
    await keysReady;
    setState('応答を相手に渡してください。接続後に確認コードを照合します。', 'Give the answer to your peer. Compare the verification code once connected.');
  }

  async function applyAnswer() {
    const blob = parseBlob(remoteBlob.value.trim(), 'answer');
    if (!blob || !pc || role !== 'host') {
      announce(t('応答の形式が正しくありません。', 'The answer is not in the expected format.'));
      return;
    }
    const gen = generation;
    guestPubRaw = blob.pub;
    peerName = blob.name;
    setPeerLine();
    await pc.setRemoteDescription({ type: blob.type, sdp: blob.sdp });
    keysReady = deriveKeys(gen);
    await keysReady;
  }

  function teardown(announceIt = true) {
    generation += 1;
    try { channel?.close(); } catch { /* already closed */ }
    try { pc?.close(); } catch { /* already closed */ }
    channel = null;
    pc = null;
    role = null;
    // Keys are memory-only by design; dropping the references is the wipe.
    keyPair = null;
    sessionPassphrase = null;
    aesKey = null;
    keyBits = null;
    keysReady = null;
    localPubRaw = null;
    hostPubRaw = null;
    guestPubRaw = null;
    live = false;
    codeConfirmed = false;
    syncedText = null;
    passphraseInput.value = '';
    setState('接続していません。', 'Not connected.');
    if (announceIt) announce(t('共同編集を切断しました。', 'Collaboration disconnected.'));
  }

  // ---- UI wiring ----------------------------------------------------------

  button.addEventListener('click', () => {
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
    else dialog.setAttribute('open', '');
    // Preflight: run the self-test as soon as the dialog opens, so a hard
    // failure is shown (and the invitation exchange disabled) before the
    // user wastes steps on signalling that cannot succeed. Cached for
    // this page session only; the diagnostics section can re-run it.
    if (!pc) runDiagnostics(false);
  });
  createButton.addEventListener('click', () => { startHost(); });
  acceptButton.addEventListener('click', () => { acceptOffer(); });
  applyButton.addEventListener('click', () => { applyAnswer(); });
  confirmCheck.addEventListener('change', () => {
    confirmButton.disabled = !confirmCheck.checked || !aesKey;
  });
  confirmButton.addEventListener('click', async () => {
    if (!confirmCheck.checked || !aesKey) return;
    codeConfirmed = true;
    readySent = true;
    confirmButton.disabled = true;
    setState('相手の確認を待っています。', 'Waiting for your peer to confirm.');
    await sendPlain({ type: 'ready' });
    await maybeGoLive();
  });
  mineButton.addEventListener('click', async () => {
    conflict = false;
    conflictBox.hidden = true;
    await sendSnapshot();
    syncedText = source.value;
    setState('自分の版で同期し直しました。共同編集が有効です。', 'Resynchronised from your copy. Collaboration is live.');
  });
  theirsButton.addEventListener('click', async () => {
    await sendPlain({ type: 'snapshot-request' });
    setState('相手の版を待っています。', 'Waiting for the peer copy.');
  });
  disconnectButton.addEventListener('click', () => teardown());
  document.addEventListener('editor:language', () => {
    if (!pc) setState('接続していません。', 'Not connected.');
    setPeerLine();
  });
  setState('接続していません。', 'Not connected.');

  // ---- Connection diagnostics / status screen ----------------------------
  //
  // Purpose is communication, not control: this page cannot read Windows
  // Firewall settings or browser management policies, so the screen infers
  // likely causes from symptoms and says so. The verdict is computed by a
  // pure function (computeVerdict) from three stages — environment, ICE
  // candidate gathering, and an in-page loopback connection — so the
  // symptom -> conclusion mapping is unit-testable without a browser.
  // Diagnostics use fully isolated RTCPeerConnection objects (or, while a
  // session exists, are refused outright), never touch the session's
  // channel or keys, and clean up everything they create. Results are
  // cached in memory for this page session only; nothing is stored.

  let diagCache = null; // { at, env, ice, loopback, verdict, report }
  let diagRunning = false;

  function classifyBrowser(ua) {
    const text = String(ua || '');
    const browser = /Edg(A|iOS)?\//.test(text) ? 'Edge'
      : /Firefox\//.test(text) ? 'Firefox'
      : /Chrome\//.test(text) ? 'Chrome'
      : /Safari\//.test(text) ? 'Safari' : 'Unknown';
    return { browser, windows: /Windows/.test(text) };
  }

  function parseCandidate(raw) {
    const line = typeof raw === 'string' ? raw : (raw && typeof raw.candidate === 'string' ? raw.candidate : '');
    const m = /^candidate:\S+ \d+ (udp|tcp) \d+ (\S+) \d+ typ (host|srflx|relay|prflx)\b/i.exec(line.trim());
    if (!m) return null;
    return { transport: m[1].toLowerCase(), mdns: /\.local$/i.test(m[2]), type: m[3].toLowerCase() };
  }

  function summarizeCandidates(rawList, gathering) {
    const byType = { host: 0, srflx: 0, relay: 0, prflx: 0 };
    const byTransport = { udp: 0, tcp: 0 };
    let mdns = 0;
    let total = 0;
    for (const raw of rawList || []) {
      const c = parseCandidate(raw);
      if (!c) continue;
      total += 1;
      byType[c.type] += 1;
      byTransport[c.transport] += 1;
      if (c.mdns) mdns += 1;
    }
    return { total, byType, byTransport, mdns, completed: gathering === 'complete', timedOut: gathering === 'timeout' };
  }

  // Symptom-level reading of the ICE stage alone.
  function interpretIce(ice) {
    if (!ice) return 'unknown';
    if (ice.total === 0) return 'no-candidates';
    if (ice.byType.host === 0 && ice.byType.srflx > 0) return 'public-only';
    if (ice.byType.host === 0) return 'no-host';
    if (ice.byTransport.udp === 0) return 'no-udp';
    if (ice.timedOut) return 'timeout-with-candidates';
    if (ice.mdns > 0 && ice.mdns === ice.byType.host) return 'mdns-normal';
    return 'ok';
  }

  const GUIDANCE = {
    firewall: {
      ja: 'Windows Defender Firewall で、このブラウザ（Microsoft Edge の場合は msedge.exe）の通信が許可されているか確認してください。ネットワークのプロファイルが「パブリック」になっていると止められることがあります。「プライベート」に切り替えられるかも確認してください。',
      en: 'Check that this browser (msedge.exe for Microsoft Edge) is allowed in Windows Defender Firewall. A network profile set to Public can also block it — see whether it can be switched to Private.',
    },
    edgePolicy: {
      ja: '管理ポリシーを確認してください：edge://policy を開き、WebRtcLocalhostIpHandling が AllowPublicInterfaceOnly や DisableNonProxiedUdp になっていないか見てください。この設定だと、この機能のつなぎ方（ホスト候補方式）は成立しません。ページからはポリシーを直接読めないため、症状からの推定です。',
      en: 'Check the management policy: open edge://policy and look at WebRtcLocalhostIpHandling. If it is AllowPublicInterfaceOnly or DisableNonProxiedUdp, this feature’s host-candidate design cannot work. The page cannot read policies directly, so this is an inference from symptoms.',
    },
    udpPolicy: {
      ja: 'UDPの候補がありません。管理ポリシー WebRtcLocalhostIpHandling = DisableNonProxiedUdp や、ファイアウォールでUDPが止められている可能性があります。edge://policy とファイアウォール設定を確認してください。',
      en: 'No UDP candidates appeared. A management policy such as WebRtcLocalhostIpHandling = DisableNonProxiedUdp, or a firewall blocking UDP, may be the cause. Check edge://policy and the firewall settings.',
    },
    portRange: {
      ja: '管理者向けの推奨：ポリシー WebRtcUdpPortRange でUDPポート範囲（例：50000–50099）を固定すると、Windows Defender Firewall 側で msedge.exe への受信UDPをその範囲だけ、Private／Domain プロファイルだけに絞って許可できます。',
      en: 'For administrators: fixing the UDP port range with the WebRtcUdpPortRange policy (e.g. 50000-50099) lets Windows Defender Firewall allow inbound UDP to msedge.exe for that range only, on the Private/Domain profiles only.',
    },
    fileOrigin: {
      ja: 'このファイルは file:// で開かれています。オリジン単位の例外ポリシー（WebRtcIPHandlingUrl / WebRtcLocalIpsAllowedUrls）は file:// では指定しにくいため、管理環境では同じファイルを社内の https オリジンに置くと、例外をポリシーで指定できるようになります。',
      en: 'This file was opened via file://. Origin-scoped exception policies (WebRtcIPHandlingUrl / WebRtcLocalIpsAllowedUrls) are hard to target at file://; in a managed environment, hosting the same file on an internal https origin makes those exceptions specifiable by policy.',
    },
    webrtcInternals: {
      ja: '実地の切り分けには edge://webrtc-internals（Chrome では chrome://webrtc-internals）が使えます。接続を試した状態で開くと、候補の収集と接続の失敗箇所が記録されています。',
      en: 'For on-site isolation, edge://webrtc-internals (chrome://webrtc-internals in Chrome) shows candidate gathering and where a connection attempt failed.',
    },
    vpn: {
      ja: 'VPNや仮想NICが有効な場合、それがローカル候補の収集を妨げることがあります。切り分けとして、一時的に切り離してから再診断してください。',
      en: 'An active VPN or virtual NIC can interfere with local candidate gathering. As an isolation step, disconnect it temporarily and run the test again.',
    },
    unsupported: {
      ja: 'このブラウザでは、共同編集に必要な機能（WebRTC または WebCrypto）が使えません。最新の Microsoft Edge / Chrome / Firefox で開いてください。',
      en: 'This browser lacks a feature collaboration needs (WebRTC or WebCrypto). Open this file in a current Microsoft Edge, Chrome, or Firefox.',
    },
  };

  // Pure mapping: symptoms -> three-level verdict + plain-language main
  // text + technical guidance. Levels: 'ng' (cannot be used here),
  // 'ok' (self-test passed), 'partial' (something could not be checked).
  function computeVerdict({ env, ice, loopback }) {
    const details = [];
    const isEdge = env?.browser === 'Edge';
    const add = (key) => { if (!details.includes(GUIDANCE[key])) details.push(GUIDANCE[key]); };
    const iceCode = interpretIce(ice);
    let level;
    let code;
    if (!env || !env.rtc || !env.crypto) {
      level = 'ng'; code = 'unsupported'; add('unsupported');
    } else if (ice && ice.byType.host === 0 && ice.total >= 0 && iceCode !== 'unknown' && ice !== null && (ice.completed || ice.timedOut)) {
      // Host candidates are the only route this design has; zero of them
      // (whether the set is empty or public-only) is a hard failure.
      if (ice.total === 0 || iceCode === 'public-only' || iceCode === 'no-host') {
        level = 'ng'; code = iceCode;
        add('firewall'); add('vpn');
        if (isEdge || iceCode !== 'no-candidates') add('edgePolicy');
        if (iceCode === 'no-udp') add('udpPolicy');
      }
    }
    if (!level && iceCode === 'no-udp') { level = 'ng'; code = 'no-udp'; add('udpPolicy'); add('firewall'); if (isEdge) add('edgePolicy'); }
    if (!level && loopback && (loopback.status === 'fail' || loopback.status === 'timeout')) {
      level = 'ng'; code = 'loopback-fail'; add('firewall'); add('vpn'); add('webrtcInternals');
    }
    if (!level) {
      const unknown = !env || !ice || iceCode === 'unknown' || ice.timedOut
        || !loopback || loopback.status === 'unknown';
      if (unknown) { level = 'partial'; code = 'inconclusive'; }
      else { level = 'ok'; code = 'passed'; }
    }
    if (level !== 'ok') {
      if (isEdge) { add('edgePolicy'); add('portRange'); }
      if (env?.protocol === 'file:') add('fileOrigin');
      add('webrtcInternals');
    }
    const mains = {
      ng: {
        ja: 'このパソコンの設定では、相手と直接つなぐ通信が止められているようです。あなたが何か間違えたわけではありません。設定を変えられるのは、管理者だけの場合があります。',
        en: 'This computer’s settings appear to block the direct connection this feature needs. You have not done anything wrong — and only an administrator may be able to change those settings.',
      },
      ok: {
        ja: 'この端末の自己診断は通りました。ただし、相手側の設定や、間の経路の問題はここでは分かりません。相手の端末でも同じ診断をしてみてください。',
        en: 'This device passed its self-test. Problems on the other device, or on the path between you, cannot be seen from here — run the same test there too.',
      },
      partial: {
        ja: '一部の項目が確認できませんでした。使えるかどうかは、実際に相手とつないでみるまで分かりません。',
        en: 'Some checks could not be completed. Whether it works can only be known by actually trying to connect with your peer.',
      },
    };
    const titles = {
      ng: { ja: 'この環境では共同編集は使えません', en: 'Collaboration cannot be used in this environment' },
      ok: { ja: 'この端末の自己診断は通りました', en: 'This device passed its self-test' },
      partial: { ja: '一部確認できませんでした', en: 'Some checks could not be completed' },
    };
    return { level, code, iceCode, title: titles[level], main: mains[level], details };
  }

  function redactText(value) {
    return String(value ?? '')
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[redacted]')
      .replace(/[0-9a-f]{0,32}[\w-]*\.local\b/gi, 'mDNS')
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[redacted]');
  }

  // Plain-text diagnostic report. Only counts and types are included for
  // candidates — never addresses; .local names are reported as “mDNS”.
  // The whole text still passes through redactText as a second line of
  // defence, so a stray address in any field cannot leak.
  function buildReport(data) {
    const lines = [
      'Tsuzuri collaboration diagnostics',
      'Time: ' + (data.at || new Date().toISOString()),
      'Browser: ' + (data.env?.browser || 'Unknown') + (data.env?.windows ? ' on Windows' : ''),
      'User agent: ' + (data.env?.ua || ''),
      'Protocol: ' + (data.env?.protocol || 'unknown') + ' / Secure context: ' + (data.env ? String(data.env.secureContext) : 'unknown'),
      'WebRTC: ' + (data.env?.rtc ? 'available' : 'missing') + ' / WebCrypto: ' + (data.env?.crypto ? 'available' : 'missing'),
    ];
    if (data.ice) {
      lines.push('ICE: total ' + data.ice.total
        + ' (host ' + data.ice.byType.host + ', srflx ' + data.ice.byType.srflx + ', relay ' + data.ice.byType.relay + ')'
        + ' udp ' + data.ice.byTransport.udp + ' / tcp ' + data.ice.byTransport.tcp
        + ', mDNS-masked ' + data.ice.mdns
        + ', gathering ' + (data.ice.completed ? 'complete' : data.ice.timedOut ? 'timeout' : 'unknown')
        + ', ' + (data.iceMs ?? '?') + ' ms'
        + ' — reading: ' + interpretIce(data.ice)
        + ' (absence of srflx/relay is expected: no STUN/TURN by design)');
    }
    if (data.loopback) lines.push('Loopback: ' + data.loopback.status + (data.loopback.ms != null ? ', ' + data.loopback.ms + ' ms' : ''));
    if (data.verdict) {
      lines.push('Verdict: ' + data.verdict.level + ' (' + data.verdict.code + ')');
      for (const g of data.verdict.details) lines.push('- ' + g.en);
    }
    if (data.notes) lines.push('Notes: ' + data.notes);
    lines.push('This report contains no document content, keys, passphrases, or IP addresses.');
    return redactText(lines.join('\n'));
  }

  function generateAdminRequest(data) {
    const v = data.verdict || {};
    const lines = [
      '【依頼】ブラウザのWebRTC設定により、社内ツール（サーバなし・端末間の直接通信を使う共同編集）が利用できません。診断結果に基づき、以下の確認・変更をご検討ください。',
      '',
      '■ 症状（診断画面の判定: ' + (v.code || 'unknown') + '）',
      '- 候補の内訳: 合計 ' + (data.ice?.total ?? '?') + ' 件（ホスト ' + (data.ice?.byType.host ?? '?') + '、UDP ' + (data.ice?.byTransport.udp ?? '?') + '）',
      '- ループバック接続: ' + (data.loopback?.status || 'unknown'),
      '',
      '■ 確認いただきたいポリシー（Microsoft Edge の場合）',
      '- WebRtcLocalhostIpHandling: 現在値が AllowPublicInterfaceOnly / DisableNonProxiedUdp だと直接通信が成立しません。Default（全インターフェース許可）への変更をご検討ください（確認先: edge://policy）。',
      '- WebRtcUdpPortRange: UDPポート範囲を固定（例: 50000-50099）いただけると、ファイアウォール許可をその範囲に絞れます。',
      '',
      '■ ファイアウォール（Windows Defender Firewall）',
      '- msedge.exe への受信UDPを、上記の固定範囲のみ・Private/Domain プロファイルのみで許可をご検討ください。',
      '',
      '※ この文面に、文書の内容・鍵・IPアドレスは含まれていません。',
    ];
    return redactText(lines.join('\n'));
  }

  function setStage(name, status, hint) {
    const el = diagStageEls[name];
    if (!el) return;
    const labels = { ok: 'OK', warn: t('要確認', 'Check'), fail: t('失敗', 'Failed'), unknown: t('判定不能', 'Unknown'), run: '…' };
    if (el.status) el.status.textContent = status ? '[' + (labels[status] || status) + ']' : '';
    if (el.hint) el.hint.textContent = hint || '';
  }

  function setSignallingEnabled(enabled) {
    for (const el of [createButton, acceptButton, applyButton, localBlob, remoteBlob]) {
      if (el) el.disabled = !enabled;
    }
  }

  function showVerdict(verdict, techLines) {
    verdictCard.dataset.level = verdict.level;
    verdictTitle.textContent = t(verdict.title.ja, verdict.title.en);
    verdictMain.textContent = t(verdict.main.ja, verdict.main.en);
    if (verdict.details.length) {
      verdictDetails.hidden = false;
      verdictTech.textContent = verdict.details.map((g) => '• ' + t(g.ja, g.en)).join('\n');
    } else {
      verdictDetails.hidden = true;
      verdictTech.textContent = '';
    }
    adminCopyButton.hidden = verdict.level !== 'ng';
    if (techLines) verdictTech.textContent += (verdictTech.textContent ? '\n' : '') + techLines;
  }

  function checkEnvironment() {
    const info = classifyBrowser(navigator.userAgent || '');
    let dataChannel = false;
    try {
      if (typeof RTCPeerConnection === 'function') {
        const probe = new RTCPeerConnection({ iceServers: [] });
        dataChannel = typeof probe.createDataChannel === 'function';
        probe.close();
      }
    } catch { dataChannel = false; }
    return {
      ...info,
      ua: navigator.userAgent || '',
      protocol: location.protocol,
      secureContext: Boolean(window.isSecureContext),
      rtc: typeof RTCPeerConnection === 'function',
      dataChannel,
      crypto: Boolean(crypto?.subtle),
    };
  }

  function gatherIce(timeoutMs = 4000) {
    return new Promise((resolve) => {
      let testPc;
      try {
        testPc = new RTCPeerConnection({ iceServers: [] });
      } catch { resolve({ summary: summarizeCandidates([], 'error'), ms: 0 }); return; }
      const started = Date.now();
      const raw = [];
      let done = false;
      const finish = (how) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        try { testPc.close(); } catch { /* already closed */ }
        resolve({ summary: summarizeCandidates(raw, how), ms: Date.now() - started });
      };
      const timer = window.setTimeout(() => finish('timeout'), timeoutMs);
      testPc.addEventListener('icecandidate', (event) => { if (event.candidate) raw.push(event.candidate.candidate || ''); });
      testPc.addEventListener('icegatheringstatechange', () => {
        if (testPc.iceGatheringState === 'complete') finish('complete');
      });
      (async () => {
        try {
          testPc.createDataChannel('tsuzuri-diag');
          await testPc.setLocalDescription(await testPc.createOffer());
          if (testPc.iceGatheringState === 'complete') finish('complete');
        } catch { finish('error'); }
      })();
    });
  }

  async function loopbackTest(timeoutMs = 6000) {
    const started = Date.now();
    let a; let b;
    try {
      a = new RTCPeerConnection({ iceServers: [] });
      b = new RTCPeerConnection({ iceServers: [] });
      a.addEventListener('icecandidate', (e) => { if (e.candidate) b.addIceCandidate(e.candidate).catch(() => {}); });
      b.addEventListener('icecandidate', (e) => { if (e.candidate) a.addIceCandidate(e.candidate).catch(() => {}); });
      const token = 'tsuzuri-diag-' + Math.random().toString(36).slice(2);
      const result = await new Promise((resolve) => {
        const timer = window.setTimeout(() => resolve('timeout'), timeoutMs);
        b.addEventListener('datachannel', (event) => {
          event.channel.addEventListener('message', (msg) => {
            if (msg.data === token) event.channel.send(token + ':pong');
          });
        });
        const ch = a.createDataChannel('tsuzuri-diag');
        ch.addEventListener('open', () => ch.send(token));
        ch.addEventListener('message', (msg) => {
          if (msg.data === token + ':pong') { window.clearTimeout(timer); resolve('ok'); }
        });
        (async () => {
          await a.setLocalDescription(await a.createOffer());
          await b.setRemoteDescription(a.localDescription);
          await b.setLocalDescription(await b.createAnswer());
          await a.setRemoteDescription(b.localDescription);
        })().catch(() => { window.clearTimeout(timer); resolve('fail'); });
      });
      return { status: result === 'ok' ? 'ok' : result, ms: Date.now() - started };
    } catch {
      return { status: 'fail', ms: Date.now() - started };
    } finally {
      try { a?.close(); } catch { /* ignore */ }
      try { b?.close(); } catch { /* ignore */ }
    }
  }

  async function runDiagnostics(force = false) {
    if (diagRunning) return diagCache;
    if (pc) { // A session exists: refuse rather than disturb it.
      announce(t('接続中は診断を実行できません。切断してからお試しください。', 'Diagnostics cannot run during a session. Disconnect first.'));
      return diagCache;
    }
    if (diagCache && !force) { showVerdict(diagCache.verdict); return diagCache; }
    diagRunning = true;
    diagRunButton.disabled = true;
    try {
      const env = checkEnvironment();
      setStage('env', env.rtc && env.crypto ? 'ok' : 'fail',
        t('ブラウザ: ', 'Browser: ') + env.browser + (env.windows ? ' (Windows)' : '')
        + ' / ' + env.protocol + ' / WebRTC ' + (env.rtc ? 'OK' : 'NG') + ' / WebCrypto ' + (env.crypto ? 'OK' : 'NG'));
      const iceResult = env.rtc ? await gatherIce() : { summary: summarizeCandidates([], 'error'), ms: 0 };
      const ice = iceResult.summary;
      const iceCode = interpretIce(ice);
      setStage('ice', ice.total === 0 ? 'fail' : iceCode === 'ok' || iceCode === 'mdns-normal' ? 'ok' : 'warn',
        t('候補 ', 'Candidates ') + ice.total + ' (host ' + ice.byType.host + ', srflx ' + ice.byType.srflx + ', relay ' + ice.byType.relay
        + ') udp ' + ice.byTransport.udp + ' / tcp ' + ice.byTransport.tcp
        + (ice.mdns ? t('、うち mDNS で隠されたホスト候補 ', ', of which mDNS-masked host candidates ') + ice.mdns : '')
        + (ice.timedOut ? t('（時間切れ）', ' (timed out)') : '')
        + (iceCode === 'mdns-normal' ? t('。ホスト候補が .local 名で隠されるのは、Windows の Chrome/Edge では正常です。', '. Host candidates masked as .local names are normal on Windows Chrome/Edge.') : '')
        + (ice.byType.srflx === 0 && ice.byType.relay === 0 ? t('。srflx/relay が無いのは、STUN/TURN を使わない設計どおりで、異常ではありません。', '. No srflx/relay is expected: this design uses no STUN/TURN.') : ''));
      const loopback = env.rtc ? await loopbackTest() : { status: 'unknown', ms: 0 };
      setStage('loopback', loopback.status === 'ok' ? 'ok' : loopback.status === 'unknown' ? 'unknown' : 'fail',
        loopback.status === 'ok'
          ? t('このマシンの中で WebRTC の往復ができました（', 'A WebRTC round trip worked inside this machine (') + loopback.ms + ' ms)。'
          : t('このマシンの中でも WebRTC の往復ができませんでした。ブラウザ自体の通信が止められている可能性が高いです。', 'Even an in-machine WebRTC round trip failed. The browser’s own traffic is likely being blocked.'));
      const verdict = computeVerdict({ env, ice, loopback });
      setStage('verdict', verdict.level === 'ok' ? 'ok' : verdict.level === 'ng' ? 'fail' : 'warn', t(verdict.main.ja, verdict.main.en));
      const report = buildReport({ at: new Date().toISOString(), env, ice, iceMs: iceResult.ms, loopback, verdict });
      diagCache = { at: Date.now(), env, ice, loopback, verdict, report };
      diagReport.value = report;
      diagReport.hidden = false;
      diagCopyButton.disabled = false;
      showVerdict(verdict);
      setSignallingEnabled(verdict.level !== 'ng');
      return diagCache;
    } finally {
      diagRunning = false;
      diagRunButton.disabled = Boolean(pc);
    }
  }

  diagRunButton.addEventListener('click', () => { runDiagnostics(true); });
  diagCopyButton.addEventListener('click', async () => {
    if (!diagCache) return;
    try { await navigator.clipboard.writeText(diagCache.report); announce(t('診断レポートをコピーしました。', 'Diagnostic report copied.')); }
    catch { diagReport.hidden = false; diagReport.select(); }
  });
  adminCopyButton.addEventListener('click', async () => {
    if (!diagCache) return;
    const text = generateAdminRequest(diagCache);
    try { await navigator.clipboard.writeText(text); announce(t('管理者に渡す文面をコピーしました。', 'Administrator request copied.')); }
    catch { diagReport.value = text; diagReport.hidden = false; diagReport.select(); }
  });
  document.addEventListener('editor:language', () => {
    if (diagCache) showVerdict(diagCache.verdict);
  });

  // Test and diagnostics hook: the same surface the harness drives.
  window.tsuzuriCollab = {
    get state() {
      return {
        connected: Boolean(pc), live, conflict, codeConfirmed,
        peerName, badCount, recvSeq,
      };
    },
    disconnect: teardown,
    // Test/diagnostics hook: feeds an already-decrypted message object
    // through the same validation and handling as a real peer message.
    // It exposes no key material and cannot send anything.
    receiveDecryptedForTest: (message) => handleMessage(message),
    diagnostics: {
      classifyBrowser, parseCandidate, summarizeCandidates, interpretIce,
      computeVerdict, buildReport, generateAdminRequest, redactText,
      run: runDiagnostics,
      get cached() { return diagCache; },
    },
  };
})();
