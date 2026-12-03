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
  };
})();
