// The real child process, with only the last step of each connection pointed at the local fixture server.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { captureChild } from '../../../src/workers/website-capture.ts';

const directory = process.argv[3];
const { port, ca } = JSON.parse(readFileSync(path.join(directory, '../dial.json'), 'utf8')) as { port: number; ca: string };
writeFileSync(path.join(directory, '../env.json'), JSON.stringify(process.env));
await captureChild({ resolve: async () => [{ address: '93.184.216.34', family: 4 }], dial: () => ({ address: '127.0.0.1', family: 4, port, ca }) });
