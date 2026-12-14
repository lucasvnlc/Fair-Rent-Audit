// Tema claro/escuro. O atributo inicial vem de /assets/theme-init.js (antes da primeira pintura).
import { ico } from './icons.js';
import { emit } from './state.js';

const current = () => document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';

/** Valor de uma variável CSS no tema atual (gráficos e mapa pintam em canvas, fora do CSS). */
export const cssVar = (name, el = document.documentElement) => getComputedStyle(el).getPropertyValue(name).trim();

export function initTheme(btn) {
  const paint = () => {
    const dark = current() === 'dark';
    btn.innerHTML = ico(dark ? 'sun' : 'moon', 18);
    btn.title = dark ? 'Mudar para o tema claro' : 'Mudar para o tema escuro';
  };
  btn.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('fr-theme', next);
    } catch {
      /* armazenamento bloqueado: o tema vale só nesta visita */
    }
    paint();
    emit('theme', next);
  });
  paint();
}
