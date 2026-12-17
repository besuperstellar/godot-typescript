import { Worker } from 'godot';

const worker = new Worker('res://compute.worker.ts');
worker.postMessage(null, [new ArrayBuffer(8)]);
worker.postMessage(null, { transfer: [] });
// @ts-expect-error: a number isn't transferable
worker.postMessage(null, [1]);
// @ts-expect-error: nor is a string
worker.postMessage(null, { transfer: ['buffer'] });
// @ts-expect-error: nor is an object without MessagePort's methods
worker.postMessage(null, [{}]);
