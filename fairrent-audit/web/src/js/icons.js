// Ícones inline (traço = currentColor) e glifos de status (preenchidos com --c).
// O glifo muda de FORMA, não só de cor: ▼ abaixo do mercado, ● preço justo, ▲ acima do mercado.

const PATHS = {
  area: '<path d="M4 4h16v16H4z"/><path d="M4 10h6V4"/>',
  bed: '<path d="M3 18V6"/><path d="M3 14h18v4"/><path d="M21 14v-2.5A2.5 2.5 0 0 0 18.5 9H11v5"/><circle cx="7" cy="11" r="1.6"/>',
  car: '<path d="M5 16l1.4-5A2 2 0 0 1 8.3 9.5h7.4a2 2 0 0 1 1.9 1.5L19 16"/><path d="M3.5 16h17v3h-17z"/><path d="M6.5 19v1.5M17.5 19v1.5"/>',
  building: '<path d="M5 21V4h9v17"/><path d="M14 9h5v12"/><path d="M8 8h3M8 12h3M8 16h3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
};

export const ico = (name, size = 15) =>
  `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;

const GLYPHS = {
  SUBAVALIADO: '<path d="M6 10.5 1 2.5h10z"/>',
  PRECO_JUSTO: '<circle cx="6" cy="6" r="4.5"/>',
  SUPERAVALIADO: '<path d="M6 1.5 11 9.5H1z"/>',
};

export const glyph = (status) =>
  `<svg class="glyph" viewBox="0 0 12 12" aria-hidden="true" focusable="false">${GLYPHS[status] ?? GLYPHS.PRECO_JUSTO}</svg>`;
