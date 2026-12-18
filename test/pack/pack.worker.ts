// Pack worker fixture referenced by res:// path from thing.ts and importing a main-build module (copied into
// <pack>.workers/ on web pack export).
import { base } from 'res://src/packs/shared-base.ts';

self.onmessage = () => {
	postMessage({ base });
};
