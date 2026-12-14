import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

const env = process.env;
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

const isProd = (env.NODE_ENV || 'development') === 'production';

export const config = {
  env: env.NODE_ENV || 'development',
  isProd,
  port: num(env.PORT, 3000),
  // Sem DATABASE_URL o backend roda em modo "memória" (usa db/seed/*.json) — ótimo p/ desenvolvimento.
  databaseUrl: env.DATABASE_URL || '',
  engineUrl: (env.ENGINE_URL || 'http://localhost:8000').replace(/\/$/, ''),
  engineKey: env.ENGINE_API_KEY || '',
  engineTimeoutMs: num(env.ENGINE_TIMEOUT_MS, 20000),
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me',
  jwtTtl: env.JWT_TTL || '12h',
  adminKey: env.ADMIN_KEY || '',
  corsOrigins: (env.CORS_ORIGIN || '').split(',').map((x) => x.trim()).filter(Boolean), // vazio = mesma origem apenas
  webDir: path.resolve(env.WEB_DIR || path.join(root, 'web', 'dist')),   // saída de `npm run build` em web/
  seedDir: path.resolve(env.SEED_DIR || path.join(root, 'db', 'seed')),
  autoSeed: bool(env.AUTO_SEED, true),             // popula o Postgres vazio com db/seed
  autoAudit: bool(env.AUTO_AUDIT_ON_BOOT, true),   // audita no boot os imóveis sem análise
  auditBatchSize: num(env.AUDIT_BATCH_SIZE, 150),
  alertIntervalMin: num(env.ALERT_INTERVAL_MIN, 10),
  alertWebhookUrl: env.ALERT_WEBHOOK_URL || '',
  microRegionRadiusM: num(env.MICROREGION_RADIUS_M, 500),
  rateLimitPerMin: num(env.RATE_LIMIT_PER_MIN, 600),
  limits: {
    global: num(env.RATE_LIMIT_PER_MIN, 600),
    audit: num(env.RATE_LIMIT_AUDIT_PER_MIN, 30),    // auditar custa CPU (XGBoost + SHAP)
    auth: num(env.RATE_LIMIT_AUTH_PER_15MIN, 30),
  },
  // Atrás de proxy reverso (nginx, Traefik, load balancer) defina TRUST_PROXY=1 para o IP real do cliente.
  trustProxy: env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? false : /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY === 'true',
  cookieName: 'fr_session',
  cookieSecure: bool(env.COOKIE_SECURE, isProd),
  adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD || '',
  tileUrl: env.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileAttribution: env.TILE_ATTRIBUTION || '&copy; colaboradores do OpenStreetMap',
};

export function assertProductionConfig(cfg = config) {
  if (cfg.env === 'production' && cfg.jwtSecret === 'dev-only-secret-change-me') {
    throw new Error('JWT_SECRET deve ser definido em produção');
  }
}
