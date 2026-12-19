import assert from 'node:assert/strict';
import { it } from 'node:test';
import { programUserAgent } from '../../shared/program-user-agent.ts';

it('declares the calling program family and major.minor while preserving its old software marker', () => {
  for (const kind of ['MCP', 'CLI', 'Skill'] as const) {
    assert.equal(programUserAgent(kind, '12.3.4-beta.1', 'host/5.6'), `OpenDesign-${kind}/12.3 host/5.6`);
  }
  assert.throws(() => programUserAgent('CLI', 'unknown'));
});
