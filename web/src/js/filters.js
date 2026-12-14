// Barra de busca e filtros -> estado. Cada mudança chama `onChange(tipo)`; quem busca é o main.js.
import { $, debounce, esc, wireSeg } from './dom.js';
import { state } from './state.js';

let finSeg;
let tipoSeg;
let onChange = () => {};

export function fillBairros() {
  const sel = $('#f-bairro');
  const names = state.neighborhoods.map((n) => n.neighborhood).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  sel.innerHTML = `<option value="">Todos os bairros</option>${names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}`;
  sel.value = names.includes(state.bairro) ? state.bairro : '';
  if (sel.value !== state.bairro) state.bairro = sel.value;
}

function paintRadius() {
  const r = $('#f-raio');
  const has = Boolean(state.bairro);
  r.disabled = !has;
  r.value = has ? String(state.raio) : '0';
  $('#f-raio-out').textContent = has && state.raio > 0 ? `${String(state.raio).replace('.', ',')} km` : 'só o bairro';
}

/** Reflete o estado nos controles (usado ao aplicar uma busca salva ou limpar). */
export function syncFilters() {
  finSeg.set(state.fin);
  tipoSeg.set(state.tipo);
  fillBairros();
  paintRadius();
  $('#f-amin').value = state.amin;
  $('#f-amax').value = state.amax;
  $('#f-quartos').value = state.quartos;
  $('#f-vagas').value = state.vagas;
  $('#f-ord').value = state.sort;
  checkArea();
}

function checkArea() {
  const bad = state.amin !== '' && state.amax !== '' && Number(state.amin) > Number(state.amax);
  $('#f-amin').setAttribute('aria-invalid', String(bad));
  $('#f-amax').setAttribute('aria-invalid', String(bad));
  $('#f-area-err').textContent = bad ? 'A área mínima passa da máxima.' : '';
  return !bad;
}

export function clearFilters() {
  Object.assign(state, { tipo: '', bairro: '', raio: 0, amin: '', amax: '', quartos: '', vagas: '', sort: 'oportunidade' });
  state.status = new Set();
  syncFilters();
  onChange('filters');
}

export function initFilters(cb) {
  onChange = cb;
  $('.w-area').insertAdjacentHTML('beforeend', '<span id="f-area-err" class="field-error" role="alert"></span>');

  finSeg = wireSeg($('#fin-seg'), 'fin', (v) => {
    state.fin = v;
    onChange('fin');
  });
  tipoSeg = wireSeg($('#f-tipo'), 'tipo', (v) => {
    state.tipo = v;
    onChange('filters');
  });

  const later = debounce(() => checkArea() && onChange('filters'), 300);

  $('#f-bairro').addEventListener('change', (e) => {
    state.bairro = e.target.value;
    if (!state.bairro) state.raio = 0;
    paintRadius();
    onChange('filters');
  });
  $('#f-raio').addEventListener('input', (e) => {
    state.raio = Number(e.target.value);
    paintRadius();
    later();
  });
  for (const [id, key] of [['#f-amin', 'amin'], ['#f-amax', 'amax']]) {
    $(id).addEventListener('input', (e) => {
      state[key] = e.target.value;
      later();
    });
  }
  for (const [id, key] of [['#f-quartos', 'quartos'], ['#f-vagas', 'vagas']]) {
    $(id).addEventListener('change', (e) => {
      state[key] = e.target.value;
      onChange('filters');
    });
  }
  $('#f-ord').addEventListener('change', (e) => {
    state.sort = e.target.value;
    onChange('sort');
  });
  $('#filters').addEventListener('submit', (e) => e.preventDefault());
  $('#btn-clear').addEventListener('click', clearFilters);
  syncFilters();
}
