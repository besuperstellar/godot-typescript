// Worker fixture referenced via import.meta.resolve in lists-its-imports.ts so scene exports pull in both this file
// and helper.ts.
import { helped } from './helper.ts';

self.onmessage = () => {
	postMessage(helped);
};
