/** Writes THIRD_PARTY_NOTICES.md from package-lock.json and the licence files in this repository. `--check` only compares. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const lock = JSON.parse(read('package-lock.json')), runtime = JSON.parse(read('scripts/runtime-lock.json'));

/** These name no licence in package.json, but their LICENSE file does. */
const IN_LICENSE_FILE = { '@hyperframes/': 'Apache-2.0' };
const packages = new Map();
for (const [place, entry] of Object.entries(lock.packages)) {
  if (!place.includes('node_modules/') || entry.dev || entry.devOptional || entry.link) continue;
  const name = entry.name ?? place.split('node_modules/').at(-1);
  const license = entry.license ?? Object.entries(IN_LICENSE_FILE).find(([scope]) => name.startsWith(scope))?.[1];
  if (!license) throw new Error(`No licence is known for ${name}@${entry.version}. Look it up and add it here.`);
  packages.set(`${name} ${entry.version}`, license);
}
const groups = Map.groupBy([...packages].sort(([a], [b]) => a.localeCompare(b, 'en')), ([, license]) => license);

const IS_NOTICE = /(?:^|\/)(?:LICEN[CS]E|NOTICES?|OFL)[^/]*$|[^/]*(?:-OFL|-LICENSE|LICENSE-[^/]*|-NOTICE|-SOURCE)\.(?:txt|md)$/i;
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0')
  .filter(file => IS_NOTICE.test(file) && !/\.(?:svg|png|tsx?|mjs)$/.test(file) && file !== 'LICENSE' && file !== 'THIRD_PARTY_NOTICES.md').sort((a, b) => a.localeCompare(b, 'en'));
const areas = Map.groupBy(files, file => file.split('/').slice(0, file.startsWith('library/') ? 2 : 1).join('/'));

const text = `# Third-party notices

OpenMotion itself is licensed under [Apache-2.0](LICENSE). This file lists the work of others that it contains or needs. Their own licences and notices apply and stay next to the files they cover.

Made by \`node scripts/third-party-notices.mjs\` from \`package-lock.json\` and the licence files in this repository.

## GSAP

GSAP ${lock.packages['node_modules/gsap'].version} (and 3.14.2 in some templates), copyright Webflow. Local previews and exports use the installed copy. Its [standard licence](https://gsap.com/standard-license) (effective 30 April 2025) allows use and reproduction without charge, also commercially. Notices must stay. It does not allow use in tools that let people build visual animations without code in competition with Webflow's own animation tools. Whoever offers this software to others must decide whether that applies, or ask Webflow.

## Programs used on this computer

Not part of this repository. The launcher downloads the first three from their publishers, checks them against \`scripts/runtime-lock.json\` and \`scripts/video-downloader.json\`, and starts them as separate programs. The others are installed with Homebrew.

| Program | Version | Licence |
| --- | --- | --- |
| Chrome for Testing | ${runtime.chromium} | [Google Chrome terms](https://www.google.com/chrome/terms/); Chromium parts under [BSD-3-Clause and others](https://source.chromium.org/chromium/chromium/src/+/main:LICENSE) |
| FFmpeg and FFprobe | ${runtime.ffmpeg} | [GPL-3.0-or-later](https://ffmpeg.org/legal.html) (this build) |
| yt-dlp | ${JSON.parse(read('scripts/video-downloader.json')).version} | [The Unlicense](https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE); the ready-made program contains parts under [GPL-3.0-or-later and others](https://github.com/yt-dlp/yt-dlp/blob/master/THIRD_PARTY_LICENSES.txt) |
| PostgreSQL | 16 | [PostgreSQL Licence](https://www.postgresql.org/about/licence/) |
| Redis | from Homebrew | [RSALv2, SSPLv1 or AGPL-3.0](https://redis.io/legal/licenses/) |
| MinIO | from Homebrew | [AGPL-3.0](https://github.com/minio/minio/blob/master/LICENSE) |

## Code, fonts, templates and artwork in this repository

${[...areas].map(([area, list]) => `### ${area}\n\n${list.map(file => `- [${file}](${encodeURI(file)})`).join('\n')}`).join('\n\n')}

## Installed packages

${packages.size} packages that the app uses when it runs, from \`package-lock.json\`. Their licence texts are in \`node_modules\` after \`npm ci\`. Packages for other operating systems are included.

${[...groups].sort(([, a], [, b]) => b.length - a.length).map(([license, list]) => `### ${license}\n\n${list.map(([name]) => name).join(', ')}`).join('\n\n')}
`;

if (process.argv.includes('--check')) {
  if (read('THIRD_PARTY_NOTICES.md') !== text) { console.error('THIRD_PARTY_NOTICES.md is out of date. Run: node scripts/third-party-notices.mjs'); process.exitCode = 1; }
} else writeFileSync(new URL('THIRD_PARTY_NOTICES.md', root), text);
