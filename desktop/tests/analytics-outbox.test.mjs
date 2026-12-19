import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DesktopAnalyticsOutbox } from '../src/analytics-outbox.ts';
import { DesktopTelemetryCollector } from '../src/telemetry.ts';

const origin = 'https://studio.example.test';
const other = 'https://other.example.test';
const event = { outcome: 'ok', duration_ms: 42 };
const version = '0.2.2-test.17';

test('native lifecycle outbox scopes events to the originating Studio and replays crashes only on the next launch', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'desktop-analytics-'));
  const options = { dataDir, version, channel: 'test', isEnabled: () => true };
  try {
    const first = new DesktopAnalyticsOutbox(options);
    first.begin(origin);
    first.record(origin, 'desktop_launch_result', event);
    first.record(origin, 'desktop_auth_handoff_result', { outcome: 'authenticated', duration_ms: 500 });
    first.record(origin, 'desktop_crash_event', { crash_kind: 'renderer_gone' });
    first.record(origin, 'desktop_launch_result', { ...event, private_path: '/secret' });
    assert.deepEqual(first.pending(other), []);
    const pending = first.pending(origin);
    assert.deepEqual(pending.map(packet => packet.event), ['desktop_launch_result', 'desktop_auth_handoff_result']);
    first.acknowledge(other, [pending[0].event_id]);
    assert.deepEqual(first.pending(origin), pending);
    first.acknowledge(origin, [pending[0].event_id]);
    const next = new DesktopAnalyticsOutbox(options);
    assert.deepEqual(next.pending(origin).map(packet => packet.event), ['desktop_auth_handoff_result', 'desktop_crash_event']);
    assert.equal(next.pending(origin)[0].event_id, pending[1].event_id);
    assert.equal(next.pending(origin)[1].properties.crash_kind, 'renderer_gone');
    next.acknowledge(origin, next.pending(origin).map(packet => packet.event_id));
    next.begin(origin);
    next.end();
    assert.deepEqual(new DesktopAnalyticsOutbox(options).pending(origin), []);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('unclean exits are recovered once and environment/user opt-out erases pending analytics', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'desktop-analytics-'));
  const options = { dataDir, version, channel: 'test', isEnabled: () => enabled };
  let enabled = true;
  try {
    const first = new DesktopAnalyticsOutbox(options);
    first.begin(origin);
    const next = new DesktopAnalyticsOutbox(options);
    assert.equal(next.pending(origin)[0].properties.crash_kind, 'unclean_exit');
    assert.equal(next.pending(origin).length, 1);
    enabled = false;
    next.clear();
    next.record(origin, 'desktop_launch_result', event);
    assert.deepEqual(next.pending(origin), []);
    enabled = true;
    assert.deepEqual(new DesktopAnalyticsOutbox(options).pending(origin), []);
    const dnt = new DesktopTelemetryCollector({
      dataDir, channel: 'test', platform: 'darwin', arch: 'arm64', shellVersion: version,
      env: { DO_NOT_TRACK: '1' },
    });
    assert.equal(dnt.setEnabled(true).enabled, false);
    assert.equal(dnt.getSummary().locked, true);
    const disabled = new DesktopAnalyticsOutbox({ ...options, isEnabled: () => dnt.isEnabled() });
    disabled.record(origin, 'desktop_launch_result', event);
    assert.deepEqual(disabled.pending(origin), []);
    assert.equal(existsSync(path.join(dataDir, 'telemetry', 'analytics-outbox.json')), false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('caps native duration and outbox size; expires ordinary packets while replaying deferred crash UUIDs', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'desktop-analytics-'));
  const options = { dataDir, version, channel: 'test', isEnabled: () => true };
  try {
    const outbox = new DesktopAnalyticsOutbox(options);
    for (let i = 0; i < 70; i++) outbox.record(origin, 'desktop_launch_result', { ...event, duration_ms: -1 });
    outbox.record(origin, 'desktop_auth_handoff_result', { outcome: 'authenticated', duration_ms: 90_000_000 });
    outbox.record(origin, 'desktop_crash_event', { crash_kind: 'child_process_gone' });
    const file = path.join(dataDir, 'telemetry', 'analytics-outbox.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(state.items.length, 64);
    assert.equal(outbox.pending(origin).length, 16);
    assert.equal(state.items[0].packet.properties.duration_ms, 0);
    assert.equal(state.items.at(-2).packet.properties.duration_ms, 86_400_000);
    const crashId = state.items.at(-1).packet.event_id;
    for (const item of state.items) item.packet.occurred_at = new Date(Date.now() - 2 * 86_400_000).toISOString();
    writeFileSync(file, JSON.stringify(state));
    const next = new DesktopAnalyticsOutbox(options);
    assert.deepEqual(next.pending(origin).map(item => item.event_id), [crashId]);
    assert.equal(next.pending(origin)[0].event, 'desktop_crash_event');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('corrupt native state recovers without following symlinks', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'desktop-analytics-'));
  const options = { dataDir, version, channel: 'test', isEnabled: () => true };
  try {
    const dir = path.join(dataDir, 'telemetry');
    const file = path.join(dir, 'analytics-outbox.json');
    mkdirSync(dir);
    writeFileSync(file, '{invalid');
    assert.deepEqual(new DesktopAnalyticsOutbox(options).pending(origin), []);
    if (process.platform !== 'win32') {
      rmSync(file);
      const victim = path.join(dataDir, 'fixture');
      writeFileSync(victim, 'untouched');
      symlinkSync(victim, file);
      const outbox = new DesktopAnalyticsOutbox(options);
      outbox.record(origin, 'desktop_launch_result', event);
      assert.equal(readFileSync(victim, 'utf8'), 'untouched');
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('non-fatal child and exception observations do not hide a later unclean session exit', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'desktop-analytics-'));
  const options = { dataDir, version, channel: 'test', isEnabled: () => true };
  try {
    const first = new DesktopAnalyticsOutbox(options);
    first.begin(origin);
    first.record(origin, 'desktop_crash_event', { crash_kind: 'child_process_gone' });
    first.record(origin, 'desktop_crash_event', { crash_kind: 'uncaught_exception' });
    assert.deepEqual(first.pending(origin), []);
    const next = new DesktopAnalyticsOutbox(options);
    assert.deepEqual(next.pending(origin).map(packet => packet.properties.crash_kind),
      ['child_process_gone', 'uncaught_exception', 'unclean_exit']);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
