// A web game's script, type-checked with the DOM's types beside godot.d.ts: godot.d.ts's MessagePort merges with
// lib.dom.d.ts's, so a MessageChannel's port transfers to a Worker with no cast.
import { Worker } from 'godot';

const worker = new Worker('res://audio.worker.ts');
const channel = new MessageChannel();
worker.postMessage({ port: channel.port1 }, [channel.port1]);
worker.postMessage(null, { transfer: [channel.port2, new ArrayBuffer(8)] });
// @ts-expect-error: a number isn't transferable
worker.postMessage(null, [1]);
