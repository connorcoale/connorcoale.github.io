/**
 * The only place that knows which JavaScript engine we are on.
 *
 * Classic script, no imports. Everything degrades instead of failing: no `readFile`
 * means fixtures are unavailable (the browser) and those tests skip.
 *
 * Engines that work:
 *   - macOS jsc  : native `readFile`, `print`, `quit`, `load`
 *   - node       : see test/engines/node.mjs, which defines the same four globals
 *   - any browser: `readFile` is absent, so file-reading tests report themselves skipped
 */

(function (global) {
  'use strict';

  const T = (global.GoaltyTest = global.GoaltyTest || {});

  const hasReadFile = typeof readFile === 'function';
  const isBrowser = !hasReadFile && typeof document !== 'undefined' && typeof window !== 'undefined';
  const isNode = typeof process !== 'undefined' && !!process.versions && !!process.versions.node;

  const engine = isBrowser
    ? 'browser'
    : isNode
      ? `node ${process.versions.node}`
      : hasReadFile
        ? 'jsc (JavaScriptCore)'
        : 'unknown engine';

  /** One line of output, in whatever form this engine offers. */
  function log(line = '') {
    if (isBrowser) return; // the browser runner renders into the DOM instead
    if (typeof print === 'function') return print(line);
    console.log(line);
  }

  /** UTF-8 byte length without Buffer or TextEncoder (jsc has neither). */
  function byteLength(text) {
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.codePointAt(i);
      if (code > 0xffff) i += 1; // surrogate pair
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
  }

  /**
   * Read a repo-relative text fixture ('examples/foo.glt').
   * Returns null when the runtime cannot read files (the browser), so callers can
   * skip instead of fail.
   */
  function readFixture(path) {
    if (!hasReadFile) return null;
    try {
      return readFile(path);
    } catch (e) {
      return null;
    }
  }

  /** Terminate with a status code, in whatever way this engine supports. */
  function setExit(code) {
    if (typeof quit === 'function') return quit(code);
    if (typeof process !== 'undefined') process.exitCode = code;
  }

  /** Shorten an error to something readable in a terminal. */
  function describeError(error) {
    const head = `${(error && error.name) || 'Error'}: ${(error && error.message) || String(error)}`;
    const stack = String((error && error.stack) || '')
      .split('\n')
      .slice(1)
      .filter((line) => /\.(m?js|html)/.test(line))
      .slice(0, 3)
      .map((line) => line.trim());
    return stack.length ? `${head}\n      ${stack.join('\n      ')}` : head;
  }

  T.env = {
    engine,
    isBrowser,
    isNode,
    log,
    byteLength,
    readFixture,
    setExit,
    describeError,
  };
})(globalThis);
