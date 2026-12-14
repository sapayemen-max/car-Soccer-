// loadout.js: a player's cosmetic choices for their car, shared by the page and the server. Everything here is
// cosmetic; nothing changes handling. The server stores loadouts and checks every one it receives with normalize(),
// so a hand-made request can only ever pick from these lists.

// team paint shades: each team keeps its own hue family so blue and orange are always told apart at a glance
export const PAINTS = {
  blue: ['#1d5bff', '#0f3fd6', '#2f7bff', '#3a49c9', '#1aa0ff', '#2537a8', '#4a6dff', '#0a6ccc'],
  orange: ['#ff6a10', '#ff4a1c', '#ff8a1f', '#e8550c', '#ff5d3a', '#d94b00', '#ffa030', '#f2701a'],
};
// accent, caliper and boost colors; index -1 means "the team's own"
export const COLORS = ['#ffffff', '#c9ced6', '#16181d', '#ffd23a', '#3ad16b', '#22d3ee', '#a855f7', '#ff3b6b', '#ff8a1f', '#5b8cff'];
export const COLOR_NAMES = ['White', 'Silver', 'Black', 'Gold', 'Green', 'Cyan', 'Purple', 'Pink', 'Orange', 'Blue'];
export const RIMS = {
  stock: null,
  black: { color: '#15161a', rough: 0.35, lip: '#2a2c31' },
  gold: { color: '#c9a23a', rough: 0.22, lip: '#e8cc78' },
  gunmetal: { color: '#3d434c', rough: 0.25, lip: '#8a9099' },
  bronze: { color: '#8a5a2b', rough: 0.3, lip: '#c08a52' },
  white: { color: '#e9ebee', rough: 0.3, lip: '#ffffff' },
};
export const RIM_NAMES = { stock: 'Stock', black: 'Satin black', gold: 'Gold', gunmetal: 'Gunmetal', bronze: 'Bronze', white: 'White' };

export const DEFAULT_LOADOUT = Object.freeze({ paint: 0, accent: -1, caliper: -1, boost: -1, rim: 'stock', number: -1 });

const int = (v, lo, hi, d) => Number.isInteger(v) && v >= lo && v <= hi ? v : d;
// any value in, a valid loadout out (unknown keys dropped, bad values replaced by the default)
export function normalize(l) {
  const o = l && typeof l === 'object' && !Array.isArray(l) ? l : {};
  return {
    paint: int(o.paint, 0, 7, 0),
    accent: int(o.accent, -1, COLORS.length - 1, -1),
    caliper: int(o.caliper, -1, COLORS.length - 1, -1),
    boost: int(o.boost, -1, COLORS.length - 1, -1),
    rim: typeof o.rim === 'string' && Object.prototype.hasOwnProperty.call(RIMS, o.rim) ? o.rim : 'stock',
    number: int(o.number, -1, 99, -1),
  };
}
export const sameLoadout = (a, b) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
export const loadoutKey = l => { const n = normalize(l); return `${n.paint}.${n.accent}.${n.caliper}.${n.boost}.${n.rim}.${n.number}`; };

// darker shade of a paint for the secondary panels (the factory's "deep" color)
export function deepOf(hex, f = 0.24) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const h = x => Math.round(x * f).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}
// the team colors a car is built with, for a loadout (used to color the car and its boost)
export function teamColors(base, team, l) {
  const n = normalize(l), paint = PAINTS[team][n.paint];
  return {
    ...base, paint, deep: n.paint === 0 ? base.deep : deepOf(paint),
    accent: n.accent >= 0 ? COLORS[n.accent] : base.accent,
    glow: n.boost >= 0 ? COLORS[n.boost] : base.glow,
    caliper: n.caliper >= 0 ? COLORS[n.caliper] : null,
  };
}
