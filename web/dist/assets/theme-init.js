// Define o tema antes da primeira pintura (evita o "flash" de tema errado). Arquivo externo por causa da CSP.
(function () {
  var t = null;
  try { t = localStorage.getItem('fr-theme'); } catch (e) { /* armazenamento bloqueado */ }
  if (t !== 'light' && t !== 'dark') {
    t = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', t);
})();
