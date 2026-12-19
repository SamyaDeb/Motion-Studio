import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isTextProjectPath } from '../../shared/project-validation.ts';
import { localizeGsap } from '../../shared/gsap-address.ts';

const MAX_TEXT_BYTES = 16 * 1024 * 1024;

/**
 * Serve the bundled GSAP on loopback and point the working copy of a film at it. Saved projects are never touched.
 * `pinnedOnly` leaves every version except the bundled one as it was written.
 */
export async function withLocalGsap<T>(runtimeRoot: string, workRoot: string, run: (base: string) => Promise<T>, options: { pinnedOnly?: boolean } = {}): Promise<T> {
  const gsapDir = path.join(runtimeRoot, 'node_modules/gsap/dist');
  const names = new Set(await readdir(gsapDir));
  const version = JSON.parse(await readFile(path.join(runtimeRoot, 'node_modules/gsap/package.json'), 'utf8')).version;
  const prefix = `/gsap@${version}/dist/`;
  const server = createServer(async (req, res) => {
    try {
      const route = req.url ?? '';
      const name = route.startsWith(prefix) ? route.slice(prefix.length) : '';
      if (req.method !== 'GET' || !names.has(name) || path.basename(name) !== name || !name.endsWith('.js')) {
        res.writeHead(404); res.end(); return;
      }
      const bytes = await readFile(path.join(gsapDir, name));
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*', 'Content-Length': bytes.length });
      res.end(bytes);
    } catch {
      res.writeHead(500); res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const entry of await readdir(workRoot, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !isTextProjectPath(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      if ((await stat(file)).size > MAX_TEXT_BYTES) continue;
      const before = await readFile(file, 'utf8');
      const after = options.pinnedOnly
        ? before.replaceAll(`https://cdn.jsdelivr.net/npm${prefix}`, base + prefix)
        : localizeGsap(before, base + prefix);
      if (after !== before) await writeFile(file, after);
    }
    return await run(base);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
