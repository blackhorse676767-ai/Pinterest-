import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, rootDb } from './db.ts';

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const MEDIA_SECRET = crypto
  .createHmac('sha256', SESSION_SECRET)
  .update('bloomcraft-media-signing-v1')
  .digest('hex');
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MEDIA_TTL_MS = 12 * 60 * 60 * 1000;

export interface AuthBootstrapStatus {
  configured: boolean;
  source: 'env' | 'claimed' | 'unclaimed';
}

export function isEnvPasswordConfigured(): boolean {
  return Boolean(process.env.ADMIN_PASSWORD?.trim());
}

export function getAuthBootstrapStatus(): AuthBootstrapStatus {
  if (isEnvPasswordConfigured()) {
    return { configured: true, source: 'env' };
  }
  const row = rootDb.prepare(`SELECT password_hash FROM admin_auth WHERE id = 1`).get() as
    | { password_hash: string | null }
    | undefined;
  if (row?.password_hash) {
    return { configured: true, source: 'claimed' };
  }
  return { configured: false, source: 'unclaimed' };
}

function hashPasswordWithSalt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString('hex');
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function claimInitialOwnerPassword(password: string): string {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters long.');
  }

  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = hashPasswordWithSalt(password, saltHex);

  const claimTx = rootDb.transaction(() => {
    if (isEnvPasswordConfigured()) {
      throw new Error('Owner password is already managed via server environment configuration.');
    }
    const existing = rootDb.prepare(`SELECT password_hash FROM admin_auth WHERE id = 1`).get() as
      | { password_hash: string | null }
      | undefined;
    if (existing?.password_hash) {
      throw new Error('Owner password has already been claimed. Please sign in.');
    }
    rootDb.prepare(
      `INSERT INTO admin_auth (id, password_hash, password_salt, updated_at)
       VALUES (1, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         password_hash = excluded.password_hash,
         password_salt = excluded.password_salt,
         updated_at = datetime('now')`
    ).run(hashHex, saltHex);
  });

  claimTx();
  return issueOwnerSessionToken();
}

export function verifyOwnerLogin(password: string): string {
  if (typeof password !== 'string' || !password) {
    throw new Error('Password is required.');
  }

  const envPass = process.env.ADMIN_PASSWORD?.trim();
  if (envPass) {
    if (!timingSafeStringEqual(password, envPass)) {
      throw new Error('Invalid owner password.');
    }
    return issueOwnerSessionToken();
  }

  const row = rootDb.prepare(`SELECT password_hash, password_salt FROM admin_auth WHERE id = 1`).get() as
    | { password_hash: string | null; password_salt: string | null }
    | undefined;

  if (!row?.password_hash || !row.password_salt) {
    throw new Error('Owner password has not been set up yet.');
  }

  const candidateHex = hashPasswordWithSalt(password, row.password_salt);
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(row.password_hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Invalid owner password.');
  }

  return issueOwnerSessionToken();
}

export function issueOwnerSessionToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'owner',
      iat: Date.now(),
      exp: Date.now() + SESSION_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyOwnerSessionToken(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;

  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payload || !sig) return false;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    return parsed.sub === 'owner' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export function requireOwnerAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!verifyOwnerSessionToken(token)) {
    res.status(401).json({ error: 'Authentication required. Please sign in as the studio owner.' });
    return;
  }
  next();
}

export function getEffectiveCronKey(): string {
  const envCron = process.env.CRON_SECRET?.trim();
  if (envCron) return envCron;

  const row = db.prepare(`SELECT cron_key FROM automation_settings WHERE id = 1`).get() as
    | { cron_key: string | null }
    | undefined;
  if (row?.cron_key) {
    return row.cron_key;
  }
  const generated = crypto.randomBytes(18).toString('hex');
  db.prepare(`UPDATE automation_settings SET cron_key = ? WHERE id = 1`).run(generated);
  return generated;
}

export function isValidCronRequest(req: Request): boolean {
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (bearerToken && verifyOwnerSessionToken(bearerToken)) {
    return true;
  }

  const providedKey =
    (typeof req.query.key === 'string' ? req.query.key.trim() : '') ||
    (typeof req.headers['x-cron-key'] === 'string' ? req.headers['x-cron-key'].trim() : '');
  if (!providedKey) return false;

  const expectedKey = getEffectiveCronKey();
  return timingSafeStringEqual(providedKey, expectedKey);
}

export function signMediaUrl(pathname: string): string {
  if (!pathname.startsWith('/media/')) return pathname;
  const basePath = pathname.split('?')[0];
  const exp = Date.now() + MEDIA_TTL_MS;
  const sig = crypto.createHmac('sha256', MEDIA_SECRET).update(`${basePath}:${exp}`).digest('base64url');
  return `${basePath}?mt=${exp}.${sig}`;
}

export function verifyMediaAccess(req: Request, basePath: string): boolean {
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (bearerToken && verifyOwnerSessionToken(bearerToken)) {
    return true;
  }

  const mt = typeof req.query.mt === 'string' ? req.query.mt : '';
  const dotIdx = mt.indexOf('.');
  if (dotIdx <= 0) return false;

  const expStr = mt.slice(0, dotIdx);
  const sig = mt.slice(dotIdx + 1);
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;

  const expectedSig = crypto.createHmac('sha256', MEDIA_SECRET).update(`${basePath}:${exp}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
