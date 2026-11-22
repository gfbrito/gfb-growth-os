// Página "Sem conexão" (offline.html): tenta de novo no botão e quando a internet volta.
// Arquivo separado porque a CSP do app não aceita script inline.
(function () {
  function go() { window.location.reload(); }
  var btn = document.getElementById('retry');
  if (btn) btn.addEventListener('click', go);
  window.addEventListener('online', go);
})();
