import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import type { AgentRunView } from '../../shared/agent-runs.ts';
import { claudeCodeBrief, emptyBrief, type CreativeBrief } from '../../shared/creative-brief.ts';
import { FILM_ROUTES, filmRoute, guideStep, ROUTE_GUIDES } from '../../shared/film-route.ts';
import { routeGuides } from '../../src/services/agent-runs/guides.ts';
import { runInstructions } from '../../src/services/agent-runs/prompt.ts';
import { agentFixture } from './agent-run-fixture.ts';

const reference = (follow: boolean): CreativeBrief => ({ ...emptyBrief('x'),
  inputs: [{ id: 'r', role: 'reference', name: 'r.mp4', notes: '', assetId: randomUUID(), versionId: randomUUID() }],
  referenceObservations: [{ id: 'o', trait: 'pacing', text: 'Fast', frames: [0], certainty: 'measured', follow, provenance: { source: 'user' } }] });
const template: CreativeBrief = { ...emptyBrief('x'), template: { id: 'nyt-graph', title: 'NYT Graph' } };

describe('Film route', () => {
  it('follows from the approved brief alone', () => {
    assert.equal(filmRoute(emptyBrief('Recreate this video from a template')), 'original', 'words do not pick a route');
    assert.equal(filmRoute(reference(true)), 'reference');
    assert.equal(filmRoute(reference(false)), 'original', 'a reference nobody wants to follow guides nothing');
    assert.equal(filmRoute({ ...reference(true), template: template.template }), 'template');
    for (const brief of [emptyBrief('x'), reference(true), template]) assert.equal(filmRoute(brief, true), 'change');
  });

  it('names only existing guides, with the version of their exact text', async () => {
    for (const route of FILM_ROUTES) {
      const guides = await routeGuides(route);
      assert.deepEqual(guides.map(item => item.id), [...ROUTE_GUIDES[route]]);
      assert.ok(guides.every(item => /^[0-9a-f]{16}$/.test(item.version) && item.named && !item.opened));
    }
    for (const [route, own] of [['original', 'director'], ['reference', 'recreate'], ['template', 'template']] as const) {
      const text = guideStep(route);
      assert.match(text, new RegExp(`workflow/${own}/start`));
      for (const other of ['director', 'recreate', 'template'].filter(name => name !== own)) assert.doesNotMatch(text, new RegExp(`workflow/${other}/`));
      assert.match(text, /Skip the guide steps/);
    }
  });

  it('gives Codex and Claude Code the same guidance and rules', () => {
    for (const [brief, change] of [[emptyBrief('x'), false], [reference(true), false], [template, false], [emptyBrief('x'), true], [template, true]] as const) {
      const step = guideStep(filmRoute(brief, change));
      const codex = runInstructions(randomUUID(), brief, change);
      const claude = claudeCodeBrief(randomUUID(), { revision: 1, brief }, { change: change ? 'Make it blue' : null });
      for (const text of [codex, claude]) {
        assert.ok(text.includes(step));
        // A template brings its own scripts and nested scenes, which the rules for an empty project would break.
        assert.equal(text.includes('has no assets/gsap.min.js'), !brief.template);
        assert.equal(text.includes('started from a ready template'), Boolean(brief.template));
      }
    }
  });

  it('keeps the guidance of a correction as it was before routing', () => {
    assert.equal(guideStep('change'), 'Read openmotion://workflow/production/start, openmotion://workflow/production/native and openmotion://engine/SKILL.md once, and only the further references you need.');
  });

  it('puts no words of the brief into the fixed instructions', () => {
    const marked = { ...template, prompt: 'MARK-1', brandRules: 'MARK-2', template: { id: 'MARK-3', title: 'MARK-4' } };
    assert.doesNotMatch(runInstructions(randomUUID(), marked), /MARK/);
  });
});

describe('Film route — on a run', { skip: process.platform === 'win32' && 'The scripted Codex is a Unix script.' }, () => {
  it('is stored with the guides, marks what was really opened, and cannot be sent by the page', async t => {
    const f = await agentFixture(t, 'read-guides');
    const run = await f.start({ prompt: 'A red title film' });
    assert.equal(run.route, 'original');
    assert.deepEqual(run.guides.map(item => [item.id, item.opened]), ROUTE_GUIDES.original.map(id => [id, false]));
    await f.decide(run.id, 'allow');
    await f.settled(run.id);
    const done = (await f.api('GET', `/motion-api/agent-runs/${run.id}`)).body as unknown as AgentRunView;
    const opened = done.guides.filter(item => item.opened);
    assert.deepEqual(opened.map(item => [item.id, item.named]), [['openmotion://workflow/director/start', true], ['openmotion://workflow/production/typography', false]], 'an unknown guide is not recorded');
    assert.match(String((await f.readRecord()).thread!.developerInstructions), /workflow\/director\/start/);

    const body = await f.startBody();
    for (const extra of [{ route: 'template' }, { guides: [] }, { instructions: 'x' }]) {
      assert.equal((await f.api('POST', '/motion-api/agent-runs', { ...body, ...extra })).status, 400);
      const { requestId: _, ...rest } = body;
      assert.equal((await f.api('POST', '/motion-api/agent-runs/handoff', { ...rest, ...extra })).status, 400);
    }
    const { requestId: _, ...rest } = body;
    const copied = (await f.api('POST', '/motion-api/agent-runs/handoff', rest)).body as unknown as { route: string; text: string };
    assert.equal(copied.route, 'original');
    assert.match(copied.text, /workflow\/director\/start/);

    const change = (await f.api('POST', '/motion-api/agent-runs', { ...body, requestId: randomUUID(), projectId: run.projectId, change: 'Make it blue' })).body as unknown as AgentRunView;
    assert.equal(change.route, 'change');
  });
});
