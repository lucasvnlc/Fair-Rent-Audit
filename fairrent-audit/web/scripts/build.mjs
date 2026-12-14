// Empacota o frontend em web/dist (servido pela API Node em /).
//   npm run build        -> uma vez
//   npm run watch        -> reconstrói ao salvar
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { watch as fsWatch } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const p = (...parts) => path.join(root, ...parts);

async function copyStatic(stamp) {
  await cp(p('public'), dist, { recursive: true });
  const indexPath = path.join(dist, 'index.html');
  await writeFile(indexPath, (await readFile(indexPath, 'utf8')).replaceAll('__BUILD__', stamp));

  // Leaflet: CSS + imagens (o JS vai dentro do bundle).
  const leafletOut = path.join(dist, 'assets/vendor/leaflet');
  await mkdir(leafletOut, { recursive: true });
  await cp(p('node_modules/leaflet/dist/leaflet.css'), path.join(leafletOut, 'leaflet.css'));
  await cp(p('node_modules/leaflet/dist/images'), path.join(leafletOut, 'images'), { recursive: true });

  // Fonte variável hospedada localmente (a CSP da API só aceita 'self').
  const fontsIn = p('node_modules/@fontsource-variable/schibsted-grotesk/files');
  const fontsOut = path.join(dist, 'assets/fonts');
  await mkdir(fontsOut, { recursive: true });
  for (const f of ['schibsted-grotesk-latin-wght-normal.woff2', 'schibsted-grotesk-latin-ext-wght-normal.woff2']) {
    await cp(path.join(fontsIn, f), path.join(fontsOut, f));
  }
}

async function buildAll() {
  const t0 = Date.now();
  const stamp = t0.toString(36);
  await rm(dist, { recursive: true, force: true });
  await mkdir(path.join(dist, 'assets'), { recursive: true });
  await copyStatic(stamp);

  await build({
    entryPoints: [p('src/js/main.js')],
    outfile: path.join(dist, 'assets/app.js'),
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    sourcemap: true,
    legalComments: 'eof', // mantém os avisos de licença de Leaflet (BSD-2) e Chart.js (MIT)
  });

  execFileSync(p('node_modules/.bin/tailwindcss'), ['-i', 'src/styles.css', '-o', 'dist/assets/app.css', '--minify'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  console.log(`[web] build ok em ${Date.now() - t0} ms -> ${path.relative(process.cwd(), dist) || 'dist'}`);
}

await buildAll();

if (process.argv.includes('--watch')) {
  let timer;
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => buildAll().catch((e) => console.error('[web] falhou:', e.message)), 150);
  };
  for (const dir of ['src', 'public']) fsWatch(p(dir), { recursive: true }, rebuild);
  console.log('[web] observando src/ e public/ ...');
}
