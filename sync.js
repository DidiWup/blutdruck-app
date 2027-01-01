/* BPSync – schreibt jede Messung direkt in eine Google Tabelle.
 * Ohne Netz bleiben Änderungen in einer Warteschlange und werden später nachgetragen.
 * Die Adresse der Tabelle liegt nur im Speicher dieses Browsers, nie im Programmcode.
 */
(function (root) {
  'use strict';
  var KEY = 'blutdruck.tabelle.v1';
  var BATCH = 100;
  var URL_RE = /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/;

  var state = load();
  var running = null;
  var counter = 0;
  var getEntries = function () { return []; };
  var notify = function () {};

  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* leer */ }
    s = s || {};
    return {
      url: URL_RE.test(s.url || '') ? s.url : '',
      sheetUrl: s.sheetUrl || '',
      pending: s.pending || {},          // id -> Änderungsmarke
      error: s.error || ''
    };
  }
  function store() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* privat */ } }
  function changed() { store(); notify(); }
  function mark(id) { state.pending[id] = Date.now() + '-' + (++counter); }

  function post(url, body) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 30000);
    // text/plain: Apps Script beantwortet keine CORS-Voranfragen
    return fetch(url, {
      method: 'POST', body: JSON.stringify(body), signal: ctrl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, credentials: 'omit'
    }).then(function (res) { return res.json(); })
      .then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
  }

  function sendBatch() {
    var url = state.url;
    var ids = Object.keys(state.pending).slice(0, BATCH);
    if (!url || !ids.length) return Promise.resolve(true);
    var marks = {}, byId = {};
    getEntries().forEach(function (e) { byId[e.id] = e; });
    var body = { app: 'blutdruck', entries: [], deleted: [] };
    ids.forEach(function (id) {
      marks[id] = state.pending[id];
      var e = byId[id];
      if (e) body.entries.push({ id: e.id, date: e.date, time: e.time, sys: e.sys, dia: e.dia, pulse: e.pulse, med: e.med, note: e.note });
      else body.deleted.push(id);
    });
    return post(url, body).then(function (r) {
      if (state.url !== url) return false;      // inzwischen getrennt oder neu verbunden
      if (!r || r.app !== 'blutdruck') throw new Error('Diese Adresse gehört nicht zum Blutdruck-Skript.');
      if (!r.ok) throw new Error(r.error || 'Unbekannter Fehler');
      var done = r.done || [];
      // nur abhaken, was seit dem Absenden nicht erneut geändert wurde
      done.forEach(function (id) { if (state.pending[id] === marks[id]) delete state.pending[id]; });
      if (/^https:\/\/docs\.google\.com\//.test(r.sheetUrl || '')) state.sheetUrl = r.sheetUrl;
      if (done.length < ids.length) throw new Error('Die Tabelle hat ' + (ids.length - done.length) + ' Messung(en) nicht angenommen.');
      state.error = '';
      store();
      return sendBatch();
    });
  }

  function flush() {
    if (running) return running;
    if (!state.url || !Object.keys(state.pending).length) return Promise.resolve(!!state.url);
    running = sendBatch().then(function (ok) { return ok; }, function (err) {
      var network = err instanceof TypeError || err instanceof SyntaxError || (err && err.name === 'AbortError');
      state.error = !network ? err.message
        : navigator.onLine === false ? 'Gerade kein Internet.'
        : 'Die Tabelle antwortet nicht. Ist bei der Bereitstellung „Zugriff: Jeder“ gewählt?';
      return false;
    }).then(function (ok) { running = null; changed(); return ok; });
    notify();
    return running;
  }

  root.BPSync = {
    init: function (opts) {
      getEntries = opts.entries; notify = opts.onChange;
      window.addEventListener('online', flush);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(); });
      notify();
      flush();
    },
    connect: function (url) {
      url = String(url || '').trim();
      if (/\/dev$/.test(url)) return Promise.reject(new Error('Das ist die Test-Adresse. Bitte die Web-App-URL nehmen, die auf /exec endet.'));
      if (!URL_RE.test(url)) return Promise.reject(new Error('Das ist keine Web-App-URL. Sie beginnt mit https://script.google.com/ und endet auf /exec.'));
      // erst prüfen, dann übernehmen
      return post(url, { app: 'blutdruck', entries: [], deleted: [] }).then(function (r) {
        if (!r || r.app !== 'blutdruck') throw new Error('Diese Adresse gehört nicht zum Blutdruck-Skript.');
        if (!r.ok) throw new Error(r.error || 'Unbekannter Fehler');
        state = { url: url, sheetUrl: r.sheetUrl && /^https:\/\/docs\.google\.com\//.test(r.sheetUrl) ? r.sheetUrl : '', pending: {}, error: '' };
        getEntries().forEach(function (e) { mark(e.id); });   // vorhandene Messungen nachtragen
        changed();
        return (running || Promise.resolve()).then(flush);
      }, function () {
        throw new Error(navigator.onLine === false ? 'Gerade kein Internet.'
          : 'Keine Antwort von dieser Adresse. Ist bei der Bereitstellung „Zugriff: Jeder“ gewählt?');
      });
    },
    disconnect: function () { state = { url: '', sheetUrl: '', pending: {}, error: '' }; changed(); },
    touch: function (id) { if (!state.url) return Promise.resolve(false); mark(id); store(); return (running || Promise.resolve()).then(flush); },
    flush: flush,
    status: function () {
      return { connected: !!state.url, sheetUrl: state.sheetUrl, pending: Object.keys(state.pending).length, busy: !!running, error: state.error };
    },
    isPending: function (id) { return !!state.url && !!state.pending[id]; }
  };
})(self);
