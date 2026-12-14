// "Auditar um anúncio": por link (anúncio já cadastrado) ou digitando os dados (auditoria avulsa, nada é gravado).
import { api } from './api.js';
import { $, $$, esc, initDialog, openDialog } from './dom.js';
import { openView, viewFromAudit } from './drawer.js';
import { clearErrors, fieldHtml, focusFirstInvalid, setBusy, setError, showApiErrors } from './forms.js';
import { ico } from './icons.js';
import { state } from './state.js';

let dlg;
let tab = 'url';
let listingUrl = null; // link que o usuário colou e não estava na base: segue junto na auditoria avulsa

// Caminho do campo na API -> id do input.
const FIELD_IDS = {
  listing_url: 'au-url',
  asking_price: 'au-preco',
  preco_anunciado: 'au-preco',
  bairro: 'au-bairro',
  area_util: 'au-area',
  quartos: 'au-quartos',
  suites: 'au-suites',
  vagas_garagem: 'au-vagas',
  taxa_condominio: 'au-cond',
  idade_predio: 'au-idade',
  andar: 'au-andar',
};

const num = (id) => {
  const v = $(`#${id}`, dlg).value.trim().replace(',', '.');
  return v === '' ? null : Number(v);
};

function template() {
  const input = (id, attrs = '') => `<input id="${id}" class="input" type="number" inputmode="decimal" ${attrs}>`;
  return `
    <header class="dlg-head">
      <h2 id="audit-title">Auditar um anúncio</h2>
      <button type="button" class="btn icon-btn" data-act="close" aria-label="Fechar">${ico('x', 18)}</button>
    </header>
    <div class="tabs" role="tablist" aria-label="Como informar o anúncio">
      <button type="button" role="tab" id="tab-url" aria-selected="true" aria-controls="panel-url" data-tab="url">Tenho o link</button>
      <button type="button" role="tab" id="tab-form" aria-selected="false" aria-controls="panel-form" data-tab="form" tabindex="-1">Digitar os dados</button>
    </div>

    <form id="panel-url" role="tabpanel" aria-labelledby="tab-url" novalidate>
      <div class="dlg-body">
        <p class="dlg-hint">Cole o link de um anúncio que já esteja na nossa base. Não abrimos outros sites: se o link não for encontrado, é só digitar os dados do anúncio.</p>
        ${fieldHtml({
          id: 'au-url',
          label: 'Link do anúncio',
          control: '<input id="au-url" class="input" type="url" inputmode="url" placeholder="https://…" autocomplete="off" required>',
        })}
        <div id="au-notfound" hidden></div>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" data-act="close">Cancelar</button>
        <button type="submit" class="btn btn-primary">Buscar e auditar</button>
      </div>
    </form>

    <form id="panel-form" role="tabpanel" aria-labelledby="tab-form" hidden novalidate>
      <div class="dlg-body">
        <p class="dlg-hint">Informe o que está no anúncio. A auditoria é feita na hora e não fica salva.</p>
        <div class="grid-2">
          ${fieldHtml({
            id: 'au-fin',
            label: 'Finalidade',
            control: '<select id="au-fin" class="select"><option value="venda">Venda</option><option value="aluguel">Aluguel</option></select>',
          })}
          ${fieldHtml({
            id: 'au-tipo',
            label: 'Tipo de imóvel',
            control: '<select id="au-tipo" class="select"><option value="apartamento">Apartamento</option><option value="casa">Casa</option></select>',
          })}
        </div>
        <div class="grid-2">
          ${fieldHtml({ id: 'au-bairro', label: 'Bairro', control: '<select id="au-bairro" class="select" required></select>' })}
          ${fieldHtml({ id: 'au-preco', label: '<span id="au-preco-lbl">Preço anunciado (R$)</span>', control: input('au-preco', 'min="0" step="any" required') })}
        </div>
        <div class="grid-3">
          ${fieldHtml({ id: 'au-area', label: 'Área útil (m²)', control: input('au-area', 'min="0" step="any" required') })}
          ${fieldHtml({ id: 'au-quartos', label: 'Quartos', control: input('au-quartos', 'min="0" max="20" step="1" required') })}
          ${fieldHtml({ id: 'au-suites', label: 'Suítes', control: input('au-suites', 'min="0" max="20" step="1" value="0"') })}
        </div>
        <div class="grid-3">
          ${fieldHtml({ id: 'au-vagas', label: 'Vagas', control: input('au-vagas', 'min="0" max="20" step="1" value="0"') })}
          ${fieldHtml({ id: 'au-cond', label: 'Condomínio (R$/mês)', control: input('au-cond', 'min="0" step="any" value="0"') })}
          ${fieldHtml({ id: 'au-idade', label: 'Idade do imóvel (anos)', control: input('au-idade', 'min="0" max="150" step="1" required') })}
        </div>
        <div class="grid-2" id="au-apt">
          ${fieldHtml({ id: 'au-andar', label: 'Andar', control: input('au-andar', 'min="0" max="120" step="1" required') })}
          <div class="field">
            <span class="lbl">Elevador</span>
            <label class="check"><input id="au-elev" type="checkbox" checked><span>O prédio tem elevador</span></label>
          </div>
        </div>
        <p class="field-error" id="au-form-err" role="alert"></p>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" data-act="close">Cancelar</button>
        <button type="submit" class="btn btn-primary">Auditar anúncio</button>
      </div>
    </form>`;
}

function fillBairros() {
  const names = state.neighborhoods.map((n) => n.neighborhood).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  $('#au-bairro', dlg).innerHTML = `<option value="">Escolha o bairro</option>${names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}`;
}

function syncForm() {
  const rent = $('#au-fin', dlg).value === 'aluguel';
  $('#au-preco-lbl', dlg).textContent = rent ? 'Aluguel mensal (R$/mês)' : 'Preço anunciado (R$)';
  const house = $('#au-tipo', dlg).value === 'casa';
  $('#au-apt', dlg).hidden = house;
  $('#au-andar', dlg).required = !house;
}

function setTab(next, { focus = false } = {}) {
  tab = next;
  for (const b of $$('[role="tab"]', dlg)) {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  }
  $('#panel-url', dlg).hidden = tab !== 'url';
  $('#panel-form', dlg).hidden = tab !== 'form';
}

function showNotFound(message) {
  const box = $('#au-notfound', dlg);
  box.hidden = false;
  box.innerHTML = `<div class="callout" role="note"><p>${esc(message)}</p>
    <p><button type="button" class="btn btn-sm" data-act="to-form">Digitar os dados do anúncio</button></p></div>`;
}

// ------------------------------------------------------------------ envio
async function submitUrl(e) {
  e.preventDefault();
  const form = e.currentTarget;
  clearErrors(form);
  $('#au-notfound', dlg).hidden = true;
  const url = $('#au-url', dlg).value.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    setError(dlg, 'au-url', 'Informe um link válido, começando com https://');
    return focusFirstInvalid(form);
  }
  const btn = $('button[type="submit"]', form);
  setBusy(btn, true, 'Buscando…');
  try {
    const found = await api.propertyByUrl(url);
    dlg.close();
    location.hash = `#/imovel/${found.property_id}`; // o main.js abre a gaveta (e o link fica compartilhável)
  } catch (err) {
    if (err.code === 'LISTING_NOT_FOUND') {
      listingUrl = url;
      showNotFound(err.message);
    } else if (!showApiErrors(dlg, err, { url: 'au-url' })) {
      setError(dlg, 'au-url', err.message);
    }
  } finally {
    setBusy(btn, false);
  }
}

function readForm() {
  const house = $('#au-tipo', dlg).value === 'casa';
  const f = {
    finalidade: $('#au-fin', dlg).value,
    tipo: $('#au-tipo', dlg).value,
    bairro: $('#au-bairro', dlg).value,
    asking_price: num('au-preco'),
    area_util: num('au-area'),
    quartos: num('au-quartos'),
    suites: num('au-suites') ?? 0,
    vagas_garagem: num('au-vagas') ?? 0,
    taxa_condominio: num('au-cond') ?? 0,
    idade_predio: num('au-idade'),
  };
  if (house) {
    f.andar = 0;
    f.tem_elevador = false;
  } else {
    f.andar = num('au-andar');
    f.tem_elevador = $('#au-elev', dlg).checked;
  }
  if (listingUrl) f.listing_url = listingUrl;
  return f;
}

function validate(f) {
  const errs = [];
  const need = (cond, id, msg) => cond || errs.push([id, msg]);
  need(Boolean(f.bairro), 'au-bairro', 'Escolha o bairro');
  need(f.asking_price > 0, 'au-preco', 'Informe o preço anunciado');
  need(f.area_util > 10 && f.area_util <= 5000, 'au-area', 'Informe a área útil (acima de 10 m²)');
  need(Number.isInteger(f.quartos) && f.quartos >= 0, 'au-quartos', 'Informe o número de quartos');
  need(Number.isInteger(f.suites) && f.suites >= 0, 'au-suites', 'Número de suítes inválido');
  need(!(f.quartos > 0 && f.suites > f.quartos), 'au-suites', 'Suítes não podem passar o número de quartos');
  need(Number.isInteger(f.vagas_garagem) && f.vagas_garagem >= 0, 'au-vagas', 'Número de vagas inválido');
  need(f.taxa_condominio >= 0, 'au-cond', 'Valor inválido');
  need(f.idade_predio != null && f.idade_predio >= 0, 'au-idade', 'Informe a idade (0 para imóvel novo)');
  if (f.tipo === 'apartamento') need(Number.isInteger(f.andar) && f.andar >= 0, 'au-andar', 'Informe o andar');
  return errs;
}

async function submitForm(e) {
  e.preventDefault();
  const formEl = e.currentTarget;
  clearErrors(formEl);
  const f = readForm();
  const errs = validate(f);
  if (errs.length) {
    for (const [id, msg] of errs) setError(dlg, id, msg);
    return focusFirstInvalid(formEl);
  }
  const btn = $('button[type="submit"]', formEl);
  setBusy(btn, true, 'Auditando…');
  try {
    const result = await api.audit(f);
    dlg.close();
    openView(viewFromAudit(result, f));
  } catch (err) {
    if (showApiErrors(dlg, err, FIELD_IDS)) focusFirstInvalid(formEl);
    else $('#au-form-err', dlg).textContent = err.message;
  } finally {
    setBusy(btn, false);
  }
}

// ------------------------------------------------------------------ ciclo de vida
export function initAuditDialog() {
  dlg = $('#dlg-audit');
  initDialog(dlg);
  dlg.innerHTML = template();
  syncForm();

  dlg.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') dlg.close();
    if (act === 'to-form') {
      setTab('form', { focus: true });
      $('#au-fin', dlg).focus();
    }
    const t = e.target.closest('[role="tab"]');
    if (t) setTab(t.dataset.tab);
  });
  $('[role="tablist"]', dlg).addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    setTab(tab === 'url' ? 'form' : 'url', { focus: true });
  });
  $('#au-fin', dlg).addEventListener('change', syncForm);
  $('#au-tipo', dlg).addEventListener('change', syncForm);
  $('#panel-url', dlg).addEventListener('submit', submitUrl);
  $('#panel-form', dlg).addEventListener('submit', submitForm);
}

export function openAuditDialog() {
  fillBairros();
  $('#au-fin', dlg).value = state.fin;
  syncForm();
  clearErrors(dlg);
  $('#au-notfound', dlg).hidden = true;
  $('#au-form-err', dlg).textContent = '';
  setTab('url');
  openDialog(dlg);
  $('#au-url', dlg).focus();
}
