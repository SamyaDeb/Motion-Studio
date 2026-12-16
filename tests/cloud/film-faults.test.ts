import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FONT_ALIASES } from '@hyperframes/core/fonts/embed';
import { emptyBrief, ENGINE_FONTS } from '../../shared/creative-brief.ts';
import { addedFaults, filmFaults, missingFonts } from '../../src/services/agent-runs/projects.ts';
import { reviewRequest, runInstructions } from '../../src/services/agent-runs/prompt.ts';
import { buildBlankProjectFiles, isBlankFilm } from '../../src/services/workspace-service.ts';
import { InMemoryVirtualProject } from '../../src/studio/virtual-project-store.ts';

const project = (files: Record<string, string>) => new InMemoryVirtualProject({ projectId: 'p', projectName: 'p', revision: 'r',
  files: Object.keys(files).map(path => ({ path, sha256: path, sizeBytes: 1, mimeType: 'text/plain', blobScope: 'catalog' as const, isText: /\.(?:html|css|js)$/.test(path), updatedAt: new Date() })),
  textContents: new Map(Object.entries(files)) });
const film = ({ css = '', script = '' } = {}) => `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script><style>${css}</style></head><body><div id="root" data-composition-id="main" data-start="0" data-duration="5" data-width="1920" data-height="1080"><h1 id="title" class="clip" data-start="0" data-duration="5" data-track-index="0">x</h1></div><script>window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.to("#title", { x: 100, duration: 5 }, 0);${script} window.__timelines["main"] = tl;</script></body></html>`;

describe('Film faults', () => {
  it('counts every use, so a second fault of the same kind in one file is new', async () => {
    const faults = (script: string) => filmFaults(project({ 'index.html': film({ script }) }));
    const one = await faults('Math.random();');
    const two = await faults('Math.random();Math.random();');
    const other = await faults('Date.now();');
    assert.deepEqual(one, ['non_deterministic_code index.html Math.random()']);
    assert.equal(two.length, 2);
    assert.deepEqual(addedFaults(one, one), []);
    assert.deepEqual(addedFaults(two, one), one, 'one more use');
    assert.deepEqual(addedFaults(one, two), [], 'one less use');
    assert.deepEqual(addedFaults(other, one), other, 'a different call in place of the old one');
  });

  it('lists fonts that neither the project nor the engine has', () => {
    const face = (src: string) => `@font-face{font-family:"House Sans";src:${src}}h1{font-family:"House Sans",Inter,sans-serif}`;
    const fonts = (css: string, files: Record<string, string> = {}) => missingFonts(project({ 'index.html': film({ css }), ...files }));
    // What film 1 of M5 did: the checker accepts it, and the text needs an installed font.
    assert.deepEqual(fonts(face('local("Inter")')), ['House Sans']);
    assert.deepEqual(fonts(face('url("fonts/house.woff2")')), ['House Sans'], 'the file is not there');
    assert.deepEqual(fonts(face('url("fonts/house.woff2")'), { 'fonts/house.woff2': '' }), []);
    assert.deepEqual(fonts(face('url(data:font/woff2;base64,AA==)')), []);
    assert.deepEqual(fonts('h1{font-family:"Futura PT",Inter}p{font-family:Inter}'), ['Futura PT']);
    assert.deepEqual(fonts(':root{--f:"Futura PT"}h1{font-family:var(--f)}'), ['Futura PT']);
    assert.deepEqual(fonts(`h1{font-family:sans-serif}p{font-family:inherit}${ENGINE_FONTS.map((name, at) => `.f${at}{font-family:"${name}"}`).join('')}`), []);
    assert.deepEqual(fonts('', { 'scenes/a.html': film({ css: '@font-face{font-family:A;src:url(../fonts/a.woff2)}h1{font-family:A}' }), 'fonts/a.woff2': '' }), [], 'relative to the scene');
  });

  it('names exactly the fonts the engine carries', () => {
    const carried = new Set(Object.values(FONT_ALIASES).map(String));
    assert.deepEqual(ENGINE_FONTS.map(name => name.toLowerCase().replaceAll(' ', '-')).sort(), [...carried].sort());
  });

  it('tells a run which fonts it may use and asks the check to look for empty shapes and text outside its shape', () => {
    for (const text of [runInstructions('p', emptyBrief('x')), runInstructions('p', null, true)]) {
      assert.match(text, /name one the engine has in font-family.*Inter, Montserrat/);
      assert.match(text, /Never use src: local/);
    }
    const [plain] = reviewRequest([]);
    const [font] = reviewRequest([], true);
    assert.ok(plain.type === 'text' && font.type === 'text');
    assert.match(plain.text, /an empty shape or placeholder left behind/);
    assert.match(plain.text, /text that reaches outside the circle, card, button or other shape/);
    assert.doesNotMatch(plain.text, /Measured: the film asks for a font/);
    assert.match(font.text, /Measured: the film asks for a font/);
  });

  it('recognises the empty film of a new project under any name', () => {
    for (const title of ['Film', 'A & B <i>"x"</i>', '$1 off', '']) {
      const html = String(buildBlankProjectFiles(title)[0].content);
      assert.equal(isBlankFilm(html), true, title);
      assert.equal(isBlankFilm(html.replace(/(<h1[^>]*>)[^<]*/, '$1Mine')), false, title);
    }
    assert.equal(isBlankFilm(film()), false);
  });
});
