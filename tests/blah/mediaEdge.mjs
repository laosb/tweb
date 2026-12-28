import {connect, createServer} from 'node:net';
import {request} from 'node:http';
import {Transform} from 'node:stream';
import {once} from 'node:events';

/** Counts bytes into `count(n)` and lets no more than `rate()` of them a second pass (0: no limit). */
function meter(count, clock, rate) {
  return new Transform({
    transform(chunk, _encoding, done) {
      count(chunk.length);
      const limit = rate();
      if(!limit) return done(null, chunk);
      const now = Date.now();
      clock.free = Math.max(clock.free, now) + chunk.length / limit * 1000;
      setTimeout(done, clock.free - now, null, chunk);
    }
  });
}

/**
 * What an operator's proxy does for the DC's two addresses, with every connection's bytes counted. The main one always
 * goes to the DC. The media one goes to the satellite while its client port answers the health check and to the DC
 * otherwise; `media.reachable = false` takes it away altogether.
 */
export function mediaEdge({mainPort, satellitePort, mediaHost}) {
  /** {address: 'main' | 'media', upstream: 'main' | 'satellite', kind, up, down, open} */
  const connections = [];
  const media = {reachable: true, healthy: false, bytesPerSecond: 0};
  const clocks = {up: {free: 0}, down: {free: 0}};
  const open = new Set();

  const probe = () => new Promise((resolve) => {
    const check = request({host: '127.0.0.1', port: satellitePort, method: 'GET', path: '/', timeout: 1000, agent: false}, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    check.on('timeout', () => check.destroy());
    check.on('error', () => resolve(false));
    check.end();
  });
  const health = setInterval(async() => { media.healthy = await probe(); }, 500);

  const route = (req) => {
    const address = new URL('https://' + req.headers.host).hostname === mediaHost ? 'media' : 'main';
    if(address === 'media' && !media.reachable) return;
    const upstream = address === 'media' && media.healthy ? 'satellite' : 'main';
    return {address, upstream, port: upstream === 'satellite' ? satellitePort : mainPort(), up: 0, down: 0, open: true, at: Date.now()};
  };
  const meters = (record) => ['up', 'down'].map((way) =>
    meter((n) => { record[way] += n; }, clocks[way], () => record.address === 'media' ? media.bytesPerSecond : 0));

  function routeSocket(req, socket, head) {
    const record = route(req);
    if(!record) return socket.destroy();
    connections.push(Object.assign(record, {kind: 'websocket', path: req.url}));
    const upstream = connect(record.port, '127.0.0.1');
    const end = () => {
      if(record.open) record.ended = Date.now();
      record.open = false;
      open.delete(end);
      socket.destroy();
      upstream.destroy();
    };
    if(record.address === 'media') open.add(end);
    for(const side of [socket, upstream]) side.on('close', end).on('error', end);
    // Teleblah answers at this path alone; the public one is the proxy's.
    upstream.write(`${req.method} /apiws HTTP/1.1\r\n` +
      Object.entries(req.headers).map(([name, value]) => `${name}: ${value}\r\n`).join('') + '\r\n');
    const [up, down] = meters(record);
    up.write(head);
    socket.pipe(up).pipe(upstream);
    upstream.pipe(down).pipe(socket);
  }

  function routeHttp(req, res) {
    const record = route(req);
    if(!record) return req.socket.destroy();
    connections.push(Object.assign(record, {kind: req.method}));
    const upstream = request({host: '127.0.0.1', port: record.port, method: req.method, path: req.url, headers: req.headers, agent: false}, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(down).pipe(res);
    });
    const end = () => {
      if(record.open) record.ended = Date.now();
      record.open = false;
      open.delete(end);
      upstream.destroy();
      if(!res.headersSent) res.writeHead(502).end();
      else if(!res.writableEnded) res.destroy();
    };
    if(record.address === 'media') open.add(end);
    upstream.on('error', end).on('close', () => { record.open = false; open.delete(end); });
    res.on('close', end);
    const [up, down] = meters(record);
    req.pipe(up).pipe(upstream);
  }

  return {
    media, connections, routeHttp, routeSocket,
    /** Takes the media address away, its open connections too, or gives it back. */
    setReachable(reachable) {
      media.reachable = reachable;
      if(!reachable) for(const end of [...open]) end();
    },
    /** Connections and bytes so far, by address and by where they went. */
    total() {
      const sum = {};
      for(const {address, upstream, kind, up, down} of connections) {
        const entry = sum[`${address}>${upstream}`] ??= {connections: 0, up: 0, down: 0, websocket: 0, http: 0};
        ++entry.connections;
        entry.up += up;
        entry.down += down;
        entry[kind === 'websocket' ? 'websocket' : 'http'] += up + down;
      }
      return sum;
    },
    close: () => clearInterval(health)
  };
}

/** The media link, cut and mended at will, its bytes counted. */
export async function linkRelay(mainPort) {
  const relay = {up: 0, down: 0, connected: true};
  const sockets = new Set();
  const server = createServer((socket) => {
    if(!relay.connected) return socket.destroy();
    const upstream = connect(mainPort, '127.0.0.1');
    const end = () => { socket.destroy(); upstream.destroy(); sockets.delete(end); };
    sockets.add(end);
    for(const side of [socket, upstream]) side.on('close', end).on('error', end);
    socket.on('data', (chunk) => { relay.up += chunk.length; }).pipe(upstream);
    upstream.on('data', (chunk) => { relay.down += chunk.length; }).pipe(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return Object.assign(relay, {
    port: server.address().port,
    set(connected) {
      relay.connected = connected;
      if(!connected) for(const end of [...sockets]) end();
    },
    close: () => { for(const end of [...sockets]) end(); server.close(); }
  });
}
