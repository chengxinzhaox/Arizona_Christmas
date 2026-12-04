// Geometry of the ring of people on the big screen, in stage units (one hundredth of the
// screen height). Pure functions, so the layout can be checked for any team size without a browser.

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface NameSpot {
  cos: number;
  sin: number;
  /** How far along the seat's direction, from the centre of the ornament, the name is anchored. */
  reach: number;
  /** Set when the name had to be shortened to fit: the widest it may be drawn. */
  max: number | null;
  /** Where the name is expected to land, measured from the centre of the ring. */
  box: Box;
}

/** The ring sits half a unit below the middle of a screen 100 units high. */
export const RING_OFFSET = 0.5;

/** Clearance between an ornament and its name. */
const NAME_GAP = 1;

/**
 * Sizes the ring for however many people there are. A crowded ring grows a little and its
 * ornaments shrink, but neighbours never touch and the wreath still shows between them.
 */
export function ringLayout(count: number): { radius: number; size: number } {
  const radius = count > 26 ? 38.5 : 36;
  const share = (2 * Math.PI * radius) / Math.max(count, 1);
  const size = Math.max(Math.min(4.4, share * 0.86), Math.min(9, share * 0.54));
  return { radius, size };
}

/** Size of the type a name is set in, for ornaments of the given size. Mirrors the stylesheet. */
export function nameFont(size: number): number {
  return Math.max(1.7, size * 0.2);
}

/** Rough width of a name in ems: Chinese characters are square, Latin letters narrower. */
export function nameEms(name: string): number {
  let ems = 0;
  for (const character of name) {
    const wide = character.codePointAt(0)! > 0x2e7f;
    ems += wide ? 1 : character === ' ' ? 0.3 : /[A-Z]/.test(character) ? 0.72 : 0.56;
    // Letter spacing, as set in the stylesheet.
    ems += 0.08;
  }
  return ems;
}

/** Direction of a seat from the centre of the ring; seat 0 is at the top, going clockwise. */
export function seatDirection(slot: number, count: number): { cos: number; sin: number } {
  const angle = ((-90 + (360 / count) * slot) * Math.PI) / 180;
  return { cos: Math.cos(angle), sin: Math.sin(angle) };
}

/**
 * The box of a name anchored `reach` along a direction, relative to its ornament. The name
 * always grows away from the ring: on the right its left edge is the anchor, on the left its
 * right edge, at the top its bottom edge, at the bottom its top edge, and smoothly in between.
 * The stylesheet positions the label by exactly this rule.
 */
export function nameBox(cos: number, sin: number, reach: number, width: number, height: number): Box {
  const left = cos * reach + (-0.5 + 0.5 * cos) * width;
  const top = sin * reach + (-0.5 + 0.5 * sin) * height;
  return { left, right: left + width, top, bottom: top + height };
}

/** Distance from a point to a box; zero when the point is inside it. */
export function distanceToBox(x: number, y: number, box: Box): number {
  return Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));
}

/** The smallest reach at which no part of the name comes closer than `clear` to the centre of its ornament. */
export function standOff(cos: number, sin: number, width: number, height: number, clear: number): number {
  let low = 0;
  let high = clear + Math.hypot(width, height);
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if (distanceToBox(0, 0, nameBox(cos, sin, middle, width, height)) < clear) low = middle;
    else high = middle;
  }
  return high;
}

/**
 * Finds a place for every name around the ring. Names are set down from the top and bottom
 * outwards, each as close to its ornament as it can be. One that would run into a name already
 * placed (a long name, or a crowded ring) steps further out until it is clear, so short names
 * stay close and tidy. Only when the screen leaves no room at all is a name shortened instead.
 */
export function placeNames(names: readonly string[], radius: number, size: number): NameSpot[] {
  const count = names.length;
  const font = nameFont(size);
  const height = font * 1.4;
  // Keep names on screen, with a little air above and below.
  const limit = 50 - RING_OFFSET - 1.1;
  const spots: NameSpot[] = new Array(count);
  const placed: Box[] = [];

  // Nearest the top and bottom first: those are the names that compete for room.
  const order = names
    .map((_, slot) => slot)
    .sort((a, b) => Math.abs(seatDirection(a, count).cos) - Math.abs(seatDirection(b, count).cos));

  for (const slot of order) {
    const { cos, sin } = seatDirection(slot, count);
    const natural = nameEms(names[slot]!) * font;
    // Above an ornament the name also clears the halo that may appear there.
    const base = size / 2 + NAME_GAP + 0.3 * size * Math.max(0, -sin);

    const at = (clear: number, width: number) => {
      const reach = standOff(cos, sin, width, height, clear);
      const local = nameBox(cos, sin, reach, width, height);
      const x = cos * radius;
      const y = sin * radius;
      return { reach, box: { left: local.left + x, right: local.right + x, top: local.top + y, bottom: local.bottom + y } };
    };
    const fits = (box: Box) =>
      box.top >= -limit &&
      box.bottom <= limit &&
      !placed.some(
        (other) =>
          box.left < other.right + 0.5 && other.left < box.right + 0.5 && box.top < other.bottom + 0.15 && other.top < box.bottom + 0.15,
      );

    // Full width first, as close as possible; step out in small moves; shorten only as a last resort.
    let chosen: { reach: number; box: Box; max: number | null } | null = null;
    for (let width = natural; width >= Math.min(natural, 3 * font) && !chosen; width -= 0.5) {
      for (let clear = base; clear <= base + 8; clear += 0.25) {
        const candidate = at(clear, width);
        if (candidate.box.top < -limit || candidate.box.bottom > limit) break;
        if (fits(candidate.box)) {
          chosen = { ...candidate, max: width < natural ? width : null };
          break;
        }
      }
    }
    // Nothing fits (far more people than the screen can name): keep it close and accept the overlap.
    chosen ??= { ...at(base, natural), max: null };
    placed.push(chosen.box);
    spots[slot] = { cos, sin, ...chosen };
  }
  return spots;
}
