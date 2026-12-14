// auth.js: passwords, sessions, rate limits and account email (verification and password reset).
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

// ---- passwords: scrypt (N=2^15, r=8, p=1, 64-byte key) with a 16-byte random salt per password ----
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scryptAsync = (pw, salt, o) => new Promise((res, rej) => scrypt(pw, salt, 64, o, (e, k) => e ? rej(e) : res(k)));
export async function hashPassword(pw) {
  const salt = randomBytes(16), key = await scryptAsync(String(pw).normalize('NFKC'), salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
export async function checkPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') { await scryptAsync('x', 'dummy-salt-value', SCRYPT); return false; }
  const [, N, r, p, salt, key] = parts, want = Buffer.from(key, 'base64');
  const got = await scryptAsync(String(pw).normalize('NFKC'), Buffer.from(salt, 'base64'), { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  return got.length === want.length && timingSafeEqual(got, want);
}
// a hash of nothing, checked when an email is unknown so a login takes as long whether or not the account exists
let DUMMY = null; export async function dummyCheck(pw) { DUMMY ||= await hashPassword('not-a-real-password-' + randomBytes(8).toString('hex')); await checkPassword(pw, DUMMY); }

const COMMON = new Set(['password', 'password1', 'password123', '1234567890', '12345678910', 'qwertyuiop', 'iloveyou12', 'letmein123', 'football12', 'rocketleague', 'carsoccer1', 'qwerty1234', 'abcdefghij', '0123456789', 'passwordpassword', 'welcome123', 'admin12345']);
export function passwordProblem(pw, email) {
  if (typeof pw !== 'string') return 'Enter a password.';
  if (pw.length < 10) return 'Use at least 10 characters.';
  if (pw.length > 200) return 'Use at most 200 characters.';
  const low = pw.toLowerCase();
  if (COMMON.has(low) || /^(.)\1+$/.test(pw)) return 'That password is too common. Pick another.';
  if (email && low.includes(String(email).split('@')[0].toLowerCase()) && String(email).split('@')[0].length >= 4) return "Don't use your email name in the password.";
  return null;
}
export const validEmail = e => typeof e === 'string' && e.length <= 254 && /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[A-Za-z]{2,}$/.test(e);
export const cleanName = s => String(s || '').replace(/[^\p{L}\p{N} _.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);

// ---- tokens: 32 random bytes to the client, only a SHA-256 hash in the database ----
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = t => createHash('sha256').update(String(t)).digest();

// ---- cookies ----
export const SESSION_COOKIE = 'cs_session', SESSION_DAYS = 30;
export function parseCookies(header) {
  const out = {}; for (const part of String(header || '').split(';')) { const i = part.indexOf('='); if (i > 0) { const k = part.slice(0, i).trim(); if (!(k in out)) { try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { } } } }
  return out;
}
// crossSite: for the phone app, whose page lives on another origin (needs HTTPS: SameSite=None cookies must be Secure)
export function sessionCookie(token, { secure, maxAge = SESSION_DAYS * 86400, crossSite = false }) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=${crossSite ? 'None' : 'Lax'}; Max-Age=${maxAge}${secure || crossSite ? '; Secure' : ''}`;
}

// ---- rate limits: a sliding window of timestamps per key, in memory (one server process) ----
export class Limiter {
  constructor(max, windowMs) { this.max = max; this.win = windowMs; this.hits = new Map(); }
  // returns 0 when allowed (and counts the hit), else the seconds until the next try is allowed
  take(key) {
    const now = Date.now(), list = (this.hits.get(key) || []).filter(t => now - t < this.win);
    if (list.length >= this.max) { this.hits.set(key, list); return Math.ceil((this.win - (now - list[0])) / 1000); }
    list.push(now); this.hits.set(key, list); return 0;
  }
  peek(key) { const now = Date.now(), list = (this.hits.get(key) || []).filter(t => now - t < this.win); return list.length >= this.max ? Math.ceil((this.win - (now - list[0])) / 1000) : 0; }
  clear(key) { this.hits.delete(key); }
  sweep() { const now = Date.now(); for (const [k, l] of this.hits) if (!l.some(t => now - t < this.win)) this.hits.delete(k); }
}

// ---- mail: Resend's HTTP API when RESEND_API_KEY and MAIL_FROM are set; otherwise the link goes to the server log ----
export function makeMailer({ apiKey = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM, log = console.log } = {}) {
  const live = !!(apiKey && from);
  return {
    live,
    async send(to, subject, text, html) {
      if (!live) { log(`[mail to ${to}] ${subject}\n${text}`); return true; }
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text, html }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) { log(`mail to ${to} failed: HTTP ${r.status}`); return false; }
      return true;
    },
  };
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function verifyMail(name, link) {
  return ['Confirm your Car Soccer email', `Hi ${name},\n\nConfirm your email to play ranked:\n${link}\n\nThe link works for 48 hours. If you didn't sign up, ignore this email.`,
    `<p>Hi ${esc(name)},</p><p>Confirm your email to play ranked:</p><p><a href="${esc(link)}">Confirm my email</a></p><p>The link works for 48 hours. If you didn't sign up, ignore this email.</p>`];
}
export function resetMail(name, link) {
  return ['Reset your Car Soccer password', `Hi ${name},\n\nSet a new password here:\n${link}\n\nThe link works for 30 minutes and only once. If you didn't ask for this, ignore this email; your password stays the same.`,
    `<p>Hi ${esc(name)},</p><p><a href="${esc(link)}">Set a new password</a></p><p>The link works for 30 minutes and only once. If you didn't ask for this, ignore this email; your password stays the same.</p>`];
}
