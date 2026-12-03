// Tests for the collaboration feature (src/collab.js) in the built index.html.
//
// Two tiers, kept separate on purpose:
//  1. This suite drives the BUILT index.html in jsdom with a stubbed
//     RTCPeerConnection loopback pair. It verifies the protocol and the
//     cryptography end to end (key agreement, AES-GCM, sequence numbers,
//     schema validation, conflict handling) — everything except the real
//     WebRTC transport itself.
//  2. Real-browser WebRTC (ICE, DTLS, DataChannel delivery) is NOT covered
//     here and was not run in the development environment (no browser
//     engine with WebRTC was available). It needs a manual two-browser
//     check on the same LAN before this is called verified in production.
//
// Setup (test-only dependency; the product itself stays dependency-free):
//   npm --prefix tests install
// Run:
//   node --test tests/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- DataChannel loopback stub ------------------------------------------
const pcs = [];
const sentLog = [];
class FakeChannel {
  constructor(label) { this.label = label; this.readyState = 'connecting'; this._l = {}; this._pair = null; this._closed = false; }
  addEventListener(type, fn) { (this._l[type] ||= []).push(fn); }
  removeEventListener() {}
  _emit(type, event = {}) { for (const fn of this._l[type] || []) fn(event); }
  send(data) {
    if (this._closed || this.readyState !== 'open') return;
    sentLog.push({ from: this.label, data });
    const pair = this._pair;
    setTimeout(() => { if (pair && !pair._closed) pair._emit('message', { data }); }, 0);
  }
  close() {
    if (this._closed) return;
    this._closed = true; this.readyState = 'closed';
    const pair = this._pair;
    if (pair && !pair._closed) { pair._closed = true; pair.readyState = 'closed'; pair._emit('close'); }
  }
}
class FakePC {
  constructor() { this.iceGatheringState = 'complete'; this._l = {}; this.localDescription = null; this.remoteDescription = null; pcs.push(this); }
  addEventListener(type, fn) { (this._l[type] ||= []).push(fn); }
  removeEventListener() {}
  _emit(type, event = {}) { for (const fn of this._l[type] || []) fn(event); }
  createDataChannel() { this._ch = new FakeChannel('host'); return this._ch; }
  async createOffer() { return { type: 'offer', sdp: 'fake-offer-' + pcs.indexOf(this) }; }
  async createAnswer() { return { type: 'answer', sdp: 'fake-answer-' + pcs.indexOf(this) }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) {
    this.remoteDescription = d;
    if (d.type === 'answer') {
      const guest = pcs.find((p) => p !== this && p.localDescription?.type === 'answer' && p.remoteDescription?.sdp === this.localDescription.sdp);
      if (guest && this._ch) {
        const gch = new FakeChannel('guest');
        gch._pair = this._ch; this._ch._pair = gch;
        guest._emit('datachannel', { channel: gch });
        this._ch.readyState = 'open'; gch.readyState = 'open';
        setTimeout(() => { this._ch._emit('open'); gch._emit('open'); }, 0);
      }
    }
  }
  close() { this._closed = true; }
}

function makeInstance(url) {
  const dom = new JSDOM(html, {
    url, runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(window) {
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      window.Element.prototype.scrollIntoView = () => {};
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
      Object.defineProperty(window, 'crypto', { value: webcrypto });
      window.RTCPeerConnection = FakePC;
    },
  });
  return dom.window;
}

const BASE_DOC = '# Shared doc\n\nHello from the baseline.\n';
const state = (w) => w.window.tsuzuriCollab.state;
const code = (w) => w.document.querySelector('#collab-code').textContent;
const src = (w) => w.document.querySelector('#source');

async function connectPair(passA, passB) {
  const before = pcs.length;
  const A = makeInstance('https://a.example/');
  const B = makeInstance('https://b.example/');
  await sleep(250);
  for (const [w, pass] of [[A, passA], [B, passB]]) {
    const s = src(w);
    s.value = BASE_DOC;
    s.dispatchEvent(new w.Event('input', { bubbles: true }));
    w.document.querySelector('#collab-passphrase').value = pass;
    w.document.querySelector('#collab-name').value = 'Peer';
  }
  A.document.querySelector('#collab-create').click();
  await sleep(300);
  B.document.querySelector('#collab-remote').value = A.document.querySelector('#collab-local').value;
  B.document.querySelector('#collab-accept').click();
  await sleep(600);
  A.document.querySelector('#collab-remote').value = B.document.querySelector('#collab-local').value;
  A.document.querySelector('#collab-apply').click();
  await sleep(600);
  const mine = pcs.slice(before);
  const hostChannel = mine.map((p) => p._ch).find(Boolean);
  return { A, B, hostChannel, guestChannel: hostChannel?._pair };
}

async function confirmBoth({ A, B }) {
  for (const w of [A, B]) {
    w.document.querySelector('#collab-confirm-check').click();
    w.document.querySelector('#collab-confirm').click();
  }
  await sleep(700);
}

function type(w, text) {
  src(w).value = text;
  src(w).dispatchEvent(new w.Event('input', { bubbles: true }));
}

// ---- Pair 1: correct passphrase ------------------------------------------
const pair1 = await connectPair('correct-horse-1', 'correct-horse-1');

test('key agreement: verification codes match, and sync is off before confirmation', async () => {
  assert.ok(code(pair1.A).length >= 10);
  assert.equal(code(pair1.A), code(pair1.B));
  type(pair1.A, BASE_DOC + 'SNEAKY\n');
  await sleep(400);
  assert.equal(src(pair1.B).value, BASE_DOC, 'edit before confirmation must not propagate');
  type(pair1.A, BASE_DOC);
  await confirmBoth(pair1);
  assert.ok(state(pair1.A).live && state(pair1.B).live);
});

test('operations round-trip A -> B and B -> A', async () => {
  type(pair1.A, BASE_DOC.replace('Hello', 'Hello edited by A'));
  await sleep(500);
  assert.ok(src(pair1.B).value.includes('Hello edited by A'));
  type(pair1.B, src(pair1.B).value + 'Line from B.\n');
  await sleep(500);
  assert.ok(src(pair1.A).value.includes('Line from B.'));
});

test('replayed and sequence-rolled-back messages are dropped', async () => {
  const beforeDoc = src(pair1.B).value;
  const hostMessages = sentLog.filter((m) => m.from === 'host');
  const latest = hostMessages.at(-1);
  const older = hostMessages.at(-3) ?? hostMessages[0];
  pair1.guestChannel._emit('message', { data: latest.data }); // exact replay
  await sleep(250);
  assert.equal(src(pair1.B).value, beforeDoc);
  pair1.guestChannel._emit('message', { data: older.data }); // older sequence number
  await sleep(250);
  assert.equal(src(pair1.B).value, beforeDoc);
});

test('tampered ciphertext is rejected by AES-GCM and changes nothing', async () => {
  const beforeDoc = src(pair1.A).value;
  const badBefore = state(pair1.A).badCount;
  const envelope = JSON.parse(sentLog.filter((m) => m.from === 'guest').at(-1).data);
  envelope.ct = (envelope.ct[0] === 'A' ? 'B' : 'A') + envelope.ct.slice(1);
  envelope.seq += 1000; // Fresh sequence number, so only the AEAD check can catch this.
  pair1.hostChannel._emit('message', { data: JSON.stringify(envelope) });
  await sleep(300);
  assert.equal(src(pair1.A).value, beforeDoc);
  assert.equal(state(pair1.A).badCount, badBefore + 1);
});

test('schema validation rejects out-of-range and oversized operations', async () => {
  const beforeDoc = src(pair1.B).value;
  const badBefore = state(pair1.B).badCount;
  const hook = pair1.B.window.tsuzuriCollab.receiveDecryptedForTest;
  await hook({ type: 'op', base: 'x', start: -1, end: 0, text: 'nope' });
  await hook({ type: 'op', base: 'x', start: 0, end: 1, text: 'x'.repeat(200_001) });
  assert.equal(src(pair1.B).value, beforeDoc);
  assert.equal(state(pair1.B).badCount, badBefore + 2);
  assert.ok(state(pair1.B).connected, 'two bad messages must not yet drop the session');
});

test('base-hash mismatch enters the conflict state instead of merging, snapshot resolves it', async () => {
  const hook = pair1.B.window.tsuzuriCollab.receiveDecryptedForTest;
  await hook({ type: 'op', base: '0'.repeat(64), start: 0, end: 0, text: 'foreign\n' });
  assert.ok(state(pair1.B).conflict);
  assert.ok(!src(pair1.B).value.includes('foreign'));
  pair1.B.document.querySelector('#collab-send-mine').click();
  await sleep(600);
  assert.equal(state(pair1.B).conflict, false);
  assert.equal(src(pair1.A).value, src(pair1.B).value);
});

test('disconnect wipes the session and later peer edits do not arrive', async () => {
  pair1.A.window.tsuzuriCollab.disconnect();
  await sleep(300);
  assert.equal(state(pair1.A).connected, false);
  const aDoc = src(pair1.A).value;
  type(pair1.B, BASE_DOC + 'after disconnect\n');
  await sleep(400);
  assert.equal(src(pair1.A).value, aDoc);
});

// ---- Diagnostics: candidate classification, verdict mapping, redaction ----
// The loopback/ICE stages themselves are browser-only and are NOT faked
// here; what is tested is the pure logic the status screen is built on:
// candidate summarising, the symptom -> verdict mapping (three levels,
// plain-language main text included), and report redaction.
const diagWin = makeInstance('https://diag.example/');
await sleep(250);
const diag = diagWin.window.tsuzuriCollab.diagnostics;
assert.ok(diag, 'diagnostics hook is exposed');

const CAND = {
  hostUdp: 'candidate:842163049 1 udp 1677729535 192.168.1.5 53142 typ host generation 0',
  mdns: 'candidate:2999745851 1 udp 1677729535 9f3e2a1b-1111-4222-8333-444455556666.local 53143 typ host generation 0',
  srflx: 'candidate:842163050 1 udp 1677729535 203.0.113.9 40000 typ srflx raddr 192.168.1.5 rport 53142',
  tcpHost: 'candidate:842163051 1 tcp 1518280447 10.0.0.2 9 typ host tcptype active',
};
const envOk = {
  browser: 'Edge', windows: true, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/120.0',
  protocol: 'file:', secureContext: true, rtc: true, crypto: true, dataChannel: true,
};
const iceOk = diag.summarizeCandidates([CAND.hostUdp, CAND.tcpHost], 'complete');

test('diagnostics: candidate summary counts types, transports and mDNS masking', () => {
  const s = diag.summarizeCandidates([CAND.hostUdp, CAND.mdns, CAND.srflx, CAND.tcpHost], 'complete');
  assert.deepEqual(
    { total: s.total, host: s.byType.host, srflx: s.byType.srflx, relay: s.byType.relay, udp: s.byTransport.udp, tcp: s.byTransport.tcp, mdns: s.mdns, completed: s.completed },
    { total: 4, host: 3, srflx: 1, relay: 0, udp: 3, tcp: 1, mdns: 1, completed: true });
  assert.equal(diag.interpretIce(s), 'ok');
  assert.equal(diag.interpretIce(diag.summarizeCandidates([CAND.mdns], 'complete')), 'mdns-normal',
    'mDNS-only host candidates are the normal Windows Chrome/Edge case');
});

test('diagnostics: verdict mapping — no candidates and missing APIs are hard failures', () => {
  const empty = diag.summarizeCandidates([], 'timeout');
  assert.equal(diag.interpretIce(empty), 'no-candidates');
  const v1 = diag.computeVerdict({ env: envOk, ice: empty, loopback: { status: 'ok' } });
  assert.equal(v1.level, 'ng');
  assert.equal(v1.title.ja, 'この環境では共同編集は使えません');
  assert.ok(v1.main.ja.includes('間違えたわけではありません'), 'main text must not blame the user');
  const v2 = diag.computeVerdict({ env: { ...envOk, rtc: false }, ice: null, loopback: null });
  assert.equal(v2.level, 'ng');
  assert.equal(v2.code, 'unsupported');
});

test('diagnostics: verdict mapping — public-only and no-UDP point at the Edge policy, loopback timeout fails', () => {
  const pub = diag.computeVerdict({ env: envOk, ice: diag.summarizeCandidates([CAND.srflx], 'complete'), loopback: { status: 'ok' } });
  assert.equal(pub.level, 'ng');
  assert.equal(pub.code, 'public-only');
  const allDetails = pub.details.map((g) => g.ja + g.en).join('\n');
  assert.ok(allDetails.includes('WebRtcLocalhostIpHandling'));
  assert.ok(allDetails.includes('WebRtcLocalIpsAllowedUrls'), 'file: origin guidance is included');
  assert.ok(allDetails.includes('edge://webrtc-internals'));
  const noUdp = diag.computeVerdict({ env: envOk, ice: diag.summarizeCandidates([CAND.tcpHost], 'complete'), loopback: { status: 'ok' } });
  assert.equal(noUdp.level, 'ng');
  assert.equal(noUdp.code, 'no-udp');
  const lb = diag.computeVerdict({ env: envOk, ice: iceOk, loopback: { status: 'timeout' } });
  assert.equal(lb.level, 'ng');
  assert.equal(lb.code, 'loopback-fail');
});

test('diagnostics: verdict mapping — all OK passes with the peer-side caveat, unknowns stay partial', () => {
  const ok = diag.computeVerdict({ env: envOk, ice: iceOk, loopback: { status: 'ok' } });
  assert.equal(ok.level, 'ok');
  assert.ok(ok.main.ja.includes('相手側'), 'passing verdict must carry the other-side caveat');
  const partial = diag.computeVerdict({ env: envOk, ice: null, loopback: { status: 'unknown' } });
  assert.equal(partial.level, 'partial');
  assert.equal(partial.title.ja, '一部確認できませんでした');
});

test('diagnostics: report and admin request never contain raw addresses', () => {
  const ok = diag.computeVerdict({ env: envOk, ice: iceOk, loopback: { status: 'ok' } });
  const report = diag.buildReport({
    at: '2026-01-01T00:00:00.000Z', env: envOk,
    ice: diag.summarizeCandidates([CAND.hostUdp, CAND.mdns], 'complete'), iceMs: 12,
    loopback: { status: 'ok', ms: 3 }, verdict: ok,
    notes: 'peer at 192.168.1.5 named abc123.local refused',
  });
  assert.ok(!report.includes('192.168.1.5'), 'no raw IPv4 in the report');
  assert.ok(!report.includes('203.0.113.9'), 'no srflx address in the report');
  assert.ok(!report.includes('abc123.local'), 'no .local hostname in the report');
  assert.ok(report.includes('mDNS-masked 1'));
  const admin = diag.generateAdminRequest({ ice: diag.summarizeCandidates([], 'timeout'), loopback: { status: 'fail' }, verdict: { code: 'no-candidates' } });
  assert.ok(admin.includes('WebRtcLocalhostIpHandling'));
  assert.ok(admin.includes('WebRtcUdpPortRange'));
  assert.ok(admin.includes('50000'));
  assert.ok(!/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(admin), 'admin request carries no IP addresses');
});

// ---- Pair 2: wrong passphrase ---------------------------------------------
const pair2 = await connectPair('correct-horse-1', 'WRONG-horse-999');

test('wrong passphrase: codes differ, decryption fails, and no text leaks', async () => {
  assert.notEqual(code(pair2.A), code(pair2.B));
  await confirmBoth(pair2);
  assert.equal(state(pair2.B).live, false);
  assert.equal(src(pair2.B).value, BASE_DOC);
  assert.ok(state(pair2.B).badCount >= 1, 'decryption failures are counted');
});
