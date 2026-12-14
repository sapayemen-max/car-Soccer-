// tools/review.mjs: moderation from the command line (it talks to the database directly; there is no web admin page).
//   node tools/review.mjs reports                 open player reports
//   node tools/review.mjs match <id>              re-simulate a ranked match from its inputs, check the stored result,
//                                                 and show each seat's input activity
//   node tools/review.mjs verify [n]              re-simulate the last n ranked matches (default 20)
//   node tools/review.mjs close <reportId> [status]   mark a report handled (status: closed, upheld, dismissed)
//   node tools/review.mjs ban <accountId> | unban <accountId>
// Needs DATABASE_URL.
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseArenaGLB } from '../sim.js';
import { decodeInput } from '../net.js';
import { resimulate } from '../server/room.js';
import { openDb } from '../server/db.js';

const [cmd, arg, arg2] = process.argv.slice(2);
if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL.'); process.exit(2); }
const db = await openDb(process.env.DATABASE_URL, { log: () => { } });
let arena = null;
async function loadArena() { if (arena) return arena; await RAPIER.init(); const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); return (arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength))); }

// per seat: how often the controls change, how much boost and jump, and the longest stretch without any change
function activity(inputs, seats) {
  const n = seats, ticks = Math.floor(inputs.length / (6 * n)), v = new DataView(inputs.buffer, inputs.byteOffset, inputs.byteLength);
  return Array.from({ length: n }, (_, i) => {
    let changes = 0, boost = 0, jump = 0, still = 0, longest = 0, prev = '';
    for (let t = 0; t < ticks; t++) {
      const inp = decodeInput(v, (t * n + i) * 6), k = JSON.stringify(inp);
      if (k !== prev) { changes++; longest = Math.max(longest, still); still = 0; } else still++;
      prev = k; if (inp.boost) boost++; if (inp.jump) jump++;
    }
    longest = Math.max(longest, still);
    return { changesPerSec: +(changes / (ticks / 120)).toFixed(1), boostPct: Math.round(100 * boost / ticks), jumpPct: Math.round(100 * jump / ticks), longestIdleSec: +(longest / 120).toFixed(1) };
  });
}

async function verify(id, verbose) {
  const m = await db.matchById(id); if (!m || !m.ranked) { console.log(`match ${id}: not a ranked match`); return null; }
  const row = await db.matchInputs(id); if (!row || !row.inputs) { console.log(`match ${id}: no recorded inputs`); return null; }
  const inputs = gunzipSync(row.inputs);
  const out = resimulate(RAPIER, await loadArena(), { mode: m.mode, seed: Number(m.seed), minutes: m.minutes, designs: m.designs, inputs });
  const ok = out.score.blue === m.score.blue && out.score.orange === m.score.orange && out.checksum === m.score.checksum;
  const flags = [...(m.flags || []).filter(f => f.type !== 'resim-mismatch'), ...(ok ? [] : [{ type: 'resim-mismatch', stored: m.score, resim: { ...out.score, checksum: out.checksum } }])];
  await db.setMatchReview(id, ok ? 'verified' : 'mismatch', flags);
  console.log(`match ${id} (${m.mode}, ${m.ended_at ? new Date(m.ended_at).toISOString().slice(0, 16) : 'unfinished'}): stored ${m.score.blue}-${m.score.orange}, re-simulated ${out.score.blue}-${out.score.orange} over ${out.ticks} ticks; state fingerprint ${out.checksum === m.score.checksum ? 'matches' : 'DIFFERS'} -> ${ok ? 'verified' : 'MISMATCH'}`);
  if (verbose) {
    const act = activity(inputs, m.designs.length);
    for (const p of m.players) console.log(`  seat ${p.seat} ${p.team.padEnd(6)} ${String(p.name || 'bot').padEnd(20)} account ${p.account ?? '-'}: ${JSON.stringify(act[p.seat])}`);
    if ((m.flags || []).length) console.log('  flags:', JSON.stringify(m.flags));
  }
  return ok;
}

try {
  if (cmd === 'reports') {
    const rows = await db.openReports(100);
    if (!rows.length) console.log('No open reports.');
    for (const r of rows) console.log(`#${r.id} match ${r.match_id}: ${r.reporter} reported ${r.reported} (account ${r.reported_id}) for ${r.reason}${r.note ? ': ' + JSON.stringify(r.note) : ''} at ${new Date(r.created_at).toISOString().slice(0, 16)}`);
  } else if (cmd === 'match' && arg) await verify(Number(arg), true);
  else if (cmd === 'verify') {
    const ids = (await db.q('select id from matches where ranked and ended_at is not null order by id desc limit $1', [Number(arg) || 20])).rows.map(r => Number(r.id));
    let good = 0; for (const id of ids) if (await verify(id, false)) good++;
    console.log(`${good} of ${ids.length} matches verified`);
  } else if (cmd === 'close' && arg) { await db.setReport(Number(arg), ['closed', 'upheld', 'dismissed'].includes(arg2) ? arg2 : 'closed'); console.log('report updated'); }
  else if ((cmd === 'ban' || cmd === 'unban') && arg) { await db.setBanned(Number(arg), cmd === 'ban'); if (cmd === 'ban') await db.deleteSessionsOf(Number(arg)); console.log(`account ${arg} ${cmd === 'ban' ? 'suspended and logged out' : 'restored'}`); }
  else console.log('Commands: reports | match <id> | verify [n] | close <reportId> [status] | ban <accountId> | unban <accountId>');
} finally { await db.close(); }
