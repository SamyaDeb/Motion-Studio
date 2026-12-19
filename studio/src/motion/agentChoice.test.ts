import { describe, expect, it } from 'vitest';
import type { AgentBridgeStatus } from '../../../shared/agent-runs';
import { agentProblem, chosenAgent } from './agentRuns';

const status = (claude: AgentBridgeStatus['problem'] | undefined): AgentBridgeStatus => ({
  enabled: true, problem: null, version: '1', models: [], memoryAvailable: false, websiteCapture: false,
  agents: { codex: { problem: null, version: '1', models: [] }, ...(claude !== undefined && { claude: { problem: claude, version: '2', models: [] } }) },
} as unknown as AgentBridgeStatus);

describe('The agent choice', () => {
  it('treats an agent that reports no problem as ready', () => {
    expect(agentProblem(status(null), 'claude')).toBeNull();
    expect(agentProblem(status(null), 'codex')).toBeNull();
  });
  it('passes on the problem an agent reports, and calls an unlisted agent unavailable', () => {
    expect(agentProblem(status('SIGN_IN_REQUIRED'), 'claude')).toBe('SIGN_IN_REQUIRED');
    expect(agentProblem(status(undefined), 'claude')).toBe('UNAVAILABLE');
    expect(agentProblem(null, 'claude')).toBeNull();
  });
  it('keeps the picked agent, or else starts with the first ready one', () => {
    expect(chosenAgent(status(null), 'claude')).toBe('claude');
    expect(chosenAgent(status(null), null)).toBe('codex');
    expect(chosenAgent(null, null)).toBe('codex');
  });
});
