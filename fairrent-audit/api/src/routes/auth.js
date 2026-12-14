import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { clearAuthCookie, hashPassword, requireAuth, setAuthCookie, signToken, verifyPassword } from '../lib/auth.js';
import { unauthorized, wrap } from '../lib/errors.js';
import { toUser } from '../lib/serialize.js';
import { loginSchema, parse, registerSchema } from '../lib/validate.js';

export function authRouter({ store }) {
  const r = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: config.limits.auth,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Muitas tentativas. Aguarde alguns minutos.' } },
  });

  r.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Cadastro público cria sempre conta B2C. Contas b2b/admin são promovidas por quem opera a plataforma.
  r.post('/register', limiter, wrap(async (req, res) => {
    const d = parse(registerSchema, req.body);
    const user = await store.createUser({ email: d.email, nome: d.nome, senha_hash: await hashPassword(d.senha), papel: 'b2c' });
    setAuthCookie(res, signToken(user));
    res.status(201).json({ user: toUser(user) });
  }));

  r.post('/login', limiter, wrap(async (req, res) => {
    const d = parse(loginSchema, req.body);
    const user = await store.findUserByEmail(d.email);
    const ok = await verifyPassword(d.senha, user?.senha_hash); // compara contra hash descartável se o e-mail não existe
    if (!user || !ok) throw unauthorized('E-mail ou senha incorretos');
    setAuthCookie(res, signToken(user));
    res.json({ user: toUser(user) });
  }));

  r.post('/logout', (_req, res) => {
    clearAuthCookie(res);
    res.status(204).end();
  });

  r.get('/me', requireAuth, wrap(async (req, res) => {
    const user = await store.findUserById(req.user.id);
    if (!user) throw unauthorized();
    res.json({ user: toUser(user) });
  }));

  return r;
}
