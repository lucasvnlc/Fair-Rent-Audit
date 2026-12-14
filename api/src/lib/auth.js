import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { forbidden, unauthorized } from './errors.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// scrypt assíncrono: roda no pool de threads do libuv e não trava o event loop durante o login.
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `${salt.toString('hex')}$${hash.toString('hex')}`;
}

// Hash descartável: quando o e-mail não existe, comparamos contra ele para manter o tempo de resposta.
const DUMMY = `${'00'.repeat(16)}$${'00'.repeat(SCRYPT.keylen)}`;

export async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored || DUMMY).split('$');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return crypto.timingSafeEqual(actual, expected);
}

export const signToken = (user) =>
  jwt.sign({ sub: user.id, papel: user.papel, nome: user.nome }, config.jwtSecret, { expiresIn: config.jwtTtl });

// ------------------------------------------------------------------ cookie de sessão (httpOnly)
function ttlMs(ttl) {
  const m = /^(\d+)\s*([smhd])?$/.exec(String(ttl));
  if (!m) return 12 * 3600_000;
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3600_000, d: 86_400_000 }[m[2] || 's'];
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

const cookieOpts = () => ({ httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });

export function setAuthCookie(res, token) {
  res.cookie(config.cookieName, token, { ...cookieOpts(), maxAge: ttlMs(config.jwtTtl) });
}

export function clearAuthCookie(res) {
  res.clearCookie(config.cookieName, cookieOpts());
}

/** Identifica o usuário pelo cookie de sessão ou por `Authorization: Bearer` (clientes de API). Nunca bloqueia. */
export function authMiddleware(req, _res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : readCookie(req, config.cookieName);
  if (token) {
    try {
      const p = jwt.verify(token, config.jwtSecret);
      req.user = { id: p.sub, papel: p.papel, nome: p.nome };
      req.authVia = h.startsWith('Bearer ') ? 'bearer' : 'cookie';
    } catch {
      /* token inválido/expirado: segue anônimo; rotas protegidas respondem 401 */
    }
  }
  next();
}

/**
 * Defesa em profundidade contra CSRF: com sessão por cookie, rejeita escritas cujo `Origin` não seja
 * a própria origem (ou uma origem liberada em CORS_ORIGIN). SameSite=Lax já cobre a maioria dos casos.
 */
export function sameOriginGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.authVia !== 'cookie') return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return next(forbidden('Origem inválida'));
  }
  if (host === req.headers.host || config.corsOrigins.includes(origin)) return next();
  return next(forbidden('Origem não permitida'));
}

export const requireAuth = (req, _res, next) => (req.user ? next() : next(unauthorized()));

export const requireRole = (...papeis) => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  return papeis.includes(req.user.papel) ? next() : next(forbidden());
};

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

/** Admin por papel (login) ou por chave `X-Admin-Key` (automação/cron). */
export function requireAdmin(req, _res, next) {
  const key = req.headers['x-admin-key'];
  if ((config.adminKey && key && safeEqual(key, config.adminKey)) || req.user?.papel === 'admin') return next();
  return next(req.user ? forbidden() : unauthorized());
}
