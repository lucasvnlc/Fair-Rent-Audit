import { createApp } from './app.js';
import { assertProductionConfig, config } from './config.js';
import { EngineClient } from './lib/engine.js';
import { hashPassword } from './lib/auth.js';
import { runAlerts } from './services/alerts.js';
import { auditPending } from './services/audit.js';
import { seedPostgres } from './services/seed.js';
import { createStore } from './store/index.js';

assertProductionConfig();

const store = createStore(config);
const engine = new EngineClient();
const deps = { store, engine };

// O banco precisa responder para a API subir; o motor pode demorar (treina/carrega modelos), então não bloqueia.
async function connectStore(tries = 30) {
  for (let i = 1; ; i++) {
    try {
      await store.init();
      return;
    } catch (e) {
      if (i >= tries) throw e;
      console.warn(`[db] aguardando banco (${i}/${tries}): ${e.message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function waitForEngine(tries = 90) {
  for (let i = 1; i <= tries; i++) {
    try {
      const h = await engine.health();
      if (h.status === 'ok') return true;
    } catch {
      /* ainda subindo */
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function ensureAdmin() {
  if (!config.adminEmail || !config.adminPassword) return;
  if (config.adminPassword.length < 12) {
    console.warn('[admin] ADMIN_PASSWORD com menos de 12 caracteres: conta de admin NÃO criada.');
    return;
  }
  if (await store.findUserByEmail(config.adminEmail)) return;
  await store.createUser({ email: config.adminEmail, nome: 'Administrador', senha_hash: await hashPassword(config.adminPassword), papel: 'admin' });
  console.log(`[admin] conta de admin criada para ${config.adminEmail}`);
}

await connectStore();
const app = createApp(deps);
const server = app.listen(config.port, () => console.log(`[api] http://localhost:${config.port} (store: ${store.kind})`));

// Inicialização pesada fica em segundo plano: /api/v1/health mostra o estado.
(async () => {
  await ensureAdmin();
  if (store.kind === 'postgres' && config.autoSeed) {
    const s = await seedPostgres(store, config.seedDir);
    if (s.seeded) console.log(`[seed] ${s.imoveis} imóveis de demonstração gravados`);
  }
  if (config.autoAudit) {
    if (!(await waitForEngine())) return console.warn('[audit] motor de IA indisponível: auditoria inicial adiada');
    const r = await auditPending(deps);
    if (r.audited) console.log(`[audit] ${r.audited} imóveis auditados`);
  }
})().catch((e) => console.error('[init] falhou:', e));

let alertTimer = null;
if (config.alertIntervalMin > 0) {
  alertTimer = setInterval(() => {
    runAlerts(store)
      .then((r) => r.created && console.log(`[alertas] ${r.created} novo(s) alerta(s)`))
      .catch((e) => console.error('[alertas] falhou:', e.message));
  }, config.alertIntervalMin * 60_000);
  alertTimer.unref();
}

function shutdown(signal) {
  console.log(`[api] ${signal}: encerrando`);
  clearInterval(alertTimer);
  server.close(() => Promise.resolve(store.close()).finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
