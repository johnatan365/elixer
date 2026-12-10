/* Elixer: agrega un código de origen al mensaje de WhatsApp para saber de qué anuncio viene cada chat.
   Ej: "Hola, tengo una pregunta... (Ref: C3-IG)". Se guarda el origen al entrar y se usa en todas las páginas. */
(function () {
  var KEY = 'elixer_wa_ref';
  function save(v) { try { localStorage.setItem(KEY, v); localStorage.setItem(KEY + '_ts', String(Date.now())); } catch (e) {} }
  function load() {
    try {
      var ts = +localStorage.getItem(KEY + '_ts') || 0;
      if (Date.now() - ts > 7 * 864e5) return '';
      return localStorage.getItem(KEY) || '';
    } catch (e) { return ''; }
  }
  function netCode(s) {
    s = String(s || '').toLowerCase();
    if (/^ig|insta/.test(s)) return 'IG';
    if (/^fb|face/.test(s)) return 'FB';
    if (/^an|audience/.test(s)) return 'AN';
    if (/^msg|messenger/.test(s)) return 'MSG';
    if (/tiktok|^tt/.test(s)) return 'TT';
    if (/google|^gg/.test(s)) return 'GG';
    return s ? s.replace(/[^a-z0-9]/g, '').slice(0, 6).toUpperCase() : '';
  }
  function adCode(c) {
    c = String(c || '').trim();
    if (!c) return '';
    var first = c.split(/\s*[·|\-–]\s*/)[0];          // "C3 · Video animado" -> "C3"
    first = first.replace(/[^A-Za-z0-9]/g, '');
    if (first && first.length <= 6) return first.toUpperCase();
    return c.replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toUpperCase();
  }
  var page = (location.pathname.replace(/\/index\.html$/, '').replace(/\.html$/, '').split('/').filter(Boolean).pop() || 'home').toUpperCase().slice(0, 12);
  try {
    var q = new URLSearchParams(location.search);
    var src = q.get('utm_source'), content = q.get('utm_content'), camp = q.get('utm_campaign'), fbclid = q.get('fbclid');
    var ref = '';
    if (src || content) {
      ref = [adCode(content) || adCode(camp), netCode(src)].filter(Boolean).join('-');
    } else if (fbclid) {
      ref = 'ANUNCIO-FB';
    }
    if (ref) save(ref + '/' + page);
  } catch (e) {}

  function refText() { return load() || ('WEB/' + page); }
  function tag(href) {
    try {
      var u = new URL(href, location.href);
      if (!/(^|\.)wa\.me$|api\.whatsapp\.com$/.test(u.hostname)) return href;
      var t = u.searchParams.get('text') || 'Hola';
      if (/\(Ref: [^)]*\)\s*$/.test(t)) return href;
      u.searchParams.delete('text');
      var base = u.toString();
      return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'text=' + encodeURIComponent(t + ' (Ref: ' + refText() + ')');
    } catch (e) { return href; }
  }
  // Se aplica al hacer clic, así funciona también con botones que se crean después
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href*="wa.me"],a[href*="api.whatsapp.com"]') : null;
    if (a) a.href = tag(a.getAttribute('href'));
  }, true);
  window.elixerWaRef = refText;
})();
