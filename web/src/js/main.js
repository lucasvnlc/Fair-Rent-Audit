// Ponto de entrada do dashboard: carrega os dados de base, liga os módulos e mantém
// lista, resumo e mapa em sincronia com os filtros.
import { initAccount, openAccount, refreshUnread, restoreSession } from './account.js';
import { api } from './api.js';
import { initAuditDialog, openAuditDialog } from './audit-dialog.js';
import { $, $$, debounce, toast, wireSeg } from './dom.js';
import { closeDrawer, initDrawer, openProperty } from './drawer.js';
import { clearFilters, initFilters, syncFilters } from './filters.js';
import { highlight, initMap, invalidateMap, repaintMap, setMode, updateMap, wireMapPopups } from './map.js';
import { renderCards, renderLoadError, renderSummary, setBusy } from './results.js';
import { initSaveSearch, openSaveSearch } from './save-search.js';
import { apiFilters, on, state } from './state.js';
import { initTheme } from './theme.js';

const PAGE_SIZE = 24;
const FALLBACK_TILES = { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '&copy; colaboradores do OpenStreetMap' };

let seq = 0; // só a resposta da última busca pode mexer na tela
let controller = null;
let mapReady = false;
let lastHeat = null;

// ------------------------------------------------------------------ dados
/**
 * Busca a lista (e, salvo `withMap: false`, o mapa de calor) com os filtros atuais.
 * `append` acrescenta a próxima página em vez de recomeçar.
 */
async function load({ append = false, withMap = true } = {}) {
  const mine = ++seq;
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  if (!append) state.page = 1;

  setBusy(true);
  try {
    const params = { ...apiFilters(), sort: state.sort, page: state.page, limit: PAGE_SIZE };
    const [list, heat] = await Promise.all([api.properties(params, signal), append || !withMap ? null : api.heatmap(apiFilters(), signal)]);
    if (mine !== seq) return;

    state.items = append ? state.items.concat(list.items) : list.items;
    state.total = list.total;
    state.summary = list.summary;
    renderSummary();
    renderCards({ append });

    if (heat) {
      lastHeat = { points: heat.points, cells: heat.cells };
      paintMap({ fit: true });
    }
  } catch (e) {
    if (e.name === 'AbortError' || mine !== seq) return;
    if (append) {
      state.page -= 1;
      toast(e.message);
    } else {
      renderLoadError(e, () => load());
    }
  } finally {
    if (mine === seq) setBusy(false);
  }
}

function paintMap({ fit }) {
  if (!mapReady || !lastHeat) return;
  const labeled = state.neighborhoods.filter((n) => n.avg_price_per_m2 > 0);
  updateMap({ ...lastHeat, neighborhoods: labeled, fit });
}

async function loadNeighborhoods() {
  try {
    state.neighborhoods = (await api.neighborhoods(state.fin)).items;
  } catch {
    /* mantém a lista anterior: os bairros só alimentam o filtro e os rótulos do mapa */
  }
}

// ------------------------------------------------------------------ cabeçalho / conta
function paintAccount() {
  const logged = Boolean(state.user);
  $('#account-label').textContent = logged ? state.user.name.split(' ')[0] : 'Entrar';
  const badge = $('#account-badge');
  badge.hidden = !(logged && state.unread > 0);
  badge.textContent = String(state.unread);
  $('#btn-account').setAttribute(
    'aria-label',
    logged ? `Minha conta${state.unread > 0 ? `, ${state.unread} ${state.unread === 1 ? 'alerta novo' : 'alertas novos'}` : ''}` : 'Entrar ou criar conta',
  );
}

// ------------------------------------------------------------------ gaveta ↔ endereço (#/imovel/IMV-1000)
function openFromHash() {
  const m = /^#\/imovel\/(IMV-\d{1,12})$/i.exec(location.hash);
  if (m) openProperty(m[1].toUpperCase());
  else closeDrawer();
}

const openById = (id) => {
  const hash = `#/imovel/${id}`;
  if (location.hash === hash) openProperty(id); // mesmo hash não dispara hashchange
  else location.hash = hash;
};

// ------------------------------------------------------------------ lista / mapa
function setView(view) {
  $('#workspace').dataset.view = view;
  for (const b of $$('#view-tabs button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  if (view === 'map') {
    // O mapa nasce escondido no layout estreito: precisa recalcular o tamanho e reenquadrar.
    requestAnimationFrame(() => {
      invalidateMap();
      paintMap({ fit: true });
    });
  }
}

function wireResults() {
  const cards = $('#cards');
  cards.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'explain') openById(e.target.closest('.card').dataset.id);
    else if (act === 'more') {
      state.page += 1;
      load({ append: true });
    } else if (act === 'clear') clearFilters();
  });

  // Passar o mouse (ou o foco) por um cartão destaca o ponto no mapa.
  let hovered = null;
  const mark = (id) => {
    if (id === hovered) return;
    if (hovered) highlight(hovered, false);
    hovered = id;
    if (hovered) highlight(hovered, true);
  };
  cards.addEventListener('mouseover', (e) => mark(e.target.closest('.card')?.dataset.id ?? null));
  cards.addEventListener('mouseleave', () => mark(null));
  cards.addEventListener('focusin', (e) => mark(e.target.closest('.card')?.dataset.id ?? null));
  cards.addEventListener('focusout', () => mark(null));

  // Os chips do resumo filtram por status.
  $('#summary').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-status]');
    if (!chip) return;
    const s = chip.dataset.status;
    if (state.status.has(s)) state.status.delete(s);
    else state.status.add(s);
    if (state.status.size === 3) state.status.clear(); // os três juntos = sem filtro
    load();
  });
}

// ------------------------------------------------------------------ inicialização
async function boot() {
  initTheme($('#btn-theme'));
  initDrawer();
  initAuditDialog();
  initSaveSearch({ onSaved: refreshUnread }); // salvar com alerta já pode gerar avisos na hora
  initAccount({
    onApply: () => {
      syncFilters();
      load();
    },
    onOpenProperty: openById,
    onUserChange: paintAccount,
  });

  const [cfg, nb] = await Promise.allSettled([api.config(), api.neighborhoods(state.fin), restoreSession()]);
  state.config = cfg.status === 'fulfilled' ? cfg.value : null;
  state.neighborhoods = nb.status === 'fulfilled' ? nb.value.items : [];
  $('#demo-note').hidden = !Object.values(state.config?.models ?? {}).some((m) => m.synthetic_data);
  paintAccount();

  initFilters(async (kind) => {
    if (kind === 'fin') {
      await loadNeighborhoods(); // o preço médio dos bairros muda entre venda e aluguel
      syncFilters();
    }
    load({ withMap: kind !== 'sort' });
  });

  try {
    initMap($('#map'), { tiles: state.config?.tiles ?? FALLBACK_TILES, open: openById });
    wireMapPopups($('#map'));
    mapReady = true;
  } catch (e) {
    console.error('[mapa] não foi possível iniciar:', e);
    $('#map-legend').textContent = 'Não foi possível carregar o mapa.';
  }
  wireSeg($('#heat-mode'), 'mode', (m) => setMode(m));
  on('theme', () => mapReady && repaintMap());

  wireResults();
  $('#view-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (b) setView(b.dataset.view);
  });
  window.addEventListener('resize', debounce(() => mapReady && invalidateMap(), 150));

  $('#btn-audit').addEventListener('click', openAuditDialog);
  $('#btn-account').addEventListener('click', () => openAccount());
  $('#btn-save-search').addEventListener('click', () => {
    if (state.user) openSaveSearch();
    else openAccount({ tab: 'login', notice: 'Entre ou crie uma conta para salvar a busca e receber alertas.', after: openSaveSearch });
  });

  window.addEventListener('hashchange', openFromHash);
  await load();
  openFromHash();
}

boot().catch((e) => {
  console.error('[boot]', e);
  renderLoadError(e, () => location.reload());
});
