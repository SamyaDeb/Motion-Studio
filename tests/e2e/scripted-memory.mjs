import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

/**
 * A local stand-in for the hosted memory service. All copies of the app on this computer would share one hosted space,
 * so a test that forgets everything must never reach the real one.
 */
export async function scriptedMemory(port = 0) {
  const spaces = new Map(), calls = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk)).on('end', () => {
      const url = new URL(request.url, 'http://memory'), body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      const name = request.headers['x-geniffy-space'] ?? '';
      const space = spaces.get(name) ?? spaces.set(name, new Map()).get(name);
      const key = `${request.method} ${url.pathname.replace(/\/(src|ms)-[\w-]+/, '/:id')}`;
      calls.push({ key, body });
      const known = { status: 'learned', facts: 1 };
      const answer = {
        'POST /v1/memories': () => {
          const source = { id: space.get(body.external_id)?.id ?? `src-${randomUUID()}`, text: body.text };
          space.set(body.external_id, source);
          return { source: { id: source.id, ...known } };
        },
        'GET /v1/sources/:id': () => ({ source: { id: url.pathname.split('/').at(-1), ...known } }),
        'DELETE /v1/sources': () => { space.delete(url.searchParams.get('external_id')); return {}; },
        'DELETE /v1/spaces/:id': () => { spaces.delete(url.pathname.split('/').at(-1)); return {}; },
        'POST /v1/briefing': () => ({ briefing: '', memories: [...space.values()].map(({ id, text }) => ({ text, status: 'current', source: { id } })) }),
      }[key]?.();
      response.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer ?? { error: 'unknown' }));
    });
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, held: () => [...spaces.values()].flatMap(space => [...space.values()].map(item => item.text)), close: () => new Promise(resolve => server.close(resolve)) };
}
