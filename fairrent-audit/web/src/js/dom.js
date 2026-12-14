// Utilidades de DOM: seleção, escape de HTML, toasts, grupos segmentados e diálogos.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Todo texto que vem da API ou do usuário e entra em innerHTML passa por aqui. */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function debounce(fn, ms) {
  let t;
  const d = (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  d.cancel = () => clearTimeout(t);
  return d;
}

export function toast(msg, ms = 3800) {
  const host = $('#toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  host.append(el);
  setTimeout(() => el.remove(), ms);
}

/**
 * Grupo segmentado (role="radiogroup"): um item marcado, Tab entra no marcado,
 * setas movem a seleção. `onChange(valor, botão)` dispara só quando muda.
 */
export function wireSeg(group, attr, onChange) {
  const btns = () => $$('button[role="radio"]', group);
  const sync = () => btns().forEach((b) => (b.tabIndex = b.getAttribute('aria-checked') === 'true' ? 0 : -1));
  const select = (btn, { focus = false, silent = false } = {}) => {
    const was = btns().find((b) => b.getAttribute('aria-checked') === 'true');
    btns().forEach((b) => b.setAttribute('aria-checked', String(b === btn)));
    sync();
    if (focus) btn.focus();
    if (!silent && was !== btn) onChange(btn.dataset[attr] ?? '', btn);
  };
  group.addEventListener('click', (e) => {
    const b = e.target.closest('button[role="radio"]');
    if (b && group.contains(b)) select(b);
  });
  group.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    const list = btns();
    const i = list.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    e.preventDefault();
    select(list[(i + keys[e.key] + list.length) % list.length], { focus: true });
  });
  sync();
  return {
    set(value, opts = { silent: true }) {
      const b = btns().find((x) => (x.dataset[attr] ?? '') === String(value));
      if (b) select(b, opts);
    },
    get: () => btns().find((b) => b.getAttribute('aria-checked') === 'true')?.dataset[attr] ?? '',
  };
}

// ------------------------------------------------------------------ diálogos
let locks = 0;
const lock = () => {
  if (locks++ === 0) document.documentElement.style.overflow = 'hidden';
};
const unlock = () => {
  if (--locks <= 0) {
    locks = 0;
    document.documentElement.style.overflow = '';
  }
};

/** Fecha ao clicar no fundo (::backdrop) e libera a rolagem da página ao fechar. */
export function initDialog(dlg) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg.addEventListener('close', unlock);
}

export function openDialog(dlg) {
  if (dlg.open) return;
  dlg.showModal();
  lock();
}
