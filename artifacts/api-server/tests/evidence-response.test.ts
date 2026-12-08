import assert from "node:assert/strict";
import {once} from "node:events";
import {IncomingMessage, ServerResponse} from "node:http";
import type {Socket} from "node:net";
import {Duplex} from "node:stream";
import test from "node:test";
import {prepareEvidenceResponse} from "../src/platform/evidence-response";

/** Real HTTP response state and write callbacks, without a listener or network.
 * Hold the underlying writes so end() cannot masquerade as a completed flush. */
class DelayedSocket extends Duplex {
  pending: Array<() => void> = [];
  written: Buffer[] = [];
  _read() {}
  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.pending.push(() => {
      this.written.push(Buffer.from(chunk));
      callback();
    });
  }
  flush() {
    while (this.pending.length) this.pending.shift()!();
  }
}

function responseFixture() {
  const socket = new DelayedSocket();
  const request = new IncomingMessage(socket as unknown as Socket);
  request.method = "GET";
  request.httpVersion = "1.1";
  request.httpVersionMajor = 1;
  request.httpVersionMinor = 1;
  const response = new ServerResponse(request);
  response.assignSocket(socket as unknown as Socket);
  return {response, socket};
}

test("an already disconnected response wipes evidence without waiting for another close", {timeout: 2000}, async t => {
  const {response, socket} = responseFixture();
  t.after(() => socket.destroy());
  const closed = once(response, "close");
  response.destroy();
  await closed;
  assert.equal(response.destroyed, true);
  assert.equal(response.writableFinished, false);
  const bytes = Buffer.from("synthetic retained evidence");
  assert.equal(prepareEvidenceResponse(response, bytes), false);
  assert.deepEqual(bytes, Buffer.alloc(bytes.length));
  assert.equal(socket.written.length, 0);
  assert.equal(response.listenerCount("finish"), 0);
  assert.equal(response.listenerCount("close"), 0);
});

test("a live delayed write keeps evidence intact until the real response finishes", {timeout: 2000}, async t => {
  const {response, socket} = responseFixture();
  t.after(() => socket.destroy());
  const bytes = Buffer.from("synthetic delayed evidence"), expected = Buffer.from(bytes);
  assert.equal(prepareEvidenceResponse(response, bytes), true);
  response.setHeader("Content-Length", bytes.length);
  const finished = once(response, "finish");
  response.end(bytes);
  assert.equal(response.writableEnded, true);
  assert.equal(response.writableFinished, false);
  assert.equal(response.destroyed, false);
  assert.ok(socket.pending.length > 0);
  assert.deepEqual(bytes, expected);
  socket.flush();
  await finished;
  assert.equal(response.writableFinished, true);
  assert.deepEqual(Buffer.concat(socket.written).subarray(-expected.length), expected);
  assert.deepEqual(bytes, Buffer.alloc(bytes.length));
  assert.equal(response.listenerCount("close"), 0);
  // A completed response can also predate cleanup registration without being
  // destroyed; no second finish event may be relied on for these bytes.
  const late = Buffer.from("synthetic late evidence");
  assert.equal(response.destroyed, false);
  assert.equal(prepareEvidenceResponse(response, late), false);
  assert.deepEqual(late, Buffer.alloc(late.length));
});

test("closing a live pending response wipes evidence even when finish never occurs", {timeout: 2000}, async t => {
  const {response, socket} = responseFixture();
  t.after(() => socket.destroy());
  const bytes = Buffer.from("synthetic interrupted evidence"), expected = Buffer.from(bytes);
  assert.equal(prepareEvidenceResponse(response, bytes), true);
  response.setHeader("Content-Length", bytes.length);
  response.end(bytes);
  assert.equal(response.writableFinished, false);
  assert.deepEqual(bytes, expected);
  const closed = once(response, "close");
  response.destroy();
  await closed;
  assert.equal(response.destroyed, true);
  assert.equal(response.writableFinished, false);
  assert.deepEqual(bytes, Buffer.alloc(bytes.length));
  assert.equal(response.listenerCount("finish"), 0);
});
