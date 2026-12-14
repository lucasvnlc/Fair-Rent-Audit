// "Salvar busca": grava os filtros atuais e, se o usuário quiser, liga o alerta de oportunidades.
import { api } from './api.js';
import { $, esc, initDialog, openDialog, toast } from './dom.js';
import { clearErrors, fieldHtml, focusFirstInvalid, setBusy, setError, showApiErrors } from './forms.js';
import { ico } from './icons.js';
import { apiFilters, describeFilters, state } from './state.js';

const DISCOUNTS = [10, 15, 20, 25, 30];
let dlg;
let afterSave = () => {};

function template(summary) {
  return `
    <header class="dlg-head">
      <h2 id="save-title">Salvar esta busca</h2>
      <button type="button" class="btn icon-btn" data-act="close" aria-label="Fechar">${ico('x', 18)}</button>
    </header>
    <form id="save-form" novalidate>
      <div class="dlg-body">
        <p class="dlg-hint">Filtros salvos: ${esc(summary)}</p>
        ${fieldHtml({
          id: 'sv-name',
          label: 'Nome da busca',
          control: `<input id="sv-name" class="input" type="text" maxlength="80" required autocomplete="off" value="${esc(summary.slice(0, 80))}">`,
        })}
        <label class="check">
          <input id="sv-alert" type="checkbox" checked>
          <span>Avisar quando aparecer uma oportunidade nesta busca</span>
        </label>
        <div class="field" id="sv-min-wrap">
          <label for="sv-min">Avisar a partir de quanto abaixo do valor justo</label>
          <select id="sv-min" class="select">
            ${DISCOUNTS.map((d) => `<option value="${d}"${d === 15 ? ' selected' : ''}>${d}% ou mais</option>`).join('')}
          </select>
        </div>
        <p class="field-error" id="sv-form-err" role="alert"></p>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" data-act="close">Cancelar</button>
        <button type="submit" class="btn btn-primary">Salvar busca</button>
      </div>
    </form>`;
}

async function submit(e) {
  e.preventDefault();
  const form = e.currentTarget;
  clearErrors(form);
  const name = $('#sv-name', dlg).value.trim();
  if (!name) {
    setError(dlg, 'sv-name', 'Dê um nome à busca');
    return focusFirstInvalid(form);
  }
  const alertOn = $('#sv-alert', dlg).checked;
  const btn = $('button[type="submit"]', form);
  setBusy(btn, true, 'Salvando…');
  try {
    const saved = await api.createSavedQuery({
      name,
      filters: apiFilters(),
      alert_enabled: alertOn,
      alert_min_discount_pct: Number($('#sv-min', dlg).value),
    });
    dlg.close();
    const found = saved.unread_alerts;
    toast(found > 0 ? `Busca salva. Já há ${found} ${found === 1 ? 'oportunidade' : 'oportunidades'} nela.` : 'Busca salva.');
    afterSave();
  } catch (err) {
    if (showApiErrors(dlg, err, { name: 'sv-name' })) focusFirstInvalid(form);
    else $('#sv-form-err', dlg).textContent = err.message;
  } finally {
    setBusy(btn, false);
  }
}

export function initSaveSearch({ onSaved } = {}) {
  dlg = $('#dlg-save');
  afterSave = onSaved ?? afterSave;
  initDialog(dlg);
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="close"]')) dlg.close();
  });
}

export function openSaveSearch() {
  dlg.innerHTML = template(describeFilters(apiFilters()));
  $('#save-form', dlg).addEventListener('submit', submit);
  const sync = () => {
    $('#sv-min-wrap', dlg).hidden = !$('#sv-alert', dlg).checked;
  };
  $('#sv-alert', dlg).addEventListener('change', sync);
  sync();
  openDialog(dlg);
  $('#sv-name', dlg).select();
}

/** Para quem chama sem sessão: o main.js manda para o login antes. */
export const canSave = () => Boolean(state.user);
