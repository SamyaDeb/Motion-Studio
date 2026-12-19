import https from 'node:https';
import { readFile } from 'node:fs/promises';

export class KubernetesRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Render scheduler Kubernetes request failed (${status})`);
    this.status = status;
  }
}

export interface KubeClient {
  json(method: string, route: string, body?: unknown): Promise<unknown>;
  log(route: string): Promise<string>;
}

export function createKubeClient(): KubeClient {
  const hostname = process.env.KUBERNETES_SERVICE_HOST;
  const port = Number(process.env.KUBERNETES_SERVICE_PORT_HTTPS ?? '443');
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Missing Kubernetes scheduler connection');
  }
  const root = '/var/run/secrets/kubernetes.io/serviceaccount';
  const request = async (method: string, route: string, body?: unknown, limit = 1024 * 1024) => {
    const [ca, token] = await Promise.all([readFile(`${root}/ca.crt`), readFile(`${root}/token`, 'utf8')]);
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    return new Promise<string>((resolve, reject) => {
      const req = https.request({
        hostname, port, path: route, method, ca, rejectUnauthorized: true,
        agent: false, signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          'Content-Type': 'application/json',
          'Content-Length': data?.length ?? 0,
        },
      }, res => {
        if (!res.statusCode || res.statusCode >= 300) {
          res.destroy();
          reject(new KubernetesRequestError(res.statusCode ?? 0));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) res.destroy(new Error('Kubernetes scheduler response exceeds limit'));
          else chunks.push(chunk);
        });
        res.once('error', reject);
        res.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      req.once('error', reject);
      req.end(data);
    });
  };
  return {
    async json(method, route, body) {
      const result = await request(method, route, body);
      return result ? JSON.parse(result) : {};
    },
    log: route => request('GET', route, undefined, 8192),
  };
}
