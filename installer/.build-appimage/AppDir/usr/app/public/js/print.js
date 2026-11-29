(function () {
  document.getElementById('printBtn').addEventListener('click', function () { window.print(); });
  document.getElementById('closeBtn').addEventListener('click', function () { window.close(); });
  var s = document.currentScript;
  if (s && s.getAttribute('data-auto')) window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 300); });
})();
