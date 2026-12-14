/**
 * A ~210-line test harness with no dependencies and no Node built-ins.
 *
 * Loaded as a CLASSIC script, so the suite runs in a browser straight from disk
 * (`test/index.html`, no server) and in the JavaScriptCore shell macOS ships
 * (`./test/run.sh`, no Node). Publishes to `globalThis.GoaltyTest`.
 *
 * Test files only need `test` and `assert` from here; anything engine-specific
 * (reading a file, logging, exit codes) lives in env.js.
 */

(function (global) {
  'use strict';

  const T = (global.GoaltyTest = global.GoaltyTest || {});

/** Throw this from a test to report "skipped" instead of "failed". */
class Skip extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Skip';
    this.reason = reason;
  }
}
const skip = (reason) => {
  throw new Skip(reason);
};

/* ------------------------------------------------------------------ registry */

const registry = [];

/** Register a test. Async test functions are awaited. */
function test(name, fn) {
  registry.push({ name, fn });
}

/** Register a test that is known to be inapplicable in this runtime. */
test.skip = (name, reason) => {
  registry.push({ name, skip: reason });
};

/* --------------------------------------------------------------------- run */

/**
 * Run every registered test.
 * @param {{onResult?: (r: {name: string, ok: boolean, skipped?: string, ms: number, error?: Error}) => void}} [opts]
 */
async function run({ onResult } = {}) {
  const failures = [];
  let passed = 0;
  let skipped = 0;

  for (const entry of registry) {
    const started = Date.now();
    if (entry.skip) {
      skipped += 1;
      const result = { name: entry.name, ok: true, skipped: entry.skip, ms: 0 };
      onResult?.(result);
      continue;
    }
    try {
      await entry.fn();
      passed += 1;
      onResult?.({ name: entry.name, ok: true, ms: Date.now() - started });
    } catch (error) {
      if (error instanceof Skip) {
        skipped += 1;
        onResult?.({ name: entry.name, ok: true, skipped: error.reason, ms: Date.now() - started });
        continue;
      }
      failures.push({ name: entry.name, error });
      onResult?.({ name: entry.name, ok: false, error, ms: Date.now() - started });
    }
  }

  return {
    total: registry.length,
    passed,
    failed: failures.length,
    skipped,
    failures,
    ok: failures.length === 0 && registry.length > 0, // an empty suite is not a pass
  };
}

/* ------------------------------------------------------------------ assertions */

function show(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value && typeof value === 'object') {
    try {
      return JSON.stringify(value, (k, v) => (typeof v === 'function' ? '[function]' : v));
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Structural equality for the plain data these tests use (plus NaN and -0). */
function equalValues(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (a instanceof Error || b instanceof Error) {
    return a instanceof Error && b instanceof Error && a.name === b.name && a.message === b.message;
  }

  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const key of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!equalValues(a[key], b[key])) return false;
  }
  return true;
}

function fail(message, actual, expected) {
  const err = new Error(message);
  err.name = 'AssertionError';
  err.actual = actual;
  err.expected = expected;
  throw err;
}

const withMsg = (base, msg) => (msg ? `${base} — ${msg}` : base);

const assert = {
  ok(value, msg) {
    if (!value) fail(withMsg(`expected truthy, got ${show(value)}`, msg), value, true);
  },

  notOk(value, msg) {
    if (value) fail(withMsg(`expected falsy, got ${show(value)}`, msg), value, false);
  },

  equal(actual, expected, msg) {
    if (!Object.is(actual, expected)) {
      fail(withMsg(`expected ${show(expected)}, got ${show(actual)}`, msg), actual, expected);
    }
  },

  notEqual(actual, expected, msg) {
    if (Object.is(actual, expected)) fail(withMsg(`expected not ${show(expected)}`, msg), actual, expected);
  },

  deepEqual(actual, expected, msg) {
    if (!equalValues(actual, expected)) {
      fail(withMsg(`expected ${show(expected)}, got ${show(actual)}`, msg), actual, expected);
    }
  },

  notDeepEqual(actual, expected, msg) {
    if (equalValues(actual, expected)) fail(withMsg(`expected to differ from ${show(expected)}`, msg), actual, expected);
  },

  /** `matcher` may be a class (instanceof), a RegExp (message match), or a predicate. */
  throws(fn, matcher, msg) {
    let threw = false;
    let error;
    try {
      fn();
    } catch (e) {
      threw = true;
      error = e;
    }
    if (!threw) fail(withMsg('expected the call to throw, it returned normally', msg));

    if (typeof matcher === 'function') {
      let matched;
      try {
        matched = matcher(error);
      } catch {
        matched = false;
      }
      if (!matched) fail(withMsg(`the thrown ${show(error)} did not satisfy the predicate`, msg), error);
      return;
    }
    if (matcher instanceof RegExp) {
      if (!matcher.test(error.message)) {
        fail(withMsg(`the thrown message ${show(error.message)} does not match ${matcher}`, msg), error.message);
      }
      return;
    }
    if (matcher && typeof matcher === 'object' && typeof matcher.message === 'string') {
      // `assert.throws(fn, { message: /re/ })` style is not used; be explicit instead of guessing.
      fail('pass a predicate, a RegExp, or a constructor to assert.throws');
    }
  },

  doesNotThrow(fn, msg) {
    try {
      fn();
    } catch (error) {
      fail(withMsg(`expected no throw, got ${show(error)}`, msg), error);
    }
  },

  match(value, regexp, msg) {
    if (!regexp.test(String(value))) {
      fail(withMsg(`expected ${show(String(value))} to match ${regexp}`, msg), value, regexp);
    }
  },
};

  T.Skip = Skip;
  T.skip = skip;
  T.test = test;
  T.assert = assert;
  T.run = run;
})(globalThis);
