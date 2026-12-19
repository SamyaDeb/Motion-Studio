import { X509Certificate, createHash, generateKeyPairSync, sign } from 'node:crypto';
import tls from 'node:tls';
import type { RequestOptions } from 'node:https';
import { attemptIdSchema } from './contract.ts';

export interface TransferIdentity {
  readonly key: string;
  readonly cert: string;
}

function der(tag: number, data: Buffer): Buffer {
  const length = data.length;
  if (length < 128) return Buffer.concat([Buffer.from([tag, length]), data]);
  const octets: number[] = [];
  for (let n = length; n > 0; n >>>= 8) octets.unshift(n & 255);
  return Buffer.concat([Buffer.from([tag, 128 | octets.length, ...octets]), data]);
}

function seq(...parts: Buffer[]): Buffer {
  return der(0x30, Buffer.concat(parts));
}
function oid(bytes: number[]): Buffer { return der(0x06, Buffer.from(bytes)); }
function octet(bytes: Buffer): Buffer { return der(0x04, bytes); }
function utcTime(time: number): Buffer {
  const value = new Date(time).toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  return der(0x17, Buffer.from(value, 'ascii'));
}

export function transferName(attempt: string, side: 'broker' | 'guest'): string {
  return `r1-${attemptIdSchema.parse(attempt)}.${side}.internal`;
}

/**
 * Create a single-attempt Ed25519 certificate with exact validity, no shared CA or key.
 * The peer trusts this exact certificate, verifies its SAN, and compares its DER digest.
 */
export function createTransferIdentity(
  attempt: string,
  side: 'broker' | 'guest',
  deadlineMs: number,
): TransferIdentity {
  const now = Date.now();
  if (deadlineMs <= now || deadlineMs - now > 30 * 60_000) throw new Error('Invalid render identity lifetime');
  const name = transferName(attempt, side);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const algorithm = seq(oid([0x2b, 0x65, 0x70])); // Ed25519 (RFC 8410)
  const subject = seq(der(0x31, seq(oid([0x55, 0x04, 0x03]), der(0x0c, Buffer.from(name)))));
  const san = seq(der(0x82, Buffer.from(name, 'ascii')));
  const eku = seq(oid([0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, side === 'guest' ? 1 : 2]));
  const extensions = seq(
    seq(oid([0x55, 0x1d, 0x11]), octet(san)),
    seq(oid([0x55, 0x1d, 0x25]), octet(eku)),
  );
  const body = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from('01' + attempt, 'hex')),
    algorithm, subject,
    seq(utcTime(now - 30_000), utcTime(deadlineMs + 30_000)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, extensions),
  );
  const signature = sign(null, body, privateKey);
  const certificate = seq(body, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: '-----BEGIN CERTIFICATE-----\n' + certificate.toString('base64').match(/.{1,64}/g)!.join('\n') +
      '\n-----END CERTIFICATE-----\n',
  };
}

export function validateTransferCertificate(
  pem: string,
  attempt: string,
  side: 'broker' | 'guest',
  deadlineMs: number,
): X509Certificate {
  if (Buffer.byteLength(pem) > 4096 || !/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/.test(pem)) {
    throw new Error('Invalid render transfer certificate encoding');
  }
  const cert = new X509Certificate(pem);
  const now = Date.now();
  const validityStart = Date.parse(cert.validFrom);
  const validityEnd = Date.parse(cert.validTo);
  const expectedEku = side === 'guest' ? '1.3.6.1.5.5.7.3.1' : '1.3.6.1.5.5.7.3.2';
  if (!cert.verify(cert.publicKey) || cert.ca || cert.publicKey.asymmetricKeyType !== 'ed25519' ||
      cert.checkHost(transferName(attempt, side), { subject: 'never', wildcards: false }) === undefined ||
      !cert.keyUsage?.includes(expectedEku) || validityStart > now || validityEnd < deadlineMs ||
      validityEnd > deadlineMs + 60_000 || validityStart < now - 30 * 60_000) {
    throw new Error('Invalid render transfer certificate identity or lifetime');
  }
  return cert;
}

export function certificateDigest(cert: X509Certificate): string {
  return createHash('sha256').update(cert.raw).digest('hex');
}

export function peerIdentityOptions(params: {
  identity: TransferIdentity;
  peerPem: string;
  attempt: string;
  deadlineMs: number;
  ip: string;
  port: number;
}): RequestOptions {
  const cert = validateTransferCertificate(params.peerPem, params.attempt, 'guest', params.deadlineMs);
  return {
    hostname: params.ip, port: params.port,
    servername: transferName(params.attempt, 'guest'),
    key: params.identity.key, cert: params.identity.cert, ca: params.peerPem,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    checkServerIdentity(host, peer) {
      const baseError = tls.checkServerIdentity(host, peer);
      if (baseError) return baseError;
      if (!peer.raw.equals(cert.raw)) return new Error('Render peer certificate changed');
      return undefined;
    },
  };
}
