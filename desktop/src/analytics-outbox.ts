import { createHash, randomUUID } from 'node:crypto';
import { readTelemetryStateFile, writeTelemetryStateFile, removeTelemetryStateFile } from './telemetry-state-file.ts';
import path from 'node:path';
import { desktopAnalyticsEvents, type DesktopAnalyticsEvent } from '../../tracking/desktop-events.ts';
import { deviceContext, validPending, type Fields, type PendingEvent } from '../../tracking/core.ts';
import type { HostReleaseChannel } from '../../shared/desktop-contract.ts';

type ScopedEvent = { scope: string; packet: PendingEvent; deferred: boolean };
type Session = { scope: string; version: string; channel: HostReleaseChannel; rendererCrashRecorded?: boolean };
const scopeFor = (origin: string) => createHash('sha256').update(origin).digest('hex');
const validScope = (scope: unknown): scope is string => typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope);

/** A bounded, origin-scoped native outbox. No network path exists in the main process. */
export class DesktopAnalyticsOutbox {
  private file: string;
  private items: ScopedEvent[] = [];
  private session: Session | undefined;

  private readonly options: {
    dataDir: string;
    version: string;
    channel: HostReleaseChannel;
    isEnabled: () => boolean;
  };

  constructor(options: DesktopAnalyticsOutbox['options']) {
    this.options = options;
    this.file = path.join(options.dataDir, 'telemetry', 'analytics-outbox.json');
    if (options.isEnabled()) {
      try {
        const state = JSON.parse(readTelemetryStateFile(this.file));
        if (Array.isArray(state.items)) {
          for (const item of state.items.slice(-64)) {
            if (!item || !validScope(item.scope) || !item.packet) continue;
            // Deferred crashes are observations reported on the next launch, including
            // after an absence longer than the browser event freshness window.
            const packet = item.deferred === true && item.packet.event === 'desktop_crash_event'
              ? { ...item.packet, occurred_at: new Date().toISOString() } : item.packet;
            if (packet.entrypoint === 'studio' && validPending(desktopAnalyticsEvents, packet)) {
              this.items.push({ scope: item.scope, packet, deferred: false });
            }
          }
        }
        const previous = state.session as Session | undefined;
        if (previous && validScope(previous.scope) && previous.rendererCrashRecorded !== true) {
          this.enqueue(previous.scope, 'desktop_crash_event', {
            shell_version: previous.version, release_channel: previous.channel, crash_kind: 'unclean_exit',
          }, false);
        }
      } catch {
        // Missing/corrupt/unreadable analytics state cannot prevent startup.
      }
    }
    this.persist();
  }

  private persist(): void {
    try {
      if (!this.options.isEnabled()) {
        removeTelemetryStateFile(this.file);
        return;
      }
      writeTelemetryStateFile(this.file, { items: this.items, session: this.session });
    } catch {
      // Telemetry must never interrupt the desktop workflow.
    }
  }

  begin(origin: string): void {
    if (!this.options.isEnabled()) return;
    const scope = scopeFor(origin);
    if (this.session?.scope === scope) return;
    this.session = { scope, version: this.options.version, channel: this.options.channel };
    this.persist();
  }

  end(): void {
    this.session = undefined;
    this.persist();
  }

  clear(): void {
    this.items = [];
    this.end();
  }

  private enqueue(scope: string, event: DesktopAnalyticsEvent, properties: Fields, deferred: boolean): void {
    const packet: PendingEvent = {
      event, properties, event_id: randomUUID(), occurred_at: new Date().toISOString(),
      entrypoint: 'studio', ...deviceContext(),
    };
    if (!validPending(desktopAnalyticsEvents, packet)) return;
    // Renderer crash already represents this session's abnormal end. Non-fatal
    // child/exception observations must not conceal a later unclean termination.
    if (event === 'desktop_crash_event' && properties.crash_kind === 'renderer_gone' && this.session?.scope === scope) {
      this.session.rendererCrashRecorded = true;
    }
    this.items = [...this.items, { scope, packet, deferred }].slice(-64);
    this.persist();
  }

  record(origin: string, event: DesktopAnalyticsEvent, properties: Fields): void {
    if (!this.options.isEnabled()) return;
    const scope = scopeFor(origin);
    const crash = event === 'desktop_crash_event';
    const duration = properties.duration_ms;
    const normalized = { ...properties };
    if (typeof duration === 'number' && Number.isFinite(duration)) {
      normalized.duration_ms = Math.min(86_400_000, Math.max(0, Math.round(duration)));
    }
    this.enqueue(scope, event, {
      ...normalized, shell_version: this.options.version, release_channel: this.options.channel,
    }, crash);
  }

  pending(origin: string): PendingEvent[] {
    if (!this.options.isEnabled()) return [];
    const scope = scopeFor(origin);
    return this.items.filter(item => !item.deferred && item.scope === scope &&
      validPending(desktopAnalyticsEvents, item.packet)).slice(0, 16).map(item => item.packet);
  }

  acknowledge(origin: string, ids: string[]): void {
    if (!this.options.isEnabled()) return;
    const scope = scopeFor(origin);
    const set = new Set(ids);
    this.items = this.items.filter(item => item.deferred || item.scope !== scope || !set.has(item.packet.event_id));
    this.persist();
  }
}
