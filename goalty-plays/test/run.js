/**
 * Terminal test runner: loads the classic scripts in dependency order, runs the
 * registry, prints one line per test, and exits non-zero on failure.
 *
 * Run it through ./test/run.sh, which picks an engine:
 *   - macOS jsc : runs this file directly (native load/print/quit)
 *   - node      : test/engines/node.mjs defines load/print/readFile/quit, then loads this
 *
 * Relative paths are resolved from the goalty-plays directory, which run.sh cds into.
 */

(function (global) {
  'use strict';

  const files = [
    'test/harness.js',
    'test/env.js',
    'field.js',
    'format.js',
    'scene.js',
    'path.js',
    'gif.js',
    'test/roundtrip.test.js',
    'test/path.test.js',
    'test/throws.test.js',
    'test/gif.test.js',
    'test/perf.test.js',
    'test/scene.test.js',
  ];

  for (let i = 0; i < files.length; i += 1) load(files[i]);

  const T = global.GoaltyTest;
  const env = T.env;
  const started = Date.now();
  let width = 0;

  env.log(`goalty-playmaker tests — ${env.engine}`);

  T.run({
    onResult(result) {
      width = Math.max(width, result.name.length);
      if (result.skipped) {
        env.log(`  -  ${result.name.padEnd(width)}  skip: ${result.skipped}`);
      } else if (result.ok) {
        env.log(`  ok ${result.name.padEnd(width)}  ${result.ms}ms`);
      } else {
        env.log(`  FAIL ${result.name}`);
        env.log(`      ${env.describeError(result.error).replace(/\n/g, '\n      ')}`);
      }
    },
  }).then((summary) => {
    const elapsed = Date.now() - started;
    env.log('');
    if (summary.ok) {
      const skipped = summary.skipped ? `, ${summary.skipped} skipped` : '';
      env.log(`${summary.passed}/${summary.total} passed${skipped} in ${elapsed}ms`);
    } else {
      env.log(`${summary.failed} of ${summary.total} failed (${summary.passed} passed) in ${elapsed}ms`);
    }
    env.setExit(summary.ok ? 0 : 1);
  });
})(globalThis);
