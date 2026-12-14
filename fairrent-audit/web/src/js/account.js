// Conta: entrar/criar conta e, logado, buscas salvas (com alerta) e a caixa de alertas de oportunidade.
import { api } from './api.js';
import { $, $$, esc, initDialog, openDialog, toast } from './dom.js';
import { clearErrors, fieldHtml, focusFirstInvalid, setBusy, setError, showApiErrors } from './forms.js';
import { FIN_LABEL, brl, fmtDate, pct, suffixOf } from './format.js';
import { ico } from './icons.js';
import { applyApiFilters, describeFilters, state } from './state.js';

const POLL_MS = 120_000;
const MIN_DISCOUNTS = [10, 15, 20, 25, 30];

let dlg;
let hooks = { onApply: () => {}, onOpenProperty: () => {}, onUserChange: () => {} };
let tab = 'login'; // login | register | searches | alerts
let notice = '';
let afterAuth = null;
let timer = null;
let saved = []; // buscas salvas mostradas no diálogo (formato da API)

// ------------------------------------------------------------------ sessão
export async function refreshUnread() {
  if (!state.user) return;
  try {
    state.unread = (await api.alerts()).unread;
  } catch {
    /* sem rede ou sessão expirada: mantém o número anterior */
  }
  hooks.onUserChange();
}

function startPolling() {
  stopPolling();
  timer = setInterval(() => !document.hidden && refreshUnread(), POLL_MS);
}
function stopPolling() {
  clearInterval(timer);
  timer = null;
}

export async function restoreSession() {
  try {
    state.user = await api.me();
  } catch {
    state.user = null;
  }
  if (state.user) {
    startPolling();
    await refreshUnread();
  }
  hooks.onUserChange();
}

function setUser(user) {
  state.user = user;
  state.unread = 0;
  if (user) startPolling();
  else stopPolling();
  hooks.onUserChange();
}

// ------------------------------------------------------------------ HTML
const closeBtn = `<button type="button" class="btn icon-btn" data-act="close" aria-label="Fechar">${ico('x', 18)}</button>`;

function tabsHtml(items) {
  return `<div class="tabs" role="tablist" aria-label="Minha conta">${items
    .map((t) => `<button type="button" role="tab" aria-selected="${t.id === tab}" tabindex="${t.id === tab ? 0 : -1}" data-tab="${t.id}">${t.label}</button>`)
    .join('')}</div>`;
}

function loggedOutHtml() {
  const login = tab === 'login';
  const fields = login
    ? [
        fieldHtml({ id: 'ac-email', label: 'E-mail', control: '<input id="ac-email" class="input" type="email" autocomplete="email" required>' }),
        fieldHtml({ id: 'ac-senha', label: 'Senha', control: '<input id="ac-senha" class="input" type="password" autocomplete="current-password" required>' }),
      ]
    : [
        fieldHtml({ id: 'ac-nome', label: 'Nome', control: '<input id="ac-nome" class="input" type="text" autocomplete="name" maxlength="80" required>' }),
        fieldHtml({ id: 'ac-email', label: 'E-mail', control: '<input id="ac-email" class="input" type="email" autocomplete="email" required>' }),
        fieldHtml({
          id: 'ac-senha',
          label: 'Senha',
          control: '<input id="ac-senha" class="input" type="password" autocomplete="new-password" minlength="8" required>',
          hint: 'Pelo menos 8 caracteres.',
        }),
      ];
  return `
    <header class="dlg-head"><h2 id="account-title">${login ? 'Entrar' : 'Criar conta'}</h2>${closeBtn}</header>
    ${tabsHtml([{ id: 'login', label: 'Entrar' }, { id: 'register', label: 'Criar conta' }])}
    <form id="ac-form" novalidate>
      <div class="dlg-body">
        <p class="dlg-hint">${esc(notice || 'Com uma conta você salva buscas e recebe aviso quando surge uma oportunidade.')}</p>
        ${fields.join('')}
        <p class="field-error" id="ac-err" role="alert"></p>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" data-act="close">Cancelar</button>
        <button type="submit" class="btn btn-primary">${login ? 'Entrar' : 'Criar conta'}</button>
      </div>
    </form>`;
}

function loggedInHtml() {
  const unread = state.unread > 0 ? ` <span class="count-badge">${state.unread}</span>` : '';
  return `
    <header class="dlg-head"><h2 id="account-title">Minha conta</h2>${closeBtn}</header>
    ${tabsHtml([{ id: 'searches', label: 'Buscas salvas' }, { id: 'alerts', label: `Alertas${unread}` }])}
    <div class="dlg-body" id="ac-panel" role="tabpanel"><p class="dlg-hint" role="status">Carregando…</p></div>
    <div class="dlg-foot" style="justify-content:space-between;align-items:center">
      <span class="dlg-hint">${esc(state.user.name)} · ${esc(state.user.email)}</span>
      <span class="row-actions">
        ${tab === 'alerts' ? '<button type="button" class="btn btn-sm" data-act="read-all">Marcar tudo como lido</button>' : ''}
        <button type="button" class="btn btn-sm" data-act="logout">Sair</button>
      </span>
    </div>`;
}

function render() {
  dlg.innerHTML = state.user ? loggedInHtml() : loggedOutHtml();
  const first = $('#ac-form input', dlg);
  if (first && dlg.open) first.focus();
}

// ------------------------------------------------------------------ listas
function searchRow(q) {
  const options = MIN_DISCOUNTS.map((d) => `<option value="${d}"${Number(q.alert_min_discount_pct ?? 15) === d ? ' selected' : ''}>${d}%+</option>`).join('');
  const alertTxt = q.alert_enabled
    ? `Alerta ligado: avisa a partir de ${pct(q.alert_min_discount_pct ?? 15)} abaixo do valor justo${q.unread_alerts ? ` · ${q.unread_alerts} novo(s)` : ''}`
    : 'Alerta desligado';
  return `
    <li class="row-item" data-id="${esc(q.id)}">
      <div class="meta"><b>${esc(q.name)}</b><span>${esc(describeFilters(q.filters))}</span><span>${esc(alertTxt)}</span></div>
      <div class="row-actions">
        <select class="select" style="width:84px" data-act="min" aria-label="Desconto mínimo para avisar: ${esc(q.name)}">${options}</select>
        <button type="button" class="btn btn-sm" data-act="toggle-alert" aria-pressed="${q.alert_enabled}">${q.alert_enabled ? 'Desligar alerta' : 'Ligar alerta'}</button>
        <button type="button" class="btn btn-sm btn-primary" data-act="apply">Aplicar</button>
        <button type="button" class="btn btn-sm btn-danger" data-act="delete">Excluir</button>
      </div>
    </li>`;
}

async function loadSearches() {
  const host = $('#ac-panel', dlg);
  try {
    const { items } = await api.savedQueries();
    saved = items;
    host.innerHTML = items.length
      ? `<ul class="list" style="list-style:none;padding:0;margin:0">${items.map(searchRow).join('')}</ul>`
      : `<div class="empty"><h3>Nenhuma busca salva</h3><p>Ajuste os filtros na tela principal e use “Salvar busca” para guardá-la e receber alertas.</p></div>`;
  } catch (e) {
    host.innerHTML = `<p class="field-error" role="alert">${esc(e.message)}</p>`;
  }
}

function alertRow(a) {
  const p = a.property;
  const below = p.anomaly_percentage <= 0;
  return `
    <li class="row-item ${a.read ? '' : 'is-unread'}" data-id="${esc(a.id)}" data-property="${esc(p.property_id)}">
      <div class="meta">
        <b>${esc(p.titulo ?? p.property_id)}</b>
        <span>${esc(p.neighborhood)} · ${FIN_LABEL[p.finalidade] ?? ''} · ${brl(p.asking_price)}${suffixOf(p.finalidade)} · ${pct(p.anomaly_percentage)} ${below ? 'abaixo' : 'acima'} do valor justo</span>
        <span>Busca “${esc(a.query?.name ?? '')}” · ${esc(fmtDate(a.created_at))}${a.read ? '' : ' · novo'}</span>
      </div>
      <div class="row-actions"><button type="button" class="btn btn-sm btn-primary" data-act="open-alert">Ver análise</button></div>
    </li>`;
}

async function loadAlerts() {
  const host = $('#ac-panel', dlg);
  try {
    const { items, unread } = await api.alerts();
    state.unread = unread;
    hooks.onUserChange();
    host.innerHTML = items.length
      ? `<ul class="list" style="list-style:none;padding:0;margin:0">${items.map(alertRow).join('')}</ul>`
      : `<div class="empty"><h3>Nenhum alerta ainda</h3><p>Ligue o alerta em uma busca salva e avisamos aqui quando surgir um imóvel abaixo do valor justo.</p></div>`;
  } catch (e) {
    host.innerHTML = `<p class="field-error" role="alert">${esc(e.message)}</p>`;
  }
}

async function showTab(next) {
  tab = next;
  notice = tab === 'login' || tab === 'register' ? notice : '';
  render();
  if (state.user) await (tab === 'alerts' ? loadAlerts() : loadSearches());
}

// ------------------------------------------------------------------ ações
async function submitAuth(e) {
  e.preventDefault();
  const form = e.currentTarget;
  clearErrors(form);
  const v = (id) => $(`#${id}`, dlg)?.value.trim() ?? '';
  const body = tab === 'login' ? { email: v('ac-email'), senha: $('#ac-senha', dlg).value } : { nome: v('ac-nome'), email: v('ac-email'), senha: $('#ac-senha', dlg).value };

  let bad = false;
  const fail = (id, msg) => {
    setError(dlg, id, msg);
    bad = true;
  };
  if (tab === 'register' && v('ac-nome').length < 2) fail('ac-nome', 'Informe seu nome');
  if (!/^\S+@\S+\.\S+$/.test(body.email)) fail('ac-email', 'E-mail inválido');
  if (!body.senha) fail('ac-senha', 'Informe a senha');
  else if (tab === 'register' && body.senha.length < 8) fail('ac-senha', 'A senha precisa de pelo menos 8 caracteres');
  if (bad) return focusFirstInvalid(form);

  const btn = $('button[type="submit"]', form);
  setBusy(btn, true, tab === 'login' ? 'Entrando…' : 'Criando…');
  try {
    const { user } = tab === 'login' ? await api.login(body) : await api.register(body);
    setUser(user);
    await refreshUnread();
    const next = afterAuth;
    afterAuth = null;
    if (next) {
      dlg.close();
      next();
    } else {
      toast(`Olá, ${user.name.split(' ')[0]}!`);
      await showTab('searches');
    }
  } catch (err) {
    if (showApiErrors(dlg, err, { nome: 'ac-nome', email: 'ac-email', senha: 'ac-senha' })) focusFirstInvalid(form);
    else $('#ac-err', dlg).textContent = err.message;
    setBusy(btn, false);
  }
}

async function onClick(e) {
  const t = e.target.closest('[role="tab"]');
  if (t) return showTab(t.dataset.tab);
  const btn = e.target.closest('[data-act]');
  if (!btn || btn.tagName === 'SELECT') return;
  const act = btn.dataset.act;
  const row = btn.closest('.row-item');

  if (act === 'close') return dlg.close();
  if (act === 'logout') {
    try {
      await api.logout();
    } catch {
      /* o cookie expira sozinho; a tela sai da conta de qualquer jeito */
    }
    setUser(null);
    dlg.close();
    toast('Você saiu da conta.');
    return;
  }
  if (act === 'read-all') {
    try {
      await api.readAllAlerts();
    } catch (err) {
      return toast(err.message);
    }
    return loadAlerts();
  }
  if (act === 'apply' && row) {
    const q = saved.find((x) => x.id === row.dataset.id);
    if (!q) return;
    applyApiFilters(q.filters);
    dlg.close();
    hooks.onApply();
    return;
  }
  if (act === 'toggle-alert' && row) {
    const q = saved.find((x) => x.id === row.dataset.id);
    if (!q) return;
    try {
      await api.patchSavedQuery(q.id, { alert_enabled: !q.alert_enabled, alert_min_discount_pct: Number($('[data-act="min"]', row).value) });
    } catch (err) {
      return toast(err.message);
    }
    await refreshUnread();
    return loadSearches();
  }
  if (act === 'delete' && row) {
    if (btn.dataset.armed !== 'true') {
      // Confirmação em dois cliques, sem diálogo extra: o segundo clique precisa vir em até 4 s.
      btn.dataset.armed = 'true';
      btn.textContent = 'Confirmar exclusão';
      setTimeout(() => {
        if (btn.isConnected) {
          btn.dataset.armed = 'false';
          btn.textContent = 'Excluir';
        }
      }, 4000);
      return;
    }
    try {
      await api.deleteSavedQuery(row.dataset.id);
    } catch (err) {
      return toast(err.message);
    }
    await refreshUnread();
    return loadSearches();
  }
  if (act === 'open-alert' && row) {
    const id = row.dataset.id;
    const prop = row.dataset.property;
    api.readAlert(id).catch(() => {}); // marcar como lido não pode travar a abertura
    if (row.classList.contains('is-unread')) state.unread = Math.max(0, state.unread - 1);
    hooks.onUserChange();
    dlg.close();
    hooks.onOpenProperty(prop);
  }
}

async function onChange(e) {
  const sel = e.target.closest('select[data-act="min"]');
  if (!sel) return;
  const row = sel.closest('.row-item');
  const q = saved.find((x) => x.id === row.dataset.id);
  if (!q?.alert_enabled) return; // com o alerta desligado, o valor só vale quando ele for ligado
  try {
    await api.patchSavedQuery(q.id, { alert_min_discount_pct: Number(sel.value) });
    toast('Desconto mínimo atualizado.');
    await loadSearches();
  } catch (err) {
    toast(err.message);
  }
}

// ------------------------------------------------------------------ API pública do módulo
export function initAccount(h) {
  hooks = { ...hooks, ...h };
  dlg = $('#dlg-account');
  initDialog(dlg);
  dlg.addEventListener('click', onClick);
  dlg.addEventListener('change', onChange);
  dlg.addEventListener('submit', (e) => e.target.id === 'ac-form' && submitAuth(e));
  dlg.addEventListener('keydown', (e) => {
    const tablist = e.target.closest('[role="tablist"]');
    if (!tablist || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const tabs = $$('[role="tab"]', tablist);
    const i = tabs.findIndex((b) => b.dataset.tab === tab);
    showTab(tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length].dataset.tab).then(() => $('[role="tab"][aria-selected="true"]', dlg)?.focus());
  });
  document.addEventListener('visibilitychange', () => !document.hidden && state.user && refreshUnread());
}

/** `after` roda depois de um login/cadastro bem-sucedido (ex.: continuar salvando a busca). */
export async function openAccount({ tab: t, notice: n = '', after = null } = {}) {
  notice = n;
  afterAuth = after;
  tab = t ?? (state.user ? 'searches' : 'login');
  render();
  openDialog(dlg);
  if (state.user) await (tab === 'alerts' ? loadAlerts() : loadSearches());
  else $('#ac-form input', dlg)?.focus();
}
