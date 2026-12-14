import path from 'node:path';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { config } from './config.js';
import { authMiddleware, requireAdmin, sameOriginGuard } from './lib/auth.js';
import { errorMiddleware } from './lib/errors.js';
import { adminRouter } from './routes/admin.js';
import { auditRouter } from './routes/audit.js';
import { authRouter } from './routes/auth.js';
import { meRouter } from './routes/me.js';
import { publicRouter } from './routes/public.js';

/** Origem do servidor de tiles, para liberar na CSP (`{s}` é o subdomínio do Leaflet). */
function tileOrigin() {
  try {
    return new URL(config.tileUrl.replace('{s}', 'a')).origin.replace('//a.', '//*.');
  } catch {
    return '';
  }
}

/**
 * Monta o app Express. `deps` = { store, engine } — injetados para que os testes usem
 * o store em memória e um motor falso, sem rede.
 */
export function createApp(deps) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy !== false) app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"], // Leaflet posiciona elementos com style inline
          'img-src': ["'self'", 'data:', 'blob:', tileOrigin()].filter(Boolean),
          'connect-src': ["'self'"],
          'font-src': ["'self'", 'data:'],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          ...(config.isProd ? { 'upgrade-insecure-requests': [] } : {}),
        },
      },
      hsts: config.isProd,
    }),
  );

  if (config.corsOrigins.length) app.use('/api', cors({ origin: config.corsOrigins, credentials: true }));

  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: config.limits.global,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Limite de requisições excedido.' } },
    }),
  );

  app.use('/api', authMiddleware, sameOriginGuard);

  // Admin primeiro: autentica e só então lê um corpo de até 2 MB (os demais ficam em 256 KB).
  app.use('/api/v1/admin', requireAdmin, express.json({ limit: '2mb' }), adminRouter(deps));
  app.use(express.json({ limit: '256kb' }));

  app.use('/api/v1/auth', authRouter(deps));
  app.use('/api/v1', meRouter(deps));
  app.use('/api/v1', auditRouter(deps));
  app.use('/api/v1', publicRouter(deps));
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Rota inexistente' } }));

  // Frontend estático (saída de `npm run build` em web/).
  app.use(express.static(config.webDir, { maxAge: config.isProd ? '1h' : 0, index: 'index.html' }));
  app.get(/^\/(?!api\/).*/, (_req, res, next) => {
    res.sendFile(path.join(config.webDir, 'index.html'), (err) => err && next());
  });

  app.use(errorMiddleware());
  return app;
}
