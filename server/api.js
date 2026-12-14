// api.js: the account HTTP API: sign up, log in and out, email confirmation, password reset, loadout, name,
// ratings, leaderboard, recent matches and player reports. JSON in and out under /api/.
// Protections: sessions in HttpOnly SameSite cookies, state changes only as JSON from this site's own origin,
// rate limits on everything that guesses or sends mail, uniform answers where an answer would reveal an account.
import { hashPassword, checkPassword, dummyCheck, passwordProblem, validEmail, cleanName, newToken, tokenHash, parseCookies, sessionCookie, SESSION_COOKIE, SESSION_DAYS, Limiter, verifyMail, resetMail } from './auth.js';
import { normalize as normalizeLoadout } from '../loadout.js';
import { provisional } from './glicko2.js';

export const RANKED_MODES = ['duel', 'doubles', 'standard'];
const REPORT_REASONS = ['cheating', 'abuse', 'afk', 'name', 'other'];
const MAX_BODY = 16 * 1024;

export function makeApi({ db, mailer, publicUrl, secureCookies, requireVerified, allowedOrigins = new Set(), crossSiteCookies = false, log = console.log, onAccountChange = () => { } }) {
  const lim = {
    loginIp: new Limiter(30, 10 * 60e3), loginEmail: new Limiter(8, 15 * 60e3), signupIp: new Limiter(6, 60 * 60e3),
    mailEmail: new Limiter(3, 60 * 60e3), mailIp: new Limiter(10, 60 * 60e3), resetIp: new Limiter(20, 60 * 60e3),
    writeAcct: new Limiter(60, 60e3), reportAcct: new Limiter(10, 60 * 60e3), readIp: new Limiter(240, 60e3),
  };
  const KEEP_INPUT_DAYS = +(process.env.KEEP_INPUT_DAYS || 90);
  setInterval(() => { for (const l of Object.values(lim)) l.sweep(); db.pruneSessions().catch(() => { }); db.pruneInputs(KEEP_INPUT_DAYS).catch(() => { }); }, 10 * 60e3).unref();

  const json = (res, code, obj, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }); res.end(JSON.stringify(obj)); };
  const tooMany = (res, secs) => json(res, 429, { error: `Too many tries. Wait ${secs > 90 ? Math.ceil(secs / 60) + ' minutes' : secs + ' seconds'} and try again.` }, { 'retry-after': String(secs) });
  const ipOf = req => (process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
  const isSecure = req => secureCookies || (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-proto'] === 'https');
  const linkBase = req => publicUrl || `http://${req.headers.host}`; // without PUBLIC_URL, mail only goes to the log
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { if (size - c.length <= MAX_BODY) reject(Object.assign(new Error('too large'), { code: 413 })); } else chunks.push(c); }); // past the cap: read and drop, then answer 413
      req.on('end', () => { if (size > MAX_BODY) return; try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch (e) { reject(Object.assign(new Error('bad json'), { code: 400 })); } });
      req.on('error', reject);
    });
  }
  // cross-site request forgery: a state change must be JSON (a plain form cannot send it) and, when the browser
  // says where it comes from, come from this site
  function sameOrigin(req) {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return false;
    const origin = req.headers.origin; if (!origin) return true;
    if (allowedOrigins.has(origin)) return true;
    try { const o = new URL(origin); return o.host === req.headers.host || (publicUrl && o.host === new URL(publicUrl).host); } catch (e) { return false; }
  }
  async function accountOf(req) {
    const t = parseCookies(req.headers.cookie)[SESSION_COOKIE]; if (!t || t.length > 100) return null;
    return db.sessionAccount(tokenHash(t));
  }
  async function startSession(res, req, account, status, body) {
    const t = newToken(); await db.createSession(tokenHash(t), account.id, SESSION_DAYS);
    json(res, status, body, { 'set-cookie': sessionCookie(t, { secure: isSecure(req), crossSite: crossSiteCookies }) });
  }
  const publicAccount = a => ({ id: Number(a.id), name: a.name, email: a.email, verified: a.verified, design: a.design, loadout: normalizeLoadout(a.loadout), canRank: !requireVerified || a.verified });
  async function sendVerify(req, a) {
    const t = newToken(); await db.createEmailToken(tokenHash(t), a.id, 'verify', 48 * 60);
    return mailer.send(a.email, ...verifyMail(a.name, `${linkBase(req)}/api/verify?token=${t}`));
  }
  async function me(a) {
    const ratings = {}; for (const r of await db.ratingsOf(a.id)) ratings[r.mode] = { rating: Math.round(r.rating), rd: Math.round(r.rd), games: r.games, wins: r.wins, provisional: provisional(r) };
    const recent = (await db.recentMatches(a.id, 10)).map(m => ({ id: Number(m.id), mode: m.mode, score: m.score, won: !!m.winner && (m.players.find(p => p.account === Number(a.id)) || {}).team === m.winner, ended: m.ended_at, change: m.rating_after == null ? null : Math.round(m.rating_after) - Math.round(m.rating_before) }));
    return { account: publicAccount(a), ratings, recent };
  }

  const routes = {
    'POST /api/signup': async (req, res, b) => {
      const ip = ipOf(req), wait = lim.signupIp.peek(ip); if (wait) return tooMany(res, wait);
      const email = String(b.email || '').trim(), name = cleanName(b.name);
      if (!validEmail(email)) return json(res, 400, { error: 'Enter a valid email address.', field: 'email' });
      if (name.length < 2) return json(res, 400, { error: 'Pick a name of 2 to 20 letters or digits.', field: 'name' });
      const problem = passwordProblem(b.password, email); if (problem) return json(res, 400, { error: problem, field: 'password' });
      lim.signupIp.take(ip); // counted once the request is well-formed: the expensive part starts here
      const a = await db.createAccount(email, name, await hashPassword(b.password));
      if (!a) return json(res, 409, { error: 'That email already has an account. Log in, or reset the password.', field: 'email' });
      sendVerify(req, a).catch(e => log('verify mail failed: ' + e.message));
      log(`account ${a.id} created`);
      return startSession(res, req, a, 201, await me(a));
    },
    'POST /api/login': async (req, res, b) => {
      const ip = ipOf(req), email = String(b.email || '').trim().toLowerCase();
      let wait = lim.loginIp.take(ip) || lim.loginEmail.peek(email); if (wait) return tooMany(res, wait);
      const a = validEmail(email) ? await db.accountByEmail(email) : null;
      const ok = a ? await checkPassword(b.password, a.pass_hash) : (await dummyCheck(b.password), false);
      if (!ok || a.banned) { lim.loginEmail.take(email); return json(res, 401, { error: a && a.banned && ok ? 'This account is suspended.' : 'Wrong email or password.' }); }
      lim.loginEmail.clear(email);
      return startSession(res, req, a, 200, await me(a));
    },
    'POST /api/logout': async (req, res) => {
      const t = parseCookies(req.headers.cookie)[SESSION_COOKIE]; if (t) await db.deleteSession(tokenHash(t));
      json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', { secure: isSecure(req), maxAge: 0, crossSite: crossSiteCookies }) });
    },
    'GET /api/me': async (req, res, b, a) => json(res, 200, a ? await me(a) : { account: null, accounts: true, requireVerified }),
    'POST /api/verify/resend': async (req, res, b, a) => {
      if (!a) return json(res, 401, { error: 'Log in first.' }); if (a.verified) return json(res, 200, { ok: true });
      const wait = lim.mailEmail.take('v' + a.id); if (wait) return tooMany(res, wait);
      await sendVerify(req, a); json(res, 200, { ok: true });
    },
    'GET /api/verify': async (req, res, b, a, url) => {
      const t = url.searchParams.get('token') || '', row = t.length <= 100 ? await db.useEmailToken(tokenHash(t), 'verify') : null;
      if (row) { await db.setVerified(row.account_id); onAccountChange(Number(row.account_id)); }
      res.writeHead(302, { location: row ? '/?verified=1#drive' : '/?verified=0#drive', 'cache-control': 'no-store' }); res.end();
    },
    'POST /api/reset/request': async (req, res, b) => {
      const ip = ipOf(req), email = String(b.email || '').trim().toLowerCase();
      let wait = lim.mailIp.take(ip); if (wait) return tooMany(res, wait);
      // the same answer whether or not the email has an account
      if (validEmail(email) && !lim.mailEmail.take('r' + email)) {
        const a = await db.accountByEmail(email);
        if (a && !a.banned) { const t = newToken(); await db.createEmailToken(tokenHash(t), a.id, 'reset', 30); mailer.send(a.email, ...resetMail(a.name, `${linkBase(req)}/#reset=${t}`)).catch(e => log('reset mail failed: ' + e.message)); }
      }
      json(res, 200, { ok: true, message: 'If that email has an account, a reset link is on its way.' });
    },
    'POST /api/reset': async (req, res, b) => {
      const wait = lim.resetIp.take(ipOf(req)); if (wait) return tooMany(res, wait);
      const t = String(b.token || ''); if (!t || t.length > 100) return json(res, 400, { error: 'That reset link is not valid.' });
      const problem = passwordProblem(b.password); if (problem) return json(res, 400, { error: problem, field: 'password' }); // checked before the one-time link is used up
      const row = await db.useEmailToken(tokenHash(t), 'reset'); if (!row) return json(res, 400, { error: 'That reset link has expired or was already used. Ask for a new one.' });
      const a = await db.accountById(row.account_id);
      await db.setPassword(a.id, await hashPassword(b.password));
      await db.deleteSessionsOf(a.id); // every other device is logged out
      if (!a.verified) await db.setVerified(a.id); // the reset link proved they own the address
      return startSession(res, req, await db.accountById(a.id), 200, await me(await db.accountById(a.id)));
    },
    'PUT /api/loadout': async (req, res, b, a) => {
      if (!a) return json(res, 401, { error: 'Log in first.' }); const wait = lim.writeAcct.take(a.id); if (wait) return tooMany(res, wait);
      const design = Number.isInteger(b.design) && b.design >= 0 && b.design < 4 ? b.design : a.design, loadout = normalizeLoadout(b.loadout);
      await db.setLoadout(a.id, design, loadout); onAccountChange(Number(a.id));
      json(res, 200, { design, loadout });
    },
    'POST /api/name': async (req, res, b, a) => {
      if (!a) return json(res, 401, { error: 'Log in first.' }); const wait = lim.writeAcct.take(a.id); if (wait) return tooMany(res, wait);
      const name = cleanName(b.name); if (name.length < 2) return json(res, 400, { error: 'Pick a name of 2 to 20 letters or digits.' });
      await db.setName(a.id, name); onAccountChange(Number(a.id)); json(res, 200, { name });
    },
    'GET /api/account/export': async (req, res, b, a) => {
      if (!a) return json(res, 401, { error: 'Log in first.' }); const wait = lim.writeAcct.take(a.id); if (wait) return tooMany(res, wait);
      json(res, 200, await db.exportAccount(a.id), { 'content-disposition': 'attachment; filename="car-soccer-my-data.json"' });
    },
    'POST /api/account/delete': async (req, res, b, a) => {
      if (!a) return json(res, 401, { error: 'Log in first.' });
      const wait = lim.loginEmail.peek(String(a.email).toLowerCase()); if (wait) return tooMany(res, wait);
      if (!(await checkPassword(b.password, a.pass_hash))) { lim.loginEmail.take(String(a.email).toLowerCase()); return json(res, 401, { error: 'Wrong password.' }); }
      await db.deleteAccount(a.id); onAccountChange(Number(a.id)); log(`account ${a.id} deleted at its owner's request`);
      json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', { secure: isSecure(req), maxAge: 0, crossSite: crossSiteCookies }) });
    },
    'GET /api/leaderboard': async (req, res, b, a, url) => {
      const wait = lim.readIp.take(ipOf(req)); if (wait) return tooMany(res, wait);
      const mode = url.searchParams.get('mode'); if (!RANKED_MODES.includes(mode)) return json(res, 400, { error: 'Unknown mode.' });
      const rows = await db.leaderboard(mode, 50, 110);
      json(res, 200, { mode, players: rows.map((r, i) => ({ rank: i + 1, name: r.name, rating: Math.round(r.rating), games: r.games, wins: r.wins })) });
    },
    'POST /api/report': async (req, res, b, a) => {
      if (!a) return json(res, 401, { error: 'Log in first.' }); const wait = lim.reportAcct.take(a.id); if (wait) return tooMany(res, wait);
      const matchId = Number(b.match), seat = Number(b.seat), reason = String(b.reason || '');
      if (!Number.isSafeInteger(matchId) || matchId <= 0 || !Number.isInteger(seat) || !REPORT_REASONS.includes(reason)) return json(res, 400, { error: 'Pick a player and a reason.' });
      const m = await db.matchById(matchId);
      // only someone who played in the match can report, and only another account that played in it
      if (!m || !m.players.some(p => p.account === Number(a.id))) return json(res, 404, { error: 'Match not found.' });
      const target = m.players.find(p => p.seat === seat); if (!target || target.account === Number(a.id)) return json(res, 400, { error: 'Pick another player from that match.' });
      const r = await db.createReport(matchId, a.id, target.account, reason, String(b.note || '').slice(0, 300));
      json(res, 200, { ok: true, duplicate: !r });
    },
  };

  return {
    accountOf, publicAccount, me,
    async handle(req, res, url) {
      const key = `${req.method} ${url.pathname}`, route = routes[key];
      if (!route) return false;
      try {
        let body = {};
        if (req.method !== 'GET') { if (!sameOrigin(req)) return json(res, 403, { error: 'Requests must come from the game page.' }), true; body = await readBody(req); }
        await route(req, res, body, await accountOf(req), url);
      } catch (e) {
        if (e.code === 413) { json(res, 413, { error: 'Request too large.' }, { connection: 'close' }); res.on('finish', () => req.destroy()); }
        else if (e.code === 400) json(res, 400, { error: 'Bad request.' });
        else { log('api error on ' + key + ': ' + (e.stack || e.message)); if (!res.headersSent) json(res, 500, { error: 'Something went wrong. Try again.' }); }
      }
      return true;
    },
  };
}
