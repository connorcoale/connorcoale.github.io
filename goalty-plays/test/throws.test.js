/**
 * Throws: the disc's ownership timeline is the only source of truth.
 *
 * A throw is two owned states in a row naming different players. Everything the editor shows
 * about it is derived from that — the black box in the disc's lane, the flight, and the rule
 * that a receiver stands still from the catch on. These tests pin the derivation, because the
 * editor writes nothing else.
 */

(function (global) {
  'use strict';

  const T = global.GoaltyTest;
  const { format } = global.Goalty;
  const { assert, test } = T;

  const eq = (a, b, msg) => assert.equal(a, b, msg);
  const ok = (v, msg) => assert.ok(v, msg);
  const near = (a, b, eps, msg) =>
    assert.ok(
      typeof a === 'number' && Math.abs(a - b) <= eps,
      `${msg} — expected ~${b}, got ${a}`,
    );

  /** A play with a known geometry and no motion. */
  function blank() {
    const play = format.createPlay('throws');
    play.duration = 10;
    for (const e of play.entities) e.waypoints = [];
    return play;
  }

  test('throwsIn: a hand-off across time is one throw', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [2.4, 'o2'],
    ];
    const th = format.throwsIn(play);
    eq(th.length, 1, 'one throw');
    eq(th[0].from, 'o1', 'thrower');
    eq(th[0].to, 'o2', 'receiver');
    near(th[0].t0, 0, 1e-9, 'release');
    near(th[0].t1, 2.4, 1e-9, 'catch');
  });

  test('throwsIn: a release state in between does not break the throw', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [1, null],
      [3, 'o3'],
    ];
    const th = format.throwsIn(play);
    eq(th.length, 1, 'still one throw');
    eq(th[0].from, 'o1', 'thrower');
    eq(th[0].to, 'o3', 'receiver');
    near(th[0].t1, 3, 1e-9, 'catch is the catch');
  });

  test('throwsIn: the throw starts at the release, not when the disc was picked up', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [1, 'o1'],
      [4, null],
      [5.5, 'o4'],
    ];
    const th = format.throwsIn(play);
    eq(th.length, 1, 'one throw');
    near(th[0].t0, 4, 1e-9, 'released at 4');
    near(th[0].t1, 5.5, 1e-9, 'caught at 5.5');
  });

  test('disc states are deduped by time, which is why a throw edge may never land on one', () => {
    // Two states at one time are not representable — the file keeps the last. That is why the
    // editor keeps STATE_GAP of air between a stretched edge and its neighbour's state: a
    // catch sharing a time with the next release folds away, and a throw folds away with it.
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [1, null],
      [2, 'o2'],
      [2, null],
      [3, 'o3'],
    ];
    const { play: fixed } = format.normalize(play);
    eq(fixed.disc.states.length, 4, 'the catch at 2 folded into the release at 2');
    const th = format.throwsIn(fixed);
    eq(th.length, 1, 'two throws became one');
    eq(th[0].from, 'o1', 'and it now starts at the surviving release');
    eq(th[0].to, 'o3', 'harmlessly — but o2 never caught anything');
  });

  test('throwsIn: a disc put down and picked up by the same player is not a throw', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [1.5, null],
      [4, 'o1'],
    ];
    eq(format.throwsIn(play).length, 0, 'no throw');
  });

  test('throwsIn: three players in a row are two throws', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [1, 'o2'],
      [2, 'o3'],
    ];
    const th = format.throwsIn(play);
    eq(th.length, 2, 'two throws');
    eq(th[0].from + '>' + th[0].to, 'o1>o2', 'first');
    eq(th[1].from + '>' + th[1].to, 'o2>o3', 'second');
  });

  test('caughtAt: the earliest catch is when a player stops', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [1, 'o2'],
      [3, 'o1'],
      [5, 'o2'],
    ];
    const caught = format.caughtAt(play);
    near(caught.get('o2'), 1, 1e-9, 'o2 stops at its first catch');
    near(caught.get('o1'), 3, 1e-9, 'o1 stops at its first catch');
    eq(caught.has('o3'), false, 'o3 caught nothing');
  });

  test('poseAt: a receiver in motion is caught where the throw ends', () => {
    const play = blank();
    // o2 runs 10 yards up the field over the first 4 seconds, straight line.
    play.entities.find((e) => e.id === 'o2').waypoints = [
      [0, 33, 18],
      [4, 33, 8],
    ];
    // Released at 1 s, caught at 2 s: the null state is what puts the disc in the air.
    play.disc.states = [
      [0, 'o1'],
      [1, null],
      [2, 'o2'],
    ];
    play.disc.flight = [
      [1, 27.67, 13],
      [2, 33, 13],
    ];
    const mid = format.poseAt(play, 1.5);
    near(mid.entities.find((e) => e.id === 'o2').y, 14.25, 0.02, 'running before the catch');
    near(mid.disc.x, 30.34, 0.05, 'disc is in the air, halfway');
    near(mid.disc.y, 13, 0.02, 'disc is in the air');
    eq(mid.disc.holder, null, 'nobody holds it mid-flight');
    eq(format.poseAt(play, 0.5).disc.holder, 'o1', 'still in hand before the release');
  });

  test('poseAt: after the catch the receiver stands still, and the disc is with them', () => {
    const play = blank();
    play.entities.find((e) => e.id === 'o2').waypoints = [
      [0, 33, 18],
      [4, 33, 8],
    ];
    play.disc.states = [
      [0, 'o1'],
      [2, 'o2'],
    ];
    play.disc.flight = [
      [0, 27.67, 13],
      [2, 33, 13],
    ];
    const catchPoint = format.poseAt(play, 2).entities.find((e) => e.id === 'o2');
    near(catchPoint.y, 13, 0.02, 'caught where the flight ends');
    for (const t of [2.5, 3, 4, 9.9]) {
      const later = format.poseAt(play, t);
      near(later.entities.find((e) => e.id === 'o2').y, 13, 0.02, `stands still at ${t}s`);
      eq(later.disc.holder, 'o2', `holds it at ${t}s`);
      near(later.disc.y, 13, 0.02, `disc is with them at ${t}s`);
    }
    // The thrower is not frozen: only the catcher is.
    const o1 = format.poseAt(play, 5).entities.find((e) => e.id === 'o1');
    eq(o1.id, 'o1', 'thrower still on the field');
  });

  test('poseAt: nothing is destroyed — the keys are still in the file', () => {
    const play = blank();
    const o2 = play.entities.find((e) => e.id === 'o2');
    o2.waypoints = [
      [0, 33, 18],
      [4, 33, 8],
    ];
    play.disc.states = [
      [0, 'o1'],
      [2, 'o2'],
    ];
    format.poseAt(play, 9);
    eq(o2.waypoints.length, 2, 'waypoints untouched');
    eq(o2.waypoints[1][2], 8, 'last waypoint untouched');
  });

  test('trackGroups: a throw is a black box on the disc lane, with a negative group', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [2, 'o2'],
    ];
    const groups = format.trackGroups(play);
    const throwBox = groups.find((g) => g.kind === 'throw');
    ok(throwBox, 'a throw box exists');
    eq(throwBox.runs.length, 1, 'one run');
    eq(throwBox.runs[0].id, 'disc', 'on the disc lane');
    eq(throwBox.runs[0].kind, 'throw', 'marked as a throw');
    near(throwBox.t0, 0, 1e-9, 'starts at the release');
    near(throwBox.t1, 2, 1e-9, 'ends at the catch');
    ok(throwBox.group < 0, 'never collides with a gesture group');
  });

  test('trackGroups: a throw box and a drawn gesture keep their own groups', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [2, 'o2'],
    ];
    const o1 = play.entities.find((e) => e.id === 'o1');
    o1.waypoints = [
      [1, 27.67, 20, 1],
      [3, 27.67, 14, 1],
    ];
    const groups = format.trackGroups(play);
    const gesture = groups.find((g) => g.group === 1);
    ok(gesture, 'the drawn gesture survives');
    eq(gesture.runs[0].id, 'o1', 'on the cutter lane');
    eq(format.nextGroup(play), 2, 'nextGroup ignores throw boxes');
  });

  test('normalize/serialize: a throw round-trips through the file', () => {
    const play = blank();
    play.disc.states = [
      [0, 'o1'],
      [2, 'o2'],
    ];
    play.disc.flight = [
      [0, 27.67, 13],
      [2, 33, 13],
    ];
    const back = format.parse(format.serialize(play)).play;
    eq(back.disc.states.length, 2, 'two states survive');
    eq(back.disc.states[1][1], 'o2', 'the receiver survives');
    near(format.throwsIn(back)[0].t1, 2, 1e-9, 'and so does the throw');
    eq(format.caughtAt(back).get('o2'), 2, 'the catch is still the catch');
  });
})(globalThis);
