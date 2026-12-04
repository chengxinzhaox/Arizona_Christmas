import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  distanceToBox,
  nameEms,
  nameFont,
  placeNames,
  ringLayout,
  RING_OFFSET,
  seatDirection,
  standOff,
  type Box,
} from '../shared/ring-layout.ts';
import { seededRandomInt } from './random.ts';

// A 16:9 screen is 100 units high and about 177.8 wide; positions are measured from the ring's centre.
const HALF_WIDTH = 88.8;
const TOP = -(50 - RING_OFFSET);
const BOTTOM = 50 + RING_OFFSET;

const SURNAMES = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜';
const GIVEN = '一知夏予安星野慕白清嘉南乔亦舟晚晴书禾朗宁景行时雨川可至露冬棠明青月松山海';
const LATIN = ['Olivia Chen', 'Alexander Wu', 'Max', 'Charlotte Li', 'Ben Zhao', 'Isabella Wang'];

/** A team the way real ones look: mostly two- and three-character names, a few longer ones. */
function team(count: number, seed: number, latinShare: number): string[] {
  const random = seededRandomInt(seed);
  return Array.from({ length: count }, () => {
    if (random(100) < latinShare) return LATIN[random(LATIN.length)]!;
    const length = [2, 3, 3, 3, 3, 4][random(6)]!;
    let name = SURNAMES[random(SURNAMES.length)]!;
    while (name.length < length) name += GIVEN[random(GIVEN.length)]!;
    return name;
  });
}

const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function check(names: string[], label: string) {
  const count = names.length;
  const { radius, size } = ringLayout(count);
  const font = nameFont(size);
  const spots = placeNames(names, radius, size);
  const seats = names.map((_, slot) => {
    const { cos, sin } = seatDirection(slot, count);
    return { x: cos * radius, y: sin * radius };
  });

  // Ornaments: big enough to recognise a face from the back of the room, and never touching.
  assert.ok(size >= 3.4, `${label}: ornaments are ${size.toFixed(2)} units`);
  if (count > 1) {
    const neighbours = Math.hypot(seats[0]!.x - seats[1]!.x, seats[0]!.y - seats[1]!.y);
    assert.ok(neighbours >= size + 0.25, `${label}: neighbouring ornaments touch (${neighbours.toFixed(2)} apart, ${size.toFixed(2)} wide)`);
  }
  assert.ok(font >= 1.7, `${label}: names are set too small`);

  let steppedOut = 0;
  let shortened = 0;
  spots.forEach((spot, slot) => {
    const { box } = spot;
    // On screen.
    assert.ok(box.top >= TOP + 0.5 && box.bottom <= BOTTOM - 0.5, `${label}: "${names[slot]}" leaves the screen vertically`);
    assert.ok(box.left >= -HALF_WIDTH + 1 && box.right <= HALF_WIDTH - 1, `${label}: "${names[slot]}" leaves the screen sideways`);
    // Clear of every ornament: a full unit from its own, whichever way it faces, and never over a neighbour's.
    seats.forEach((seat, other) => {
      const clearance = distanceToBox(seat.x, seat.y, box) - size / 2;
      assert.ok(
        clearance >= (other === slot ? 0.99 : 0.1),
        `${label}: "${names[slot]}" is ${clearance.toFixed(2)} from the ornament of "${names[other]}"`,
      );
    });
    // Clear of every other name.
    for (let other = slot + 1; other < count; other += 1) {
      assert.ok(!overlap(box, spots[other]!.box), `${label}: "${names[slot]}" and "${names[other]}" overlap`);
    }
    if (spot.max !== null) {
      shortened += 1;
      assert.ok(spot.max >= 3 * font - 0.5, `${label}: "${names[slot]}" is cut down to almost nothing`);
    }
    const width = spot.max ?? nameEms(names[slot]!) * font;
    const closest = standOff(spot.cos, spot.sin, width, font * 1.4, size / 2 + 1 + 0.3 * size * Math.max(0, -spot.sin));
    if (spot.reach > closest + 0.05) steppedOut += 1;
  });
  return { size, steppedOut, shortened };
}

test('ring layout: every team from 3 to 50 people fits, with every name shown in full', () => {
  for (let count = 3; count <= 50; count += 1) {
    for (let seed = 1; seed <= 12; seed += 1) {
      const result = check(team(count, count * 100 + seed, 0), `${count} people, seed ${seed}`);
      assert.equal(result.shortened, 0, `${count} people, seed ${seed}: a Chinese name was cut short`);
    }
  }
});

test('ring layout: long English names fit too, shortened only in a very crowded ring', () => {
  let shortenedUpTo36 = 0;
  for (let count = 3; count <= 50; count += 1) {
    for (let seed = 1; seed <= 12; seed += 1) {
      const result = check(team(count, count * 977 + seed, 12), `${count} people with some English names, seed ${seed}`);
      if (count <= 36) shortenedUpTo36 += result.shortened;
    }
  }
  assert.equal(shortenedUpTo36, 0, 'up to 36 people even thirteen-letter names are shown in full');
});

test('ring layout: short names stay in a single tidy layer at 36 people', () => {
  const names = Array.from({ length: 36 }, (_, index) => `${SURNAMES[index % SURNAMES.length]}${GIVEN[index % GIVEN.length]}${GIVEN[(index * 7) % GIVEN.length]}`);
  assert.equal(check(names, '36 three-character names').steppedOut, 0);
});

test('ring layout: a name never slides over its own ornament, whichever way it faces', () => {
  for (const width of [3, 6, 14, 30]) {
    for (let degrees = 0; degrees < 360; degrees += 5) {
      const angle = (degrees * Math.PI) / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const reach = standOff(cos, sin, width, 2.4, 3.2);
      const left = cos * reach + (-0.5 + 0.5 * cos) * width;
      const top = sin * reach + (-0.5 + 0.5 * sin) * 2.4;
      const distance = distanceToBox(0, 0, { left, right: left + width, top, bottom: top + 2.4 });
      assert.ok(Math.abs(distance - 3.2) < 0.01, `width ${width} at ${degrees}°: ${distance.toFixed(3)} from the ornament`);
    }
  }
});

test('ring layout: ornaments shrink gently as the team grows', () => {
  const sizes = [6, 14, 24, 30, 36, 45, 50].map((count) => ringLayout(count).size);
  for (let index = 1; index < sizes.length; index += 1) assert.ok(sizes[index]! <= sizes[index - 1]! + 1e-9);
  assert.equal(ringLayout(6).size, 9);
  assert.equal(ringLayout(36).size, 4.4);
});
