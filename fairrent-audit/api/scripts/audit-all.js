// Audita (ou reaudita) os imóveis com o modelo em ENGINE_URL.
//   npm run audit:all            só quem ainda não tem análise
//   npm run audit:all -- --all   todos, com o modelo atual (use depois de retreinar)
import { config } from '../src/config.js';
import { EngineClient } from '../src/lib/engine.js';
import { auditPending, auditProperties } from '../src/services/audit.js';
import { createStore } from '../src/store/index.js';

const store = createStore(config);
const engine = new EngineClient();
await store.init();
try {
  if (process.argv.includes('--all')) {
    let afterId = '';
    let done = 0;
    for (;;) {
      const rows = await store.listForAudit({ afterId, limit: config.auditBatchSize });
      if (!rows.length) break;
      await auditProperties({ store, engine }, rows);
      done += rows.length;
      afterId = rows[rows.length - 1].id;
      console.log(`  ${done} reauditados…`);
    }
    console.log({ audited: done });
  } else {
    console.log(await auditPending({ store, engine }));
  }
} finally {
  await store.close();
}
