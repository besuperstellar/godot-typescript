import { Engine } from 'godot';

// typescript/prelude, which an export ships stripped: the suite and the threads probe's exported case
// (test/export/check.py) check that it ran. On the web the page imports it before the engine starts, when no module
// may call the engine, so there it marks only the page.
(globalThis as { typescriptPreludeRan?: boolean }).typescriptPreludeRan = true;
if (!('typescriptPage' in globalThis)) Engine.set_meta('typescript_prelude_ran', true);
