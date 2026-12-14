// Ajudantes de formulário: erro por campo (acessível), erros vindos da API e estado "ocupado" do botão.
import { $ } from './dom.js';

/** Mostra (ou limpa, com msg vazia) o erro de um campo. O span de erro tem id `${id}-err`. */
export function setError(root, id, msg) {
  const input = $(`#${id}`, root);
  if (!input) return false;
  const out = $(`#${id}-err`, root);
  input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  if (out) {
    out.textContent = msg || '';
    if (msg) input.setAttribute('aria-describedby', out.id);
    else input.removeAttribute('aria-describedby');
  }
  return true;
}

export function clearErrors(root) {
  root.querySelectorAll('[aria-invalid="true"]').forEach((el) => setError(root, el.id, ''));
  root.querySelectorAll('.field-error').forEach((el) => {
    el.textContent = '';
  });
}

/**
 * Aplica os erros por campo que a API devolve (`err.fields` = { caminho: mensagem }).
 * `map` traduz o caminho da API para o id do input. Devolve true se algum erro caiu num campo da tela.
 */
export function showApiErrors(root, err, map) {
  let any = false;
  for (const [path, msg] of Object.entries(err.fields ?? {})) {
    const id = map[path];
    if (id && setError(root, id, msg)) any = true;
  }
  return any;
}

export const focusFirstInvalid = (root) => root.querySelector('[aria-invalid="true"]')?.focus();

/** Desabilita o botão de envio durante a chamada e troca o texto. */
export function setBusy(btn, busy, busyText) {
  if (!btn) return;
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.textContent = busyText;
  } else if (btn.dataset.label) {
    btn.textContent = btn.dataset.label;
  }
  btn.disabled = busy;
  btn.setAttribute('aria-busy', String(busy));
}

/** Bloco padrão de campo: rótulo, controle e espaço para a mensagem de erro. */
export function fieldHtml({ id, label, control, hint = '', cls = '' }) {
  return `<div class="field ${cls}">
    <label for="${id}">${label}</label>
    ${control}
    ${hint ? `<span class="dlg-hint" id="${id}-hint">${hint}</span>` : ''}
    <span class="field-error" id="${id}-err" role="alert"></span>
  </div>`;
}
