import {Duplex} from 'node:stream';
import type {WebSocket} from 'ws';

/**
 * A byte stream over a WebSocket, for handing to an MQTT broker. `ws`'s own `createWebSocketStream`
 * is not available in Bun, which ships its own `ws`.
 */
export function webSocketStream(ws: WebSocket, maxMessageBytes: number): Duplex {
  const stream = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      ws.send(chunk, err => callback(err ?? null));
    },
    writev(chunks, callback) {
      ws.send(Buffer.concat(chunks.map(c => c.chunk as Buffer)), err => callback(err ?? null));
    },
    final(callback) {
      ws.close();
      callback();
    },
    destroy(err, callback) {
      ws.terminate();
      callback(err);
    },
  });
  ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (buf.length > maxMessageBytes) stream.destroy(new Error('Message too large'));
    else stream.push(buf);
  });
  ws.on('close', () => {
    stream.push(null);
    stream.destroy();
  });
  ws.on('error', e => stream.destroy(e));
  return stream;
}
