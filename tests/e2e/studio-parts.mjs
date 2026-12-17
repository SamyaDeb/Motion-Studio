import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { makeFilm } from './scripted-film.mjs';
import { connectAgent, Page, repo, sleep } from './studio-driver.mjs';

const exec = promisify(execFile);
const SITE = process.env.MOTION_E2E_SITE || 'https://example.com';
/** Big Buck Bunny by the Blender Foundation, CC BY 3.0: a page with a video of more than ten minutes. */
const VIDEO_PAGE = process.env.MOTION_E2E_VIDEO_PAGE || 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
/** A short public-domain (CC0) clip. */
const VIDEO_LINK = process.env.MOTION_E2E_VIDEO || 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
const CREATE = '.om-agent-create', PANEL = '.om-agent-panel';

const open = (context, route, options) => Page.open(context.browser, context.studio, route, { out: context.out, problems: context.problems, ...options });

async function media(context) {
  if (context.shared.media) return context.shared.media;
  const folder = path.join(context.out, 'media'), file = name => path.join(folder, name);
  await mkdir(folder, { recursive: true });
  await writeFile(file('harbor-logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><circle cx="100" cy="100" r="96" fill="#fca311"/><path d="M40 120q30-40 60 0t60 0" fill="none" stroke="#14213d" stroke-width="16"/></svg>');
  await copyFile(path.join(repo, 'tests/fixtures/fonts/orbitron.ttf'), file('orbitron.ttf'));
  await writeFile(file('broken.png'), 'This is not a picture.');
  const ffmpeg = context.shared.ffmpeg;
  await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=0x1d3557:s=640x360:d=1.5:r=25', '-f', 'lavfi', '-i', 'color=c=0xe63946:s=640x360:d=1.5:r=25', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=2:r=25', '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0', '-pix_fmt', 'yuv420p', file('reference.mp4')]);
  await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-ar', '48000', file('music.wav')]);
  return context.shared.media = file;
}
const ready = async (page, name, ms = 90_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
    const row = await page.page.evaluate(name => [...document.querySelectorAll('.om-brief-row')].find(item => item.innerText.includes(name))?.innerText.replace(/\s+/g, ' '), name);
    if (row && !/Reading|Looking|Uploading|Getting|Not checked/.test(row)) return row;
  }
  throw new Error(`${name} was never ready`);
};
/** Presses the button that starts a run, allows the saves and waits for the end. Returns the run as the server has it. */
async function run(page, label, { within = CREATE, allow = 'Allow once', asked } = {}) {
  const answer = page.page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/motion-api/agent-runs'), { timeout: 30_000 });
  await page.press(label, { within });
  const response = await answer, started = await response.json();
  if (!response.ok()) throw new Error(JSON.stringify(started));
  await page.until('Allow Codex to save', { within, ms: 60_000 });
  await asked?.(started);
  await page.press(allow, { within });
  return finish(page, started.id, { within });
}
async function finish(page, id, { within = CREATE, ms = 180_000 } = {}) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const now = await page.studio.api('GET', `/motion-api/agent-runs/${id}`);
    if (now.state === 'awaiting_approval' && await page.has('Allow once', { within })) await page.press('Allow once', { within });
    if (['succeeded', 'failed', 'cancelled', 'interrupted', 'unsaved'].includes(now.state)) { await sleep(600); return now; }
  }
  throw new Error('the run did not end');
}
const describe = async (page, text) => { await page.type('Describe your film', text, { within: CREATE }); };
const review = async page => { await page.press('Review', { within: CREATE }); await page.until('Check your request', { within: CREATE }); };
/** A new, empty request, whatever the page showed before. */
const fresh = async page => {
  for (const label of ['Make another film', 'Back to your request', 'Start over', 'Move to trash']) if (await page.has(label, { within: CREATE })) await page.press(label, { within: CREATE });
  await page.find('Describe your film', { within: CREATE });
};
const another = async page => { await page.press('Make another film', { within: CREATE }); await page.until('Codex is ready', { within: CREATE }); };

/** The film of the first part, also when only some parts are run again. */
const firstFilm = async ({ studio, shared }) => shared.first ??= (await studio.api('GET', '/motion-api/projects')).projects.find(project => project.title.includes('Harbor Coffee'))?.id;
const strip = html => html.replace(/ data-hf-id="[^"]*"/g, '').replace(/\s+/g, ' ');
/** Puts the playhead at a time by pressing the ruler. */
async function seek(page, seconds) {
  const at = await page.page.evaluate(time => {
    const label = text => [...document.querySelectorAll('*')].filter(item => !item.children.length && item.textContent.trim() === text).at(-1)?.getBoundingClientRect();
    const one = label('00:01'), two = label('00:02');
    return { x: one.left + (two.left - one.left) * (time - 1) - 2, y: one.top + one.height / 2 };
  }, seconds);
  await page.page.mouse.click(at.x, at.y);
  await sleep(700);
}
async function selectTitle(page) {
  await page.find('Layers', { ms: 40_000 });
  await sleep(2500);
  await seek(page, 1.5);
  await page.press('Title, 0.0 to ', { partial: true });
  await sleep(900);
}
/** Presses Export in the open dialog, waits for this render, not an earlier one, and downloads it. */
async function exportFilm(page, folder, meanwhile) {
  const dialog = '[role=dialog]', before = await readdir(folder);
  const downloads = () => page.page.$$eval(`${dialog} button, ${dialog} a`, all => all.filter(item => /Download/.test(item.getAttribute('aria-label') ?? item.textContent)).length);
  await sleep(1200);
  const had = await downloads();
  await page.press('Export', { within: dialog, last: true });
  await meanwhile?.();
  let pressed = false;
  for (const end = Date.now() + 240_000; Date.now() < end; await sleep(700)) {
    const now = (await readdir(folder)).filter(name => !before.includes(name) && name.endsWith('.mp4'));
    if (now.length) { await sleep(500); return path.join(folder, now[0]); }
    if (!pressed && await downloads() > had) { await page.press('Download', { partial: true, within: dialog }); pressed = true; }
  }
  throw new Error(`no film was downloaded. The page says: ${(await page.text()).slice(-900)}`);
}

export const parts = {
  async start(context) {
    const { studio, check, shared } = context;
    const said = await studio.start();
    check('the launcher started everything', /Motion Studio is (already )?running: http/.test(said), said);
      const programs = path.join(studio.home, 'data/programs');
    const find = async name => { const { stdout } = await exec('/usr/bin/find', ['-L', programs, '-type', 'f', '-name', name, '-perm', '+111']); return stdout.trim().split('\n')[0]; };
    shared.ffmpeg = await find('ffmpeg'); shared.ffprobe = await find('ffprobe');
    check('its own FFmpeg is there', shared.ffmpeg && shared.ffprobe, await readdir(programs));
    const page = await open(context, '/');
    check('the app opens on the home page', new URL(page.page.url()).pathname === '/motion', page.page.url());
    await page.until('Codex is ready', { within: CREATE });
    await page.until('Decision Tree');
    const text = await page.text();
    check('the built-in templates are listed', ['Product Promo', 'NYT Graph', 'Decision Tree'].every(name => text.includes(name)), text.slice(0, 600));
    check('the page shows no Chinese text', !/[\u4e00-\u9fff]/.test(text), text.match(/.{0,20}[\u4e00-\u9fff]+.{0,20}/)?.[0]);
    await page.shot('01-home');
  },

  async firstFilm(context) {
    const { studio, check, shared } = context, file = await media(context);
    const page = await open(context, '/motion', { height: 1300 });
    await studio.plan({ film: { title: 'Harbor Coffee', line: 'Fresh at seven' } });
    await describe(page, 'A calm 6-second film for Harbor Coffee. Show the logo, then "Fresh at seven".');
    await page.press('Add website', { within: CREATE });
    await page.type('Website address', SITE, { within: CREATE });
    await page.press('Add', { within: CREATE });
    await page.upload('Reference video', file('reference.mp4'));
    await page.upload('Assets', file('harbor-logo.svg'), file('orbitron.ttf'), file('music.wav'));
    for (const name of [new URL(SITE).hostname, 'reference.mp4', 'harbor-logo.svg', 'orbitron.ttf', 'music.wav']) check(`${name} is ready`, /Ready/.test(await ready(page, name)), await ready(page, name));
    await page.press('I may use orbitron.ttf', { within: CREATE });
    await page.shot('02-request');
    await review(page);
    await sleep(1500);
    const brief = await page.text(CREATE);
    check('the review shows the website facts', brief.includes(`From ${new URL(SITE).hostname}`), brief.slice(0, 800));
    check('the review shows frames of the reference video', await page.page.$$eval('.om-brief-frames img', all => all.length > 0 && all.every(item => item.naturalWidth > 0)), 'no frames');
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '03-review.png') });
    check('it says that nothing is followed yet', brief.includes('Nothing is selected yet, so this video does not guide the film.'), brief.slice(-1500));
    await page.press('Follow: Pace', { within: CREATE });
    const done = await run(page, 'Approve and create film', { asked: async () => {
      check('the tab says that a question is waiting', /answer|question|\?/i.test(await page.page.title()), await page.page.title());
      check('the time left is shown', /Time left to answer: (59|60):\d\d/.test(await page.text(CREATE)), await page.text(CREATE));
      await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '04-question.png') });
      await page.reload();
      await page.until('Allow Codex to save', { within: CREATE });
      check('the question is still there after a reload', true);
      const second = await open(context, '/motion'); await page.page.bringToFront(); await second.close();
      await sleep(12_000); // Longer than the old limit for a lost page.
      check('waiting does not answer it', (await page.text(CREATE)).includes('Allow Codex to save'), await page.text(CREATE));
    } });
    check('the film was made', done.state === 'succeeded', done);
    check('it was guided by the reference video', done.route === 'reference', done.route);
    check('frames of the saved film were checked', done.check?.before?.length > 0 || done.check?.after?.length > 0 || done.check?.frames?.length > 0, done.check);
    await page.page.waitForFunction(() => [...document.querySelectorAll('.om-agent-create .om-brief-frames img')].some(item => item.naturalWidth > 0), { timeout: 20_000 });
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '05-finished.png') });
    const told = (await studio.lastRun()).inputs[0].text.join('\n');
    for (const [what, pattern] of [['the website', /<website_facts|website_facts/], ['the reference', /reference_video/], ['the logo', /"role": "logo"/], ['the font', /fonts\/brief-orbitron/]]) check(`the agent was given ${what}`, pattern.test(told), told.slice(0, 1500));
    const html = await studio.film(done.projectId);
    check('the film uses the logo, the font and the music', /<img[^>]*id="logo"/.test(html) && /@font-face/.test(html) && /<audio/.test(html), html.slice(0, 1200));
    shared.first = done.projectId;
    await page.press('Open film', { within: CREATE });
    await page.find('Layers', { ms: 40_000 });
    await sleep(4000);
    await page.shot('06-editor');
    check('the film opens in the editor', page.page.url().includes(done.projectId), page.page.url());
  },

  async routes(context) {
    const { studio, check, shared } = context;
    const page = await open(context, '/motion', { height: 1300 });
    await fresh(page);
    await studio.plan({ film: { title: 'Paper Boats', line: 'A small regatta', background: '#f4f1ea', ink: '#1b1b1b', accent: '#b3261e' } });
    await describe(page, 'A quiet 6-second film for a paper boat regatta.');
    await review(page);
    await page.choose('Style', 'Quiet poster', { within: CREATE });
    const styled = await run(page, 'Approve and create film');
    const given = await studio.lastRun();
    check('a film from words alone is an original film', styled.state === 'succeeded' && styled.route === 'original', styled);
    check('the chosen style reached the agent', given.inputs[0].text.join('\n').includes('<chosen_style'), given.inputs[0].text.join('\n').slice(0, 900));
    shared.styled = styled.projectId;
    await another(page);

    await studio.plan({ replace: [['Design without limits', 'Made from a template']], summary: 'Replaces the headline of the template' });
    await describe(page, 'Use the template and change its headline to "Made from a template".');
    await page.choose('Start from', 'Product Promo', { within: CREATE });
    await review(page);
    const copied = await run(page, 'Approve and create film');
    check('a template film starts from a copy of the template', copied.state === 'succeeded' && copied.route === 'template', copied);
    const { files } = await studio.api('GET', `/motion-api/projects/${copied.projectId}`);
    check('the template files are in the project', files?.length > 1, files?.length);
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '07-template.png') });
  },

  async change(context) {
    const { studio, check, shared } = context, id = await firstFilm(context);
    // Whole film, from the home page, and back again.
    const page = await open(context, `/editor/${id}`);
    await page.press('AI', { ms: 40_000 });
    await page.until('About the whole film', { within: PANEL });
    const before = await studio.film(id);
    await studio.plan({ replace: [['#14213d', '#0b5d3b']], summary: 'Makes the background green' });
    await page.type('What should change?', 'Make the background green.', { within: PANEL });
    const whole = await run(page, 'Change film', { within: PANEL });
    check('the whole film was changed', whole.state === 'succeeded' && (await studio.film(id)).includes('#0b5d3b'), whole);
    await page.shot('08-whole-change');
    await page.press('Go back to the version before', { within: PANEL });
    await page.until('The film is back to the version before this change.', { within: PANEL });
    check('going back restores the film', (await studio.film(id)).includes('#14213d') && !(await studio.film(id)).includes('#0b5d3b'), 'still changed');
    await page.press('Close', { within: PANEL });
    check('going back changed nothing else', strip(await studio.film(id)) === strip(before), 'the film differs');

    await selectTitle(page);
    await page.press('AI');
    await page.until('About “Harbor Coffee”', { within: PANEL });
    await studio.plan({ replace: [['>Harbor Coffee</h1>', '>Harbor Coffee House</h1>']], summary: 'Changes the title' });
    await page.type('What should change?', 'Call it Harbor Coffee House.', { within: PANEL });
    const one = await run(page, 'Change film', { within: PANEL });
    const told = (await studio.lastRun()).inputs[0].text.join('\n');
    check('the agent was told which element was selected', told.includes('<selected_element') && told.includes('Harbor Coffee'), told.slice(0, 900));
    check('only the selected text changed', one.state === 'succeeded' && strip(await studio.film(id)) === strip(before).replace('>Harbor Coffee</h1>', '>Harbor Coffee House</h1>'), one.error);
    await page.press('Keep this change', { within: PANEL });
    await page.shot('09-selected-change');
    shared.first = id;
  },

  async hand(context) {
    const { studio, check } = context, id = await firstFilm(context);
    const page = await open(context, `/editor/${id}`);
    const film = async (what, test) => { for (let i = 0; i < 40; i++) { if (test(await studio.film(id))) return check(what, true); await sleep(250); } check(what, false, (await studio.film(id)).slice(0, 2500)); };
    const title = html => /id="title"[^>]*>([^<]*)</.exec(html)?.[1], tag = (html, name) => new RegExp(`<[^>]*id="${name}"[^>]*>`).exec(html)?.[0] ?? '';
    const original = title(await studio.film(id));
    await selectTitle(page);
    await page.press('Design');
    await page.type('Content', 'Open at dawn');
    await page.page.keyboard.press('Tab');
    await film('typing changes the text', html => title(html) === 'Open at dawn');
    await page.press('Pick color');
    for (const [label, value] of [['Green', '136'], ['Blue', '0']]) { await page.type(label, value); await page.page.keyboard.press('Enter'); }
    await page.page.keyboard.press('Escape');
    await film('the color changes', html => /#?ff8800|rgb\(255, 136, 0\)/i.test(html));
    const length = html => Number(/data-duration="([\d.]+)"/.exec(tag(html, 'title'))?.[1]), whole = length(await studio.film(id));
    await seek(page, whole - 0.5);
    await page.press('Trim right to playhead');
    await film('trimming changes the time', html => Math.abs(length(html) - whole + 0.5) < 0.15);
    await page.shot('10-by-hand');
    await page.press('Undo');
    await film('undo takes the trim back', html => length(html) === whole);
    await page.press('Redo');
    await film('redo puts it in again', html => length(html) < whole);
    await page.press('Layers');
    const text = await page.text();
    check('every layer is listed', ['title', 'line', 'bar'].every(name => text.includes(name)), text.slice(-600));
    await page.press('Hide track 2');
    await film('hiding a track is saved', html => /hidden|display:\s*none|data-hf-hidden|visibility/.test(tag(html, 'bar')) || /data-track-hidden|hidden-tracks/i.test(html));
    await page.press('Undo');
    const now = await studio.film(id);
    await page.reload();
    await page.find('Layers', { ms: 40_000 });
    check('a reload keeps the work', title(await studio.film(id)) === 'Open at dawn' && await studio.film(id) === now, title(await studio.film(id)));
    await page.press('Version history');
    await sleep(1500);
    await page.shot('11-history');
    const { versions } = await studio.api('GET', `/motion-api/projects/${id}/versions`);
    check('the version history lists the saves', versions.length >= 4, versions.length);
    await page.press('Export');
    check('Export opens with one click over the history', await page.has('Export settings'), await page.text());
    await page.page.keyboard.press('Escape');
    context.shared.titleBefore = original;
  },

  async videoLink(context) {
    const { studio, check } = context, page = await open(context, '/motion', { height: 1300 });
    const videos = async () => (await studio.api('GET', '/motion-api/assets')).assets.filter(item => item.modality === 'video').map(item => item.id).sort();
    const before = await videos();
    await fresh(page);
    const add = async link => {
      await page.press('Reference video', { within: CREATE });
      await page.type('Video link', link, { within: CREATE });
      check('nothing can be added before the person says that they may use it', !await page.has('Add', { within: CREATE }));
      await page.press('I may use this video', { within: CREATE });
      await page.press('Add', { within: CREATE });
    };
    await describe(page, 'A calm film of flowers.');
    await page.press('Reference video', { within: CREATE });
    check('it offers a link and a file', await page.has('Video link', { within: CREATE }) && await page.has('Use a file instead', { within: CREATE }), await page.text(CREATE));
    await page.shot('11b-video-link');
    await page.press('Reference video', { within: CREATE });
    for (const [what, link, name, said] of [['a web page', SITE, new URL(SITE).hostname, 'No video was found behind this link'], ['a private address', 'https://127.0.0.1.nip.io/clip.mp4', 'clip.mp4', 'Enter a public https:// address.']]) {
      await add(link);
      check(`${what} is refused in plain words`, await page.until(said, { within: CREATE, ms: 60_000 }).then(() => true, () => false), await page.text(CREATE));
      await page.shot(`11c-${name}`);
      await page.press(`Remove ${name}`, { within: CREATE });
    }
    await add(VIDEO_LINK);
    const name = VIDEO_LINK.split('/').at(-1);
    check('a linked video is ready', /Ready/.test(await ready(page, name)), await ready(page, name));
    await review(page);
    await sleep(1500);
    check('the review shows its frames', await page.page.$$eval('.om-brief-frames img', all => all.length > 0 && all.every(item => item.naturalWidth > 0)), 'no frames');
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '11d-linked-video.png') });
    await page.press(`Remove ${name}`, { within: CREATE });

    await add(VIDEO_PAGE);
    await page.until('long. Choose the part to use', { within: CREATE, ms: 90_000 });
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '11e-choose-part.png') });
    await page.type('Part starts at', '1:00', { within: CREATE });
    await page.type('Part ends at', '3:00', { within: CREATE });
    await page.press('Use this part', { within: CREATE });
    check('a part of more than 60 seconds is refused', (await page.text(CREATE)).includes('Enter times such as 1:05'), await page.text(CREATE));
    await page.type('Part ends at', '1:10', { within: CREATE });
    await page.press('Use this part', { within: CREATE });
    const said = await ready(page, 'Big Buck Bunny', 300_000);
    check('the chosen part of a video page is ready', /Ready, from 1:00 to 1:10/.test(said), said);
    await sleep(1500);
    const { projectId } = (await studio.api('GET', '/motion-api/briefs')).briefs[0];
    const result = (await studio.api('GET', `/motion-api/projects/${projectId}/brief`)).analyses.find(item => item.kind === 'reference' && item.status === 'ready')?.result;
    check('only that part was read', Math.abs(result?.media.durationSec - 10) < 0.3, result?.media);
    check('cuts, movement and close looks at each change were found', ['pacing', 'cuts', 'motion', 'color'].every(trait => result.observations.some(item => item.trait === trait && item.text)) && result.images.some(item => item.kind === 'change'), result?.observations);
    check('the review shows the close looks', await page.page.$$eval('.om-brief-changes img', all => all.length > 0 && all.every(item => item.naturalWidth > 0)), 'none');
    const after = await videos();
    check('no linked video is in the library', after.join() === before.join(), { before, after });
    for (const trait of ['Pace', 'Amount of movement']) await page.press(`Follow: ${trait}`, { within: CREATE });
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '11f-part-ready.png') });
    await studio.plan({ film: { title: 'Meadow', line: 'Slow down' } });
    const done = await run(page, 'Approve and create film');
    check('a film was made with it', done.state === 'succeeded' && done.route === 'reference', done);
    const given = (await studio.lastRun()).inputs[0], told = given.text.join('\n');
    check('the agent got every picture, the ticked values and how to read them', given.images >= result.images.length && told.includes('six moments from left to right') && told.includes('0 % stands still') && told.includes(result.observations.find(item => item.trait === 'motion').text), told.slice(0, 3000));
    check('the agent did not get what was not ticked', !/"trait": "(?:beat|color|cuts)"/.test(told), told.slice(0, 3000));
    await writeFile(path.join(context.out, 'agent-context.txt'), told);
    await fresh(page);
  },

  async memory(context) {
    const { studio, check, memory } = context, id = await firstFilm(context);
    const page = await open(context, `/editor/${id}`);
    await page.press('AI', { ms: 40_000 });
    check('memory is off at first', (await studio.api('GET', '/motion-api/memory')).enabled === false && memory.calls.length === 0, memory.calls);
    const rule = 'Keep every title on screen for two seconds.';
    await studio.plan({ replace: [['duration: 0.8', 'duration: 0.6']], summary: 'Shortens the entrance' });
    await page.type('What should change?', rule, { within: PANEL });
    await run(page, 'Change film', { within: PANEL });
    await page.press('For all future films', { within: PANEL });
    await page.until('Memory uses Geniffy, a hosted service outside this computer.', { within: PANEL });
    check('nothing is sent before the person agrees', memory.calls.length === 0, memory.calls);
    await page.press('Agree and remember', { within: PANEL });
    await page.until('Remembered from this film', { within: PANEL });
    for (let i = 0; i < 40 && (await studio.api('GET', '/motion-api/memory')).preferences[0]?.status !== 'learned'; i++) await sleep(500);
    check('only the confirmed sentence was sent', memory.held().length === 1 && memory.held()[0] === rule, memory.held());
    await page.shot('12-remembered');

    const home = await open(context, '/motion', { height: 1300 });
    await fresh(home);
    const make = async (title, prompt) => {
      await studio.plan({ film: { title, line: 'See you there' } });
      await describe(home, prompt);
      await review(home);
      const done = await run(home, 'Approve and create film');
      return { done, told: (await studio.lastRun()).inputs[0].text.join('\n') };
    };
    const second = await make('Night Market', 'A 6-second film for a night market.');
    check('the next film got the remembered sentence', second.told.includes('<remembered_preferences') && second.told.includes(rule) && second.done.memory === 'used', second.done);
    await home.until(rule, { within: CREATE });
    check('the page shows exactly what was given', true);
    await (await home.page.$(CREATE)).screenshot({ path: path.join(context.out, '13-used.png') });
    await another(home);
    await home.press('What is remembered');
    await home.press(`Forget ${rule}`);
    await home.until('Nothing yet. After you change a film, you can choose to remember the change.');
    await home.page.keyboard.press('Escape');
    for (let i = 0; i < 40 && memory.held().length; i++) await sleep(250);
    check('forgetting removes it from the service', memory.held().length === 0, memory.held());
    const third = await make('Book Fair', 'A 6-second film for a book fair.');
    check('a later film does not get it', !third.told.includes(rule), third.told);
    await another(home);
    await home.press('What is remembered');
    await home.press('Use memory');
    await home.page.keyboard.press('Escape');
    const calls = memory.calls.length;
    const fourth = await make('Swim Club', 'A 6-second film for a swim club.');
    check('with memory off, nothing is looked up', fourth.done.memory === 'off' && memory.calls.length === calls, [fourth.done.memory, memory.calls.slice(calls)]);
  },

  async claude(context) {
    const { studio, check } = context;
    const page = await open(context, '/motion', { height: 1300 });
    await fresh(page);
    await describe(page, 'A 6-second film for a repair cafe, made in Claude Code.');
    await review(page);
    await page.press('Approve for Claude Code', { within: CREATE });
    await page.until('Continue in Claude Code', { within: CREATE });
    await page.page.evaluate(() => { window.copied = []; navigator.clipboard.writeText = async text => { window.copied.push(text); }; });
    await page.press('Copy request', { within: CREATE });
    const request = await page.page.evaluate(() => window.copied.at(-1));
    const projectId = /Project ID: (\S+)/.exec(request ?? '')?.[1];
    check('the request names the project', Boolean(projectId), request?.slice(0, 500));
    await page.shot('14-claude');

    const setup = await open(context, '/mcp-setup');
    await setup.press('Create token');
    await setup.until('The token is in the command below.');
    const command = await setup.text('.om-local-agent pre');
    const [, url, token] = /(http:\S+\/mcp)\s.*Bearer ([^"\s]+)/s.exec(command) ?? [];
    check('the connection page gives a command with a token', url === `${studio.base}/mcp` && token?.startsWith('om_pat_'), command.replace(/Bearer \S+/, 'Bearer …'));
    await setup.close();
    const agent = await connectAgent(url, token);
    check('an agent connected that way sees the tools', (await agent.tools()).includes('openmotion_edit_project'), await agent.tools());
    const project = await agent.tool('openmotion_get_project', { projectId });
    await agent.tool('openmotion_edit_project', { projectId, requestId: 'outside-1', expectedRevision: project.revision, expectedVersionId: project.project?.currentVersionId ?? project.currentVersionId, summary: 'Made outside the app', files: [{ path: 'index.html', content: makeFilm({ title: 'Repair Cafe', line: 'Bring it back to life' }) }] });
    await page.page.bringToFront();
    await page.until('A new version was saved', { within: CREATE, ms: 30_000 });
    check('the page notices the saved version', true);
    const refused = await agent.tool('openmotion_media_use', { action: 'generate', provider: 'opendesign', modality: 'image', prompt: 'x', requestId: 'x1', model: 'opendesign:mock-image-1' }).then(() => null, error => error.message);
    check('it cannot use the stand-in picture model', /does not generate/.test(refused ?? ''), refused);
    await page.press('Open film', { within: CREATE });
    await page.find('Layers', { ms: 40_000 });
  },

  async export(context) {
    const { studio, check, shared, out } = context, id = await firstFilm(context);
    let page = await open(context, `/editor/${id}`);
    const folder = path.join(out, 'films');
    await mkdir(folder, { recursive: true });
    const download = async () => (await page.page.createCDPSession()).send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
    const render = async (name, size, sound) => {
      await page.press('Export', { ms: 40_000 });
      const file = await exportFilm(page, folder);
      const target = path.join(folder, `${name}.mp4`);
      await rename(file, target);
      const { streams, format } = JSON.parse((await exec(shared.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', target])).stdout);
      const video = streams.find(stream => stream.codec_type === 'video'), audio = streams.find(stream => stream.codec_type === 'audio');
      check(`${name}: ${size}`, `${video.width}x${video.height}` === size, `${video.width}x${video.height}`);
      check(`${name}: six seconds`, Math.abs(Number(format.duration) - 6) < 0.15, format.duration);
      check(`${name}: sound`, Boolean(audio) === sound, audio?.codec_name);
      if (audio) { const { stderr } = await exec(shared.ffmpeg, ['-i', target, '-af', 'volumedetect', '-vn', '-f', 'null', '-']); check(`${name}: the sound is not silent`, Number(/max_volume: (-?[\d.]+)/.exec(stderr)?.[1]) > -40, stderr.match(/max_volume.*/)?.[0]); }
      await exec(shared.ffmpeg, ['-y', '-i', target, '-vf', "select='eq(n,45)+eq(n,135)',scale=640:-2,tile=2x1", '-frames:v', '1', path.join(out, `15-${name}.png`)]);
      await page.press('Close', { within: '[role=dialog]', last: true }).catch(() => page.page.keyboard.press('Escape'));
      await sleep(500);
    };
    const music = /<audio/.test(await studio.film(id));
    await download();
    await render('1080p', '1920x1080', music);
    await page.press('Aspect ratio');
    await page.press('9:16', { partial: true, within: '[role=menu],[role=listbox],[role=dialog]' });
    await sleep(2500);
    await page.page.keyboard.press('Escape');
    await render('vertical', '1080x1920', music);
    await page.press('Aspect ratio');
    await page.press('16:9', { partial: true, within: '[role=menu],[role=listbox],[role=dialog]' });
    await sleep(1500);
    await page.close();

    // The export has the size of the film, so a 720p film is asked for in the request.
    const home = await open(context, '/motion', { height: 1300 });
    await fresh(home);
    await studio.plan({ film: { title: 'Small screen', line: 'In 720p', small: true } });
    await describe(home, 'A 6-second film in 1280x720.');
    await review(home);
    const small = await run(home, 'Approve and create film');
    check('a 720p film was made', small.state === 'succeeded', small);
    await home.close();
    page = await open(context, `/editor/${small.projectId}`);
    await download();
    await render('720p', '1280x720', false);
  },

  async unsaved(context) {
    const { studio, check } = context;
    let page = await open(context, '/motion', { height: 1300 });
    await fresh(page);
    const start = async (title, plan = {}) => {
      await studio.plan({ film: { title, line: 'Kept until you decide' }, ...plan });
      await describe(page, `A 6-second film called ${title}.`);
      await review(page);
      await page.press('Approve and create film', { within: CREATE });
      await page.until('Allow Codex to save', { within: CREATE, ms: 60_000 });
    };
    await start('First light');
    await page.press('Do not allow', { within: CREATE });
    await page.until('You chose not to save it, so nothing was saved.', { within: CREATE });
    check('my "no" keeps nothing', !(await page.has('Save this film')), await page.text(CREATE));
    await fresh(page);

    // The app stops while the question is open. Afterwards the film is still there.
    await start('Second wind');
    await page.close();
    await studio.stop();
    await studio.start();
    page = await open(context, '/motion', { height: 1300 });
    await page.until('Your film is ready but not saved', { within: CREATE });
    check('after a restart the film is offered', true);
    await (await page.page.$(CREATE)).screenshot({ path: path.join(context.out, '16-not-saved.png') });
    await page.press('Save this film', { within: CREATE });
    await page.until('Your film is ready', { within: CREATE, ms: 120_000 });
    await page.until('You saved this film after Codex had ended', { within: CREATE, ms: 120_000 });
    const [latest] = (await studio.api('GET', '/motion-api/agent-runs')).runs;
    check('saving it later works', latest.state === 'succeeded' && (await studio.film(latest.projectId)).includes('Second wind'), latest);
    await another(page);

    await start('Third rail');
    process.kill((await studio.lastRun()).pid, 'SIGKILL');
    await page.until('Your film is ready but not saved', { within: CREATE, ms: 60_000 });
    check('the film is kept when the agent dies', /stopped unexpectedly|connection to Codex was lost/.test(await page.text(CREATE)), await page.text(CREATE));
    await page.press('Discard', { within: CREATE });
    await sleep(1500);
    check('Discard removes it', (await studio.api('GET', '/motion-api/agent-runs')).runs[0].state === 'failed', await page.text(CREATE));
  },

  async failures(context) {
    const { studio, check } = context, file = await media(context);
    const page = await open(context, '/motion', { height: 1300 });
    page.allowed.push(/40\d|422|413|415/);
    await fresh(page);
    const says = async (what, text, ms) => check(what, await page.until(text, { within: CREATE, ms }).then(() => true, () => false), await page.text(CREATE));
    await page.upload('Assets', file('broken.png'));
    await says('a file that is not a picture is named as damaged', 'This file could not be read. It may be damaged.');
    await page.press('Add website', { within: CREATE });
    await page.type('Website address', 'http://127.0.0.1:5432/', { within: CREATE });
    await page.press('Add', { within: CREATE });
    await says('an address on this computer is refused', 'Enter a public https:// address.');
    await page.type('Website address', 'https://10.0.0.1/', { within: CREATE });
    await page.press('Add', { within: CREATE });
    await says('a private address is refused', ['This address is not allowed. Use a public website.', 'Enter a public https:// address.']);
    await page.reload();
    await page.press('Add website', { within: CREATE });
    await page.type('Website address', 'https://localtest.me/', { within: CREATE });
    await page.press('Add', { within: CREATE });
    await says('a public name that leads to this computer is refused', 'This address is not allowed. Use a public website.', 60_000);
    await page.shot('17-wrong-inputs');
    for (let i = 0; i < 4 && await page.has('Remove', { within: CREATE, partial: true }); i++) await page.press('Remove', { within: CREATE, partial: true });
    await describe(page, 'A film that will be cancelled.');
    await studio.plan({ then: 'wait' });
    await review(page);
    await page.press('Approve and create film', { within: CREATE });
    await page.until('Codex is working', { within: CREATE });
    await sleep(2500);
    await page.press('Cancel', { within: CREATE });
    await says('a run can be cancelled', 'Cancelled');
    await page.press('Back to your request', { within: CREATE });
    await studio.plan({ then: 'limit' });
    await page.press('Create film', { within: CREATE });
    await says('the usage limit is explained', 'Your Codex plan has reached its usage limit. Try again when it resets.', 60_000);
    await page.press('Back to your request', { within: CREATE });
    await studio.plan({ signedIn: false });
    await sleep(31_000); // The app remembers the last answer for a short time.
    await page.reload();
    if (await page.has('Check again', { within: CREATE })) await page.press('Check again', { within: CREATE });
    await says('a missing sign-in is explained', 'Codex is not signed in.', 90_000);
    await page.close();

    const films = (await studio.api('GET', '/motion-api/projects')).projects.map(project => project.id).sort();
    await studio.stop();
    const down = await fetch(`${studio.base}/motion`).then(() => false, () => true);
    check('stop really stops it', down);
    await studio.start({ CODEX_BIN: path.join(studio.home, 'no-such-codex') });
    const without = await open(context, '/motion', { height: 1300 });
    check('missing Codex is explained', await without.until('Codex was not found on this computer.', { within: CREATE, ms: 60_000 }).then(() => true, () => false), await without.text(CREATE));
    await without.shot('18-no-codex');
    check('every film is still there after a restart', JSON.stringify((await studio.api('GET', '/motion-api/projects')).projects.map(project => project.id).sort()) === JSON.stringify(films), films.length);
    await without.close();
    await studio.stop(); await studio.plan({}); await studio.start();

    // The video worker dies before an export. The launcher brings it back and the export finishes.
    const state = JSON.parse(await readFile(path.join(studio.home, 'data/run/state.json'), 'utf8'));
    const worker = [state.processes ?? state.services ?? state].flatMap(all => Array.isArray(all) ? all : Object.entries(all).map(([name, item]) => ({ name, ...item }))).find(item => item.name === 'worker-render');
    process.kill(worker.pid, 'SIGKILL');
    await sleep(1000);
    const told = await studio.launcher('status');
    check('the launcher says that the worker stopped', /Video worker[^\n]*(stopped|not running)/i.test(told.text), told.text);
    const editor = await open(context, `/editor/${await firstFilm(context)}`);
    const folder = path.join(context.out, 'films'); await mkdir(folder, { recursive: true });
    await (await editor.page.createCDPSession()).send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
    await editor.press('Export', { ms: 40_000 });
    const film = await exportFilm(editor, folder, async () => { await sleep(3000); check('starting again brings the worker back', /running/.test(await studio.start()), ''); });
    check('the waiting export finishes', Boolean(film));
  },

  async looks(context) {
    const { studio, check } = context, id = await firstFilm(context);
    for (const theme of ['Light', 'Dark']) {
      const settings = await open(context, '/settings/appearance');
      await settings.press(theme, { partial: true, within: '.om-settings-page' });
      await settings.close();
      for (const width of [1280, 1440, 1920]) for (const [name, route] of [['home', '/motion'], ['editor', `/editor/${id}`], ['connect', '/mcp-setup'], ['templates', '/templates']]) {
        const page = await open(context, route, { width, height: width === 1920 ? 1080 : 860 });
        await sleep(name === 'editor' ? 3500 : 900);
        const wide = await page.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (wide > 0) check(`${name} fits in ${width} px, ${theme.toLowerCase()}`, false, `${wide} px too wide`);
        await page.shot(`look-${name}-${width}-${theme.toLowerCase()}`);
        await page.close();
      }
      check(`every page was shown in ${theme.toLowerCase()} at three widths`, true);
    }
    const page = await open(context, '/motion', { height: 1000 });
    await fresh(page); await page.reload();
    await studio.plan({ film: { title: 'By keyboard', line: 'No mouse was used' } });
    const seen = [];
    seen.push(await page.tabTo('Describe your film'));
    await page.page.keyboard.type('A 6-second film made with the keyboard only.');
    seen.push(await page.tabTo('Review')); await page.page.keyboard.press('Enter');
    await page.until('Check your request', { within: CREATE });
    seen.push(await page.tabTo('Approve and create film')); await page.page.keyboard.press('Enter');
    await page.until('Allow Codex to save', { within: CREATE, ms: 60_000 });
    seen.push(await page.tabTo('Allow once')); await page.shot('19-keyboard'); await page.page.keyboard.press('Enter');
    await page.until('Your film is ready', { within: CREATE, ms: 120_000 });
    seen.push(await page.tabTo('Open film'));
    check('a film can be made with the keyboard only', true);
    check('the focus can be seen at every step', seen.every(Boolean), seen);
  },
};
