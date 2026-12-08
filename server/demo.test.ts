import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Demo, DEMO_MAX_PEOPLE, DEMO_MIN_PEOPLE } from './demo.ts';

const options = { joinUrl: 'https://example.test' };

test('a rehearsal of any size has distinct people and runs through to the closing scene', () => {
  for (const people of [DEMO_MIN_PEOPLE, 5, 14, 36, 48, DEMO_MAX_PEOPLE]) {
    const demo = new Demo(options);
    try {
      demo.reset(people);
      const opening = demo.game.stageState();
      assert.equal(opening.demo, true);
      assert.equal(opening.phase, 'ceremony');
      assert.equal(opening.people.length, people);
      assert.equal(new Set(opening.people.map((person) => person.name)).size, people, `${people}: names repeat`);

      let turns = 0;
      let photos = 0;
      let scene = '';
      for (let step = 0; step < 5000; step += 1) {
        const current = demo.game.stageState();
        if (current.ceremony?.person && current.ceremony.step === 'call') {
          // The ward's own assignment is never their angel in a ring of three or more.
          const ward = current.ceremony.person.id;
          const candidate = demo.game.clientState(demo.game.user(ward)).mission!.ward;
          demo.game.setGuess(ward, candidate.id);
        }
        demo.game.next();
        // As the stage does after every action; this is what starts and stops the simulated ballots.
        demo.sync();
        const stage = demo.game.stageState();
        if (stage.ceremony?.step === 'call' && stage.ceremony.index >= 0 && stage.ceremony.index < people) turns += 1;
        if (stage.ceremony?.step === 'photos') photos += 1;
        scene = stage.awards?.scene ?? '';
        if (scene === 'end') break;
      }
      assert.equal(scene, 'end', `${people}: the show never reached its end`);
      assert.equal(turns, people, `${people}: everyone is called exactly once`);
      assert.ok(photos > 0, `${people}: no photos were shown`);
      assert.ok(demo.game.stageState().awards?.winners?.paparazzi, `${people}: nobody won the photo award`);
    } finally {
      demo.close();
    }
  }
});

test('a rehearsal refuses sizes it cannot stage and keeps the one it has', () => {
  const demo = new Demo(options);
  try {
    for (const people of [0, 2, DEMO_MAX_PEOPLE + 1, 14.5, Number.NaN]) {
      assert.throws(() => demo.reset(people), RangeError, `people=${people}`);
    }
    assert.equal(demo.game.stageState().people.length, 14);
    demo.reset(24);
    demo.reset();
    assert.equal(demo.game.stageState().people.length, 24, 'starting over keeps the size');
  } finally {
    demo.close();
  }
});
