/**
 * Moves Motion Studio to the newest yt-dlp release: `npm run motion:update-downloader`, then stop and start the app.
 * Video sites change often. Only the version and checksum in this repository change here; the launcher downloads and checks the program.
 */
import { readFile, writeFile } from 'node:fs/promises';

const file = new URL('video-downloader.json', import.meta.url);
const now = JSON.parse(await readFile(file, 'utf8'));
const response = await fetch('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) });
if (!response.ok) throw new Error(`GitHub answered ${response.status}. Try again later.`);
const { tag_name: version, assets } = await response.json();
const asset = assets.find(item => item.name === 'yt-dlp_macos.zip');
const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1];
if (!/^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/.test(version) || !sha256) throw new Error('The newest release has no program for macOS with a checksum.');
if (version === now.version) console.log(`yt-dlp ${version} is already the newest.`);
else {
  await writeFile(file, JSON.stringify({ ...now, version, url: `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/yt-dlp_macos.zip`, sha256 }, null, 2) + '\n');
  console.log(`yt-dlp ${now.version} → ${version}. Now run: npm run motion:stop && npm run motion:start`);
}
