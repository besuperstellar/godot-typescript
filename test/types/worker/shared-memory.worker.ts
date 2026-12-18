// Type-checks SharedMemoryRegion against godot-worker.d.ts using the cross-platform `self.openSharedMemory` guard.
const open = self.openSharedMemory;
if (open !== undefined) {
	const region: SharedMemoryRegion = open('speech-audio');
	const counters = new Int32Array(region.buffer, 0, 16);
	const samples = new Float32Array(region.buffer, 64);
	region.onnotify = function onnotify(this: SharedMemoryRegion) {
		const written = Atomics.load(counters, 0);
		samples[0] = written;
		Atomics.store(counters, 1, written);
		this.notify();
	};
	region.onnotify = null;
	region.close();
}

export {};
