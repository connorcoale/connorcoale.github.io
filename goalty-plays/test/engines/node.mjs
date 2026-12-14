/**
 * Node shim so `node` can run the classic-script test suite.
 *
 * The suite is written for engines that provide `load`, `print`, `readFile`, and
 * `quit` (macOS's jsc has all four). Node has none of them, so define them here and
 * hand off to test/run.js. Nothing in the app or the tests imports node:* — this
 * file exists only so `./test/run.sh` also works on machines without jsc.
 */

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);

globalThis.print = (...args) => console.log(...args);
globalThis.readFile = (path) => readFileSync(path, 'utf8');
globalThis.quit = (code = 0) => {
  process.exitCode = code;
};
globalThis.load = (path) => {
  require(resolve(path));
  return undefined;
};

await import('../run.js');
