// A worker that never returns: only terminate() stops it.
postMessage('spinning');
for (;;) {}

export {};
