// Carrega db/seed/*.json no PostgreSQL (idempotente). Uso: DATABASE_URL=... npm run seed [-- --force]
import { config } from '../src/config.js';
import { seedPostgres } from '../src/services/seed.js';
import { createStore } from '../src/store/index.js';

if (!config.databaseUrl) {
  console.error('Defina DATABASE_URL (o modo em memória já carrega db/seed sozinho).');
  process.exit(1);
}
const store = createStore(config);
await store.init();
try {
  console.log(await seedPostgres(store, config.seedDir, { force: process.argv.includes('--force') }));
} finally {
  await store.close();
}
