import { createServer, request } from 'node:http';
import { connect } from 'node:net';

/** Flags that switch Chrome's own protection off, or that the fixed ones below replace. */
const UNSAFE_FLAG = /^--(?:no-sandbox|disable-setuid-sandbox|no-zygote|single-process|disable-web-security|allow-file-access|disable-site-isolation|allow-running-insecure-content|ignore-certificate-errors|proxy-|host-resolver-rules|(?:force-)?webrtc-ip-handling-policy|remote-allow-origins|load-extension)/;
/** Features some callers turn off that keep sites in separate processes. */
const KEEP_ENABLED = new Set(['IsolateOrigins', 'site-per-process', 'IsolateSandboxedIframes', 'NetworkServiceSandbox']);

/**
 * The only way Chrome is started for a render on this computer: with its own sandbox, and with one way out, the gate.
 * Loopback is sent through the gate as well, because the app, its database and its storage all listen there.
 */
export function safeBrowserArgs(args, gatePort) {
  const kept = args.filter(arg => !UNSAFE_FLAG.test(arg)).map(arg => {
    if (!arg.startsWith('--disable-features=')) return arg;
    return '--disable-features=' + arg.slice('--disable-features='.length).split(',').filter(name => !KEEP_ENABLED.has(name)).join(',');
  });
  const fixed = [
    '--site-per-process',
    `--proxy-server=http://127.0.0.1:${gatePort}`,
    // Without this rule Chrome always goes to loopback addresses directly.
    '--proxy-bypass-list=<-loopback>',
    // Names are only ever looked up by the gate, which does not look up any.
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-quic',
  ];
  // Options go before the page address.
  const page = kept.findIndex(arg => !arg.startsWith('-'));
  return page < 0 ? [...kept, ...fixed] : [...kept.slice(0, page), ...fixed, ...kept.slice(page)];
}

export const isLoopback = host => host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';

/**
 * A proxy that passes on requests to the render's own servers and refuses everything else.
 * @param {(port: number) => boolean} isOwnPort whether the render itself listens on this loopback port
 */
export async function startRenderGate(isOwnPort) {
  const refused = [];
  const refuse = target => { if (refused.length < 100) refused.push(String(target).slice(0, 200)); };
  const allowed = (host, port) => isLoopback(host) && isOwnPort(Number(port));
  const server = createServer((req, res) => {
    const target = URL.canParse(req.url) ? new URL(req.url) : null;
    if (!target || target.protocol !== 'http:' || !allowed(target.hostname, target.port || 80)) {
      refuse(target ? target.origin : req.url);
      // No answer at all, so a film cannot mistake a refusal for the address it asked for.
      req.socket.destroy();
      return;
    }
    const { 'proxy-connection': _, 'proxy-authorization': __, ...headers } = req.headers;
    const onward = request({ host: target.hostname.replace(/^\[|\]$/g, ''), port: target.port || 80, method: req.method, path: target.pathname + target.search, headers }, answer => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    onward.on('error', () => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(); });
    res.on('close', () => onward.destroy());
    req.pipe(onward);
  });
  // WebSockets and HTTPS ask for a tunnel. Only the render's own servers may have one.
  server.on('connect', (req, socket, head) => {
    const [, host, port] = /^(.*):(\d+)$/.exec(req.url) ?? [];
    socket.on('error', () => {});
    if (!host || !allowed(host, port)) { refuse(req.url); socket.destroy(); return; }
    const onward = connect(Number(port), host.replace(/^\[|\]$/g, ''), () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); onward.write(head); onward.pipe(socket).pipe(onward); });
    onward.on('error', () => socket.destroy());
    socket.on('close', () => onward.destroy());
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    port: server.address().port, refused, unref: () => server.unref(),
    close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
