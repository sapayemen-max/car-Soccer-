// glicko2.js: the Glicko-2 rating system (Mark Glickman, "Example of the Glicko-2 system", 2013), steps 1-8.
// A player is { rating, rd, vol } on the familiar scale (new players 1500 / 350 / 0.06).
export const TAU = 0.5;           // how fast volatility may change; the paper suggests 0.3 to 1.2
export const NEW_PLAYER = Object.freeze({ rating: 1500, rd: 350, vol: 0.06 });
const SCALE = 173.7178, EPS = 1e-6, RD_MAX = 350, RD_MIN = 30;

const g = phi => 1 / Math.sqrt(1 + 3 * phi * phi / (Math.PI * Math.PI));
const E = (mu, muJ, phiJ) => 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));

// one rating period: results is a list of { rating, rd, score } (score 1 win, 0.5 draw, 0 loss).
// idlePeriods: rating periods that passed without games before this one, each of which widens RD (step 6).
export function update(player, results, { tau = TAU, idlePeriods = 0 } = {}) {
  const mu = (player.rating - 1500) / SCALE; let phi = player.rd / SCALE; const sigma = player.vol;
  for (let k = 0; k < idlePeriods; k++) phi = Math.min(RD_MAX / SCALE, Math.sqrt(phi * phi + sigma * sigma));
  if (!results.length) return { rating: player.rating, rd: Math.min(RD_MAX, Math.sqrt(phi * phi + sigma * sigma) * SCALE), vol: sigma };
  // step 3-4: estimated variance and improvement
  let vInv = 0, dSum = 0;
  for (const r of results) {
    const muJ = (r.rating - 1500) / SCALE, phiJ = r.rd / SCALE, e = E(mu, muJ, phiJ), gj = g(phiJ);
    vInv += gj * gj * e * (1 - e); dSum += gj * (r.score - e);
  }
  const v = 1 / vInv, delta = v * dSum;
  // step 5: new volatility by the Illinois algorithm
  const a = Math.log(sigma * sigma), t2 = tau * tau;
  const f = x => { const ex = Math.exp(x), d = phi * phi + v + ex; return ex * (delta * delta - phi * phi - v - ex) / (2 * d * d) - (x - a) / t2; };
  let A = a, B;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else { let k = 1; while (f(a - k * tau) < 0) k++; B = a - k * tau; }
  let fA = f(A), fB = f(B);
  for (let it = 0; Math.abs(B - A) > EPS && it < 100; it++) {
    const C = A + (A - B) * fA / (fB - fA), fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;
    B = C; fB = fC;
  }
  const sigma2 = Math.exp(A / 2);
  // step 6-8: new deviation and rating
  const phiStar = Math.sqrt(phi * phi + sigma2 * sigma2);
  const phi2 = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const mu2 = mu + phi2 * phi2 * dSum;
  return { rating: 1500 + SCALE * mu2, rd: Math.max(RD_MIN, Math.min(RD_MAX, SCALE * phi2)), vol: sigma2 };
}

// team games: each player is rated as one game against the opposing team's average (rating and RD).
// teams: { blue: [{ id, rating, rd, vol }], orange: [...] }, winner: 'blue' | 'orange' | null (draw)
export function rateTeams(teams, winner, opts) {
  const avg = list => ({ rating: list.reduce((s, p) => s + p.rating, 0) / list.length, rd: Math.sqrt(list.reduce((s, p) => s + p.rd * p.rd, 0) / list.length) });
  const out = [];
  for (const [team, other] of [['blue', 'orange'], ['orange', 'blue']]) {
    const opp = avg(teams[other]), score = winner == null ? 0.5 : winner === team ? 1 : 0;
    for (const p of teams[team]) out.push({ id: p.id, team, score, before: { rating: p.rating, rd: p.rd, vol: p.vol }, after: update(p, [{ ...opp, score }], { idlePeriods: p.idlePeriods || 0, ...opts }) });
  }
  return out;
}
// win chance of a against b, for display and matchmaking
export function expected(a, b) { return E((a.rating - 1500) / SCALE, (b.rating - 1500) / SCALE, Math.sqrt(a.rd * a.rd + b.rd * b.rd) / SCALE); }
// a rating the player can show: provisional while uncertain
export const provisional = r => !r || r.rd > 110;
