import { MemoryStore } from './memoryStore.js';
import { PgStore } from './pgStore.js';

/** Com DATABASE_URL usa PostgreSQL/PostGIS; sem ela, o modo em memória (db/seed/*.json) para desenvolvimento. */
export function createStore(config) {
  return config.databaseUrl ? new PgStore({ databaseUrl: config.databaseUrl }) : new MemoryStore({ seedDir: config.seedDir });
}
