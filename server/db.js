// db.js: Postgres storage for accounts, sessions, loadouts, ratings, ranked matches and reports.
// Every query is parameterized ($1, $2...), never built from strings. Connection from DATABASE_URL.
import pg from 'pg';

const MIGRATIONS = [
  // 1: accounts, sessions, one-time email tokens
  `create table accounts (
     id bigserial primary key,
     email text not null,
     name text not null,
     pass_hash text not null,
     verified boolean not null default false,
     banned boolean not null default false,
     design smallint not null default 0,
     loadout jsonb not null default '{}'::jsonb,
     created_at timestamptz not null default now()
   );
   create unique index accounts_email on accounts (lower(email));
   create table sessions (
     token_hash bytea primary key,
     account_id bigint not null references accounts(id) on delete cascade,
     created_at timestamptz not null default now(),
     expires_at timestamptz not null
   );
   create index sessions_account on sessions (account_id);
   create table email_tokens (
     token_hash bytea primary key,
     account_id bigint not null references accounts(id) on delete cascade,
     kind text not null check (kind in ('verify', 'reset')),
     expires_at timestamptz not null,
     used boolean not null default false
   );`,
  // 2: ratings, ranked matches, rating history, reports
  `create table ratings (
     account_id bigint not null references accounts(id) on delete cascade,
     mode text not null,
     rating double precision not null default 1500,
     rd double precision not null default 350,
     vol double precision not null default 0.06,
     games integer not null default 0,
     wins integer not null default 0,
     updated_at timestamptz not null default now(),
     primary key (account_id, mode)
   );
   create index ratings_board on ratings (mode, rating desc);
   create table matches (
     id bigserial primary key,
     mode text not null,
     ranked boolean not null,
     seed bigint not null,
     minutes real not null,
     designs jsonb not null,
     players jsonb not null,
     score jsonb,
     winner text,
     inputs bytea,
     ticks integer,
     flags jsonb not null default '[]'::jsonb,
     review text not null default 'none',
     started_at timestamptz not null default now(),
     ended_at timestamptz
   );
   create table rating_changes (
     match_id bigint not null references matches(id) on delete cascade,
     account_id bigint not null references accounts(id) on delete cascade,
     mode text not null,
     rating_before double precision not null, rating_after double precision not null,
     rd_before double precision not null, rd_after double precision not null,
     result real not null,
     primary key (match_id, account_id)
   );
   create table reports (
     id bigserial primary key,
     match_id bigint not null references matches(id) on delete cascade,
     reporter_id bigint not null references accounts(id) on delete cascade,
     reported_id bigint not null references accounts(id) on delete cascade,
     reason text not null,
     note text not null default '',
     status text not null default 'open',
     created_at timestamptz not null default now(),
     unique (match_id, reporter_id, reported_id)
   );`,
];

export async function openDb(url, { log = console.log } = {}) {
  const pool = new pg.Pool({ connectionString: url, max: +(process.env.DB_POOL || 10), idleTimeoutMillis: 30000 });
  pool.on('error', e => log('database connection error: ' + e.message)); // an idle client dropping must not crash the server
  const c = await pool.connect();
  try {
    await c.query('create table if not exists schema_version (version integer not null)');
    await c.query('select pg_advisory_lock(714001)'); // two servers starting at once migrate one after the other
    const r = await c.query('select version from schema_version'); let v = r.rows.length ? r.rows[0].version : 0;
    if (!r.rows.length) await c.query('insert into schema_version values (0)');
    for (; v < MIGRATIONS.length; v++) {
      await c.query('begin'); await c.query(MIGRATIONS[v]); await c.query('update schema_version set version = $1', [v + 1]); await c.query('commit');
      log(`database: migration ${v + 1} applied`);
    }
    await c.query('select pg_advisory_unlock(714001)');
  } catch (e) { try { await c.query('rollback'); } catch (_) { } throw e; } finally { c.release(); }
  const q = (sql, params) => pool.query(sql, params);
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0] || null;
  return {
    pool, q, one, close: () => pool.end(),
    // accounts
    createAccount: (email, name, passHash) => one('insert into accounts (email, name, pass_hash) values ($1, $2, $3) on conflict do nothing returning *', [email, name, passHash]),
    accountByEmail: email => one('select * from accounts where lower(email) = lower($1)', [email]),
    accountById: id => one('select * from accounts where id = $1', [id]),
    setPassword: (id, hash) => q('update accounts set pass_hash = $2 where id = $1', [id, hash]),
    setVerified: id => q('update accounts set verified = true where id = $1', [id]),
    setLoadout: (id, design, loadout) => q('update accounts set design = $2, loadout = $3 where id = $1', [id, design, loadout]),
    setName: (id, name) => q('update accounts set name = $2 where id = $1', [id, name]),
    // sessions (only a hash of each token is stored: a leaked table does not log anyone in)
    createSession: (hash, accountId, days) => q(`insert into sessions (token_hash, account_id, expires_at) values ($1, $2, now() + ($3 || ' days')::interval)`, [hash, accountId, String(days)]),
    sessionAccount: hash => one('select a.* from sessions s join accounts a on a.id = s.account_id where s.token_hash = $1 and s.expires_at > now() and not a.banned', [hash]),
    deleteSession: hash => q('delete from sessions where token_hash = $1', [hash]),
    deleteSessionsOf: id => q('delete from sessions where account_id = $1', [id]),
    pruneSessions: () => q('delete from sessions where expires_at < now()'),
    // email tokens: single use, short-lived
    createEmailToken: (hash, accountId, kind, minutes) => q(`insert into email_tokens (token_hash, account_id, kind, expires_at) values ($1, $2, $3, now() + ($4 || ' minutes')::interval)`, [hash, accountId, kind, String(minutes)]),
    useEmailToken: (hash, kind) => one('update email_tokens set used = true where token_hash = $1 and kind = $2 and not used and expires_at > now() returning account_id', [hash, kind]),
    // ratings
    ratingsOf: id => q('select mode, rating, rd, vol, games, wins, updated_at from ratings where account_id = $1', [id]).then(r => r.rows),
    ratingRow: (id, mode) => one('select * from ratings where account_id = $1 and mode = $2', [id, mode]),
    leaderboard: (mode, limit, maxRd) => q('select a.name, r.rating, r.rd, r.games, r.wins from ratings r join accounts a on a.id = r.account_id where r.mode = $1 and r.rd <= $3 and not a.banned order by r.rating - 2 * r.rd desc limit $2', [mode, limit, maxRd]).then(r => r.rows),
    // matches
    createMatch: (m) => one('insert into matches (mode, ranked, seed, minutes, designs, players) values ($1, $2, $3, $4, $5, $6) returning id', [m.mode, m.ranked, m.seed, m.minutes, JSON.stringify(m.designs), JSON.stringify(m.players)]),
    matchById: id => one('select id, mode, ranked, seed, minutes, designs, players, score, winner, ticks, flags, review, started_at, ended_at from matches where id = $1', [id]),
    matchInputs: id => one('select inputs from matches where id = $1', [id]),
    playedIn: (matchId, accountId) => one(`select 1 from matches where id = $1 and players @> $2::jsonb`, [matchId, JSON.stringify([{ account: Number(accountId) }])]),
    recentMatches: (accountId, limit) => q(`select m.id, m.mode, m.score, m.winner, m.ended_at, m.players, c.rating_before, c.rating_after from matches m left join rating_changes c on c.match_id = m.id and c.account_id = $1 where m.players @> $2::jsonb and m.ended_at is not null order by m.id desc limit $3`, [accountId, JSON.stringify([{ account: Number(accountId) }]), limit]).then(r => r.rows),
    // a finished ranked match: score, the recorded inputs, flags, and every rating change in one transaction
    async finishMatch(id, { score, winner, inputs, ticks, flags, changes }) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query('update matches set score = $2, winner = $3, inputs = $4, ticks = $5, flags = $6, ended_at = now() where id = $1', [id, JSON.stringify(score), winner, inputs, ticks, JSON.stringify(flags)]);
        for (const ch of changes) {
          await c.query(`insert into ratings (account_id, mode, rating, rd, vol, games, wins, updated_at) values ($1, $2, $3, $4, $5, 1, $6, now())
            on conflict (account_id, mode) do update set rating = $3, rd = $4, vol = $5, games = ratings.games + 1, wins = ratings.wins + $6, updated_at = now()`, [ch.account, ch.mode, ch.after.rating, ch.after.rd, ch.after.vol, ch.result === 1 ? 1 : 0]);
          await c.query('insert into rating_changes values ($1, $2, $3, $4, $5, $6, $7, $8)', [id, ch.account, ch.mode, ch.before.rating, ch.after.rating, ch.before.rd, ch.after.rd, ch.result]);
        }
        await c.query('commit');
      } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
    },
    // reports
    createReport: (matchId, reporter, reported, reason, note) => one('insert into reports (match_id, reporter_id, reported_id, reason, note) values ($1, $2, $3, $4, $5) on conflict do nothing returning id', [matchId, reporter, reported, reason, note]),
    openReports: limit => q(`select r.id, r.match_id, r.reason, r.note, r.created_at, a.name as reported, a.id as reported_id, b.name as reporter from reports r join accounts a on a.id = r.reported_id join accounts b on b.id = r.reporter_id where r.status = 'open' order by r.id limit $1`, [limit]).then(r => r.rows),
    setReport: (id, status) => q('update reports set status = $2 where id = $1', [id, status]),
    setMatchReview: (id, review, flags) => q('update matches set review = $2, flags = $3 where id = $1', [id, review, JSON.stringify(flags)]),
    setBanned: (id, banned) => q('update accounts set banned = $2 where id = $1', [id, banned]),
    // privacy: recorded inputs are kept for review for a limited time (not for matches under review)
    pruneInputs: days => q(`update matches set inputs = null where inputs is not null and ended_at < now() - ($1 || ' days')::interval and review <> 'mismatch' and not exists (select 1 from reports r where r.match_id = matches.id and r.status = 'open')`, [String(days)]),
    // a player's own data, as JSON
    async exportAccount(id) {
      const a = await one('select id, email, name, verified, design, loadout, created_at from accounts where id = $1', [id]);
      const ratings = (await q('select mode, rating, rd, games, wins, updated_at from ratings where account_id = $1', [id])).rows;
      const matches = (await q(`select m.id, m.mode, m.score, m.winner, m.started_at, m.ended_at, c.rating_before, c.rating_after from matches m left join rating_changes c on c.match_id = m.id and c.account_id = $1 where m.players @> $2::jsonb order by m.id`, [id, JSON.stringify([{ account: Number(id) }])])).rows;
      const reportsMade = (await q('select match_id, reason, note, status, created_at from reports where reporter_id = $1', [id])).rows;
      return { account: a, ratings, matches, reportsMade };
    },
    // delete an account and everything tied to it; match records keep the score but lose the name and account
    async deleteAccount(id) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query(`update matches set players = (select jsonb_agg(case when (p->>'account')::bigint = $1 then p || '{"account": null, "name": "Deleted player"}'::jsonb else p end) from jsonb_array_elements(players) p) where players @> $2::jsonb`, [id, JSON.stringify([{ account: Number(id) }])]);
        await c.query('delete from accounts where id = $1', [id]); // sessions, tokens, ratings, rating history and reports go with it
        await c.query('commit');
      } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
    },
  };
}
