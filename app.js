/* Blutdruck – Foto zur Liste.  Vanilla JS, offline, keine Abhängigkeiten. */
(function () {
  'use strict';

  var STORAGE_KEY = 'blutdruck.eintraege.v1';
  var MAX_DIM = 1400;

  var entries = [];
  var photo = null;        // { canvas, width, height }
  var photoUrl = null;     // object URL of the original file (revoked on new photo)
  var lastResult = null;   // last OCR result (full-photo coordinates)
  var cropRect = null;     // {x, y, w, h} in photo coordinates, or null
  var cropMode = false;
  var drag = null;
  var dragStart = null;
  var editId = null;
  var segMedVal = '';      // 'ja' | 'nein' | ''

  function $(id) { return document.getElementById(id); }

  /* ---------------- storage ---------------- */

  function normalizeEntry(e) {
    return {
      id: String(e.id || (Date.now() + '-' + Math.random().toString(36).slice(2, 8))),
      date: typeof e.date === 'string' ? e.date : '',
      time: typeof e.time === 'string' ? e.time : '',
      sys: Number(e.sys),
      dia: Number(e.dia),
      pulse: (e.pulse === null || e.pulse === undefined || e.pulse === '') ? null : Number(e.pulse),
      med: (e.med === 'ja' || e.med === 'nein') ? e.med : '',
      note: typeof e.note === 'string' ? e.note : '',
      createdAt: e.createdAt || new Date().toISOString()
    };
  }
  function validEntry(e) {
    return e && isFinite(e.sys) && isFinite(e.dia) && e.sys > 0 && e.dia > 0;
  }
  function loadEntries() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      entries = Array.isArray(arr) ? arr.filter(validEntry).map(normalizeEntry) : [];
    } catch (err) { entries = []; }
  }
  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(entries)); }
    catch (err) { toast('Speichern im Browser nicht möglich (privat?)'); }
  }

  /* ---------------- helpers ---------------- */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function nowDateStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function nowTimeStr() {
    var d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var p = iso.split('-');
    if (p.length !== 3) return iso;
    return pad2(parseInt(p[2], 10)) + '.' + pad2(parseInt(p[1], 10)) + '.' + p[0];
  }
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }
  function sortAsc(a, b) {
    var ka = (a.date || '') + ' ' + (a.time || '') + ' ' + (a.createdAt || '');
    var kb = (b.date || '') + ' ' + (b.time || '') + ' ' + (b.createdAt || '');
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  }

  /* ---------------- navigation ---------------- */

  function setView(name) {
    ['erfassen', 'verlauf', 'export', 'hilfe'].forEach(function (v) {
      var el = $('view-' + v);
      if (el) el.classList.toggle('active', v === name);
    });
    var tabs = document.querySelectorAll('#tabs button');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('active', tabs[i].getAttribute('data-view') === name);
    }
    if (name === 'verlauf') renderList();
    if (name === 'export') renderExportInfo();
    window.scrollTo(0, 0);
  }

  /* ---------------- photo + recognition ---------------- */

  function fileToImage(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Bild konnte nicht geladen werden.')); };
      img.src = url;
    });
  }

  function setPhoto(img, url) {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = url;
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    var scale = Math.min(1, MAX_DIM / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    var c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    c.getContext('2d').drawImage(img, 0, 0, cw, ch);
    photo = { canvas: c, width: cw, height: ch };
    cropRect = null;
    cropMode = false;
    drag = null;
    dragStart = null;
    lastResult = null;
    $('photoEmpty').classList.add('hidden');
    $('photoBox').classList.remove('hidden');
    $('btnCrop').textContent = 'Ausschnitt wählen';
    $('photoWrap').classList.remove('cropping');
    drawPhoto();
  }

  function clearPhoto() {
    photo = null;
    if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; }
    lastResult = null;
    cropRect = null;
    cropMode = false;
    $('photoBox').classList.add('hidden');
    $('photoEmpty').classList.remove('hidden');
    $('analysisStatus').classList.add('hidden');
    $('photoWrap').classList.remove('cropping');
  }

  function drawPhoto() {
    if (!photo) return;
    var canvas = $('photoCanvas');
    canvas.width = photo.width;
    canvas.height = photo.height;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(photo.canvas, 0, 0);
    // overlay: one box + label per recognised number (Systolisch / Diastolisch / Puls)
    if (lastResult && lastResult.digits) {
      var labels = { sys: 'Systolisch', dia: 'Diastolisch', pulse: 'Puls' };
      var colors = { sys: '#0f766e', dia: '#1d4ed8', pulse: '#b45309' };
      var groups = {};
      lastResult.digits.forEach(function (d) {
        if (!d.number) return;
        var g = groups[d.number];
        if (!g) g = groups[d.number] = { x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 };
        g.x0 = Math.min(g.x0, d.x0); g.y0 = Math.min(g.y0, d.y0);
        g.x1 = Math.max(g.x1, d.x1); g.y1 = Math.max(g.y1, d.y1);
      });
      Object.keys(groups).forEach(function (key) {
        var g = groups[key], col = colors[key] || '#0f766e', txt = labels[key] || '';
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(3, Math.round(photo.width / 260));
        ctx.strokeRect(g.x0 - 4, g.y0 - 4, (g.x1 - g.x0) + 8, (g.y1 - g.y0) + 8);
        var fs = Math.max(16, Math.round(photo.width * 0.032));
        ctx.font = 'bold ' + fs + 'px -apple-system, Arial, sans-serif';
        var tw = ctx.measureText(txt).width;
        var lx = Math.max(0, Math.min(g.x0 - 4, photo.width - tw - 12));
        var ly = Math.max(fs + 6, g.y0 - 8);
        ctx.fillStyle = col;
        ctx.fillRect(lx, ly - fs - 4, tw + 10, fs + 7);
        ctx.fillStyle = '#fff';
        ctx.fillText(txt, lx + 5, ly - 3);
      });
    }
    // crop selection while dragging / active
    var r = drag || cropRect;
    if (r) {
      ctx.fillStyle = 'rgba(15,118,110,0.18)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = '#0f766e';
      ctx.lineWidth = 3;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
  }

  function setStatus(text, cls) {
    var el = $('analysisStatus');
    if (!text) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden', 'ok', 'warn', 'err');
    if (cls) el.classList.add(cls);
    el.innerHTML = text;
  }

  function recognizePhoto(region) {
    if (!photo) return;
    var rect = region || { x: 0, y: 0, w: photo.width, h: photo.height };
    var c = document.createElement('canvas');
    c.width = rect.w; c.height = rect.h;
    var cctx = c.getContext('2d');
    cctx.drawImage(photo.canvas, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    var data = cctx.getImageData(0, 0, rect.w, rect.h);
    var res;
    try {
      res = BPOcr.recognize(data);
    } catch (err) {
      setStatus('Die Erkennung ist fehlgeschlagen. Bitte Werte eintippen.', 'err');
      return;
    }
    res.digits.forEach(function (d) { d.x0 += rect.x; d.y0 += rect.y; d.x1 += rect.x; d.y1 += rect.y; });
    lastResult = res;
    drawPhoto();
    applyResult(res);
  }

  function applyResult(res) {
    var f = { sys: $('inpSys'), dia: $('inpDia'), pulse: $('inpPulse') };
    if (res.systolic !== null && res.systolic !== undefined) f.sys.value = res.systolic;
    if (res.diastolic !== null && res.diastolic !== undefined) f.dia.value = res.diastolic;
    if (res.pulse !== null && res.pulse !== undefined) f.pulse.value = res.pulse;

    var dtRead = false;
    if (res.day && res.month) {
      var year = res.year || new Date().getFullYear();
      var dstr = year + '-' + pad2(res.month) + '-' + pad2(res.day);
      var dd = new Date(dstr + 'T00:00:00');
      if (!isNaN(dd.getTime()) && dd.getMonth() + 1 === res.month) { $('inpDate').value = dstr; dtRead = true; }
    }
    if (res.hour !== null && res.hour !== undefined && res.minute !== null && res.minute !== undefined) {
      $('inpTime').value = pad2(res.hour) + ':' + pad2(res.minute);
      dtRead = true;
    }

    var haveSys = res.systolic !== null && res.systolic !== undefined;
    var haveDia = res.diastolic !== null && res.diastolic !== undefined;
    var havePulse = res.pulse !== null && res.pulse !== undefined;
    var msg, cls;
    if (haveSys && haveDia && havePulse) {
      if (res.confidence === 'low') {
        msg = 'Werte erkannt (<strong>' + res.systolic + ' / ' + res.diastolic + ' / Puls ' + res.pulse + '</strong>), aber unsicher – bitte prüfen.';
        cls = 'warn';
      } else {
        msg = 'Werte erkannt: <strong>' + res.systolic + ' / ' + res.diastolic + ' / Puls ' + res.pulse + '</strong> – bitte prüfen und bei Bedarf korrigieren.';
        cls = 'ok';
      }
    } else if (haveSys && haveDia) {
      msg = 'Erkannt: <strong>' + res.systolic + ' / ' + res.diastolic + '</strong>. Puls nicht erkannt – bitte eintippen.';
      cls = 'warn';
    } else if (haveSys || haveDia || havePulse) {
      msg = 'Nur teilweise erkannt – bitte alle Werte prüfen und fehlende eintippen.';
      cls = 'warn';
    } else {
      msg = 'Keine Werte erkannt. Bitte die Zahlen von Hand eintippen oder ein neues Foto versuchen (gerade aufnehmen, Display ganz im Bild, scharf).';
      cls = 'err';
    }
    if (dtRead && (haveSys || haveDia)) msg += ' Datum/Uhrzeit vom Display gelesen.';
    setStatus(msg, cls);
  }

  function runRecognition() {
    if (!photo) return;
    setStatus('<span class="spinner"></span>Erkenne Werte …', '');
    $('analysisStatus').classList.remove('hidden');
    // let the browser paint the spinner before the synchronous OCR
    setTimeout(function () {
      recognizePhoto(cropRect);
    }, 40);
  }

  function handleFile(file) {
    if (!file) return;
    setStatus('<span class="spinner"></span>Foto wird geladen …', '');
    $('photoEmpty').classList.add('hidden');
    $('photoBox').classList.remove('hidden');
    $('analysisStatus').classList.remove('hidden');
    fileToImage(file).then(function (r) {
      setPhoto(r.img, r.url);
      $('inpDate').value = nowDateStr();
      $('inpTime').value = nowTimeStr();
      $('inpSys').value = ''; $('inpDia').value = ''; $('inpPulse').value = '';
      setMed('');
      $('formHint').classList.add('hidden');
      runRecognition();
    }).catch(function () {
      $('photoEmpty').classList.remove('hidden');
      $('photoBox').classList.add('hidden');
      toast('Das Foto konnte nicht geladen werden.');
    });
  }

  /* ---------------- crop interaction ---------------- */

  function canvasPoint(ev) {
    var canvas = $('photoCanvas');
    var r = canvas.getBoundingClientRect();
    var x = (ev.clientX - r.left) * (canvas.width / r.width);
    var y = (ev.clientY - r.top) * (canvas.height / r.height);
    return {
      x: Math.max(0, Math.min(canvas.width, x)),
      y: Math.max(0, Math.min(canvas.height, y))
    };
  }

  function normRect(a, b) {
    var x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x: x, y: y, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  }

  function initCropEvents() {
    var canvas = $('photoCanvas');
    canvas.addEventListener('pointerdown', function (ev) {
      if (!cropMode || !photo) return;
      ev.preventDefault();
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) {}
      dragStart = canvasPoint(ev);
      drag = { x: dragStart.x, y: dragStart.y, w: 0, h: 0 };
    });
    canvas.addEventListener('pointermove', function (ev) {
      if (!cropMode || !dragStart) return;
      ev.preventDefault();
      drag = normRect(dragStart, canvasPoint(ev));
      drawPhoto();
    });
    function finish(ev) {
      if (!dragStart) return;
      var rect = normRect(dragStart, canvasPoint(ev));
      dragStart = null;
      drag = null;
      if (rect.w < 20 || rect.h < 20) {
        drawPhoto();
        setStatus('Der Ausschnitt war zu klein. Ziehe einen Rahmen um die Zahlen.', 'warn');
        return;
      }
      cropRect = rect;
      cropMode = false;
      $('photoWrap').classList.remove('cropping');
      $('btnCrop').textContent = 'Ausschnitt ändern';
      drawPhoto();
      runRecognition();
    }
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', function () {
      dragStart = null;
      drag = null;
      drawPhoto();
    });
  }

  /* ---------------- form ---------------- */

  function readIntInput(el) {
    var v = String(el.value || '').replace(/[^0-9]/g, '');
    el.value = v;
    return v === '' ? null : parseInt(v, 10);
  }

  function setMed(val) {
    var btns = document.querySelectorAll('#segMed button');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-val') === val;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    segMedVal = (val === 'ja' || val === 'nein') ? val : '';
  }
  function getMed() { return segMedVal; }

  function showFormHint(text) {
    var el = $('formHint');
    if (!text) { el.classList.add('hidden'); return; }
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function saveEntry() {
    showFormHint('');
    var sys = readIntInput($('inpSys'));
    var dia = readIntInput($('inpDia'));
    var pulse = readIntInput($('inpPulse'));
    if (sys === null || dia === null) {
      showFormHint('Bitte Systolisch und Diastolisch eintragen.');
      return;
    }
    if (sys < 40 || sys > 300) { showFormHint('Systolisch liegt außerhalb des plausiblen Bereichs (40–300).'); return; }
    if (dia < 20 || dia > 200) { showFormHint('Diastolisch liegt außerhalb des plausiblen Bereichs (20–200).'); return; }
    if (pulse !== null && (pulse < 20 || pulse > 250)) { showFormHint('Puls liegt außerhalb des plausiblen Bereichs (20–250).'); return; }
    if (sys <= dia) { showFormHint('Systolisch muss größer als Diastolisch sein – bitte prüfen.'); return; }

    var date = $('inpDate').value || nowDateStr();
    var time = $('inpTime').value || nowTimeStr();
    var med = getMed();
    var note = ($('inpNote').value || '').trim();

    if (editId) {
      var e = entries.filter(function (x) { return x.id === editId; })[0];
      if (e) {
        e.date = date; e.time = time; e.sys = sys; e.dia = dia; e.pulse = pulse; e.med = med; e.note = note;
      }
    } else {
      entries.push({
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        date: date, time: time, sys: sys, dia: dia, pulse: pulse, med: med, note: note,
        createdAt: new Date().toISOString()
      });
    }
    var savedId = editId || entries[entries.length - 1].id;
    persist();
    resetForm();
    renderList();
    renderExportInfo();
    setView('verlauf');
    toast('Gespeichert');
    syncEntry(savedId, 'In die Tabelle eingetragen');
  }

  function resetForm() {
    editId = null;
    $('editBanner').classList.add('hidden');
    $('inpSys').value = ''; $('inpDia').value = ''; $('inpPulse').value = ''; $('inpNote').value = '';
    setMed('');
    $('inpDate').value = nowDateStr();
    $('inpTime').value = nowTimeStr();
    showFormHint('');
    clearPhoto();
  }

  function startEdit(id) {
    var e = entries.filter(function (x) { return x.id === id; })[0];
    if (!e) return;
    editId = id;
    clearPhoto();
    $('inpSys').value = e.sys;
    $('inpDia').value = e.dia;
    $('inpPulse').value = e.pulse === null ? '' : e.pulse;
    $('inpDate').value = e.date;
    $('inpTime').value = e.time;
    $('inpNote').value = e.note || '';
    setMed(e.med || '');
    showFormHint('');
    $('editBanner').classList.remove('hidden');
    setView('erfassen');
    window.scrollTo(0, 0);
  }

  function deleteEntry(id) {
    var e = entries.filter(function (x) { return x.id === id; })[0];
    if (!e) return;
    if (!window.confirm('Eintrag ' + e.sys + '/' + e.dia + ' vom ' + fmtDate(e.date) + ' wirklich löschen?')) return;
    entries = entries.filter(function (x) { return x.id !== id; });
    persist();
    if (editId === id) resetForm();
    renderList();
    renderExportInfo();
    toast('Gelöscht');
    syncEntry(id, 'Auch in der Tabelle gelöscht');
  }

  /* ---------------- Google Tabelle ---------------- */

  function syncEntry(id, doneText) {
    if (!BPSync.status().connected) return;
    BPSync.touch(id).then(function () {
      toast(BPSync.isPending(id) ? 'Tabelle folgt, sobald sie erreichbar ist' : doneText);
    });
  }

  function setSheetStatus(text, cls) {
    var el = $('sheetStatus');
    el.className = 'status' + (text ? '' : ' hidden') + (cls ? ' ' + cls : '');
    el.textContent = text;
  }

  function renderSheet() {
    var s = BPSync.status();
    $('sheetOff').classList.toggle('hidden', s.connected);
    $('sheetOn').classList.toggle('hidden', !s.connected);
    $('lnkSheet').classList.toggle('hidden', !s.sheetUrl);
    if (s.sheetUrl) $('lnkSheet').href = s.sheetUrl; else $('lnkSheet').removeAttribute('href');
    $('btnSheetRetry').classList.toggle('hidden', !s.pending || s.busy);
    if (!s.connected) setSheetStatus('', '');
    else if (s.busy) setSheetStatus('Trage Messungen ein …', '');
    else if (s.pending) {
      setSheetStatus((s.pending === 1 ? '1 Änderung wartet' : s.pending + ' Änderungen warten') +
        ' auf die Übertragung. ' + (s.error || ''), 'warn');
    } else setSheetStatus('Verbunden. Alle Messungen stehen in der Tabelle.', 'ok');
    renderList();
  }

  function connectSheet() {
    var btn = $('btnSheetConnect');
    btn.disabled = true;
    setSheetStatus('Verbinde …', '');
    BPSync.connect($('inpSheetUrl').value).then(function () {
      $('inpSheetUrl').value = '';
    }, function (err) { setSheetStatus(err.message, 'err'); }).then(function () { btn.disabled = false; });
  }

  /* ---------------- render list ---------------- */

  function renderList() {
    var list = $('entryList');
    list.innerHTML = '';
    var sorted = entries.slice().sort(sortAsc).reverse();
    $('emptyList').classList.toggle('hidden', sorted.length > 0);

    sorted.forEach(function (e) {
      var card = document.createElement('div');
      card.className = 'entry';
      card.setAttribute('data-id', e.id);

      var vals = document.createElement('div');
      vals.className = 'vals';
      vals.innerHTML = e.sys + '/' + e.dia + '<small>mmHg</small>' +
        (e.pulse !== null ? ' &nbsp;·&nbsp; Puls ' + e.pulse + '<small>/min</small>' : '');
      card.appendChild(vals);

      var meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = fmtDate(e.date) + ', ' + (e.time || '') + ' Uhr';
      card.appendChild(meta);

      if (BPSync.isPending(e.id)) {
        var wait = document.createElement('div');
        wait.className = 'meta';
        wait.textContent = 'Noch nicht in der Tabelle';
        card.appendChild(wait);
      }

      if (e.med) {
        var med = document.createElement('div');
        med.className = 'med' + (e.med === 'ja' ? ' yes' : '');
        med.textContent = 'Tablette: ' + (e.med === 'ja' ? 'ja' : 'nein');
        card.appendChild(med);
      }

      if (e.note) {
        var note = document.createElement('div');
        note.className = 'note';
        note.textContent = e.note;
        card.appendChild(note);
      }

      var actions = document.createElement('div');
      actions.className = 'actions';
      var bEdit = document.createElement('button');
      bEdit.type = 'button'; bEdit.textContent = 'Bearbeiten';
      bEdit.addEventListener('click', function () { startEdit(e.id); });
      var bDel = document.createElement('button');
      bDel.type = 'button'; bDel.textContent = 'Löschen'; bDel.className = 'del';
      bDel.addEventListener('click', function () { deleteEntry(e.id); });
      actions.appendChild(bEdit); actions.appendChild(bDel);
      card.appendChild(actions);

      list.appendChild(card);
    });

    var stats = $('statsLine');
    if (!sorted.length) { stats.textContent = ''; return; }
    var recent = sorted.slice(0, 7);
    var s = 0, d = 0, p = 0, pn = 0;
    recent.forEach(function (e) { s += e.sys; d += e.dia; if (e.pulse !== null) { p += e.pulse; pn++; } });
    var txt = entries.length + (entries.length === 1 ? ' Eintrag' : ' Einträge');
    if (entries.length > 1) {
      txt += ' · Durchschnitt letzte ' + recent.length + ': ' +
        Math.round(s / recent.length) + '/' + Math.round(d / recent.length) +
        (pn ? ', Puls ' + Math.round(p / pn) : '');
    }
    stats.textContent = txt;
  }

  /* ---------------- export ---------------- */

  function exportRows() {
    var sorted = entries.slice().sort(sortAsc);
    var rows = [['Datum', 'Uhrzeit', 'Systolisch', 'Diastolisch', 'Puls', 'Tabletteneinnahme', 'Notiz']];
    sorted.forEach(function (e) {
      rows.push([
        fmtDate(e.date), e.time || '', e.sys, e.dia,
        e.pulse === null ? '' : e.pulse,
        e.med === 'ja' ? 'Ja' : e.med === 'nein' ? 'Nein' : '',
        e.note || ''
      ]);
    });
    return rows;
  }

  function renderExportInfo() {
    var n = entries.length;
    $('exportCount').textContent = n === 0 ? 'Keine Einträge vorhanden.' :
      n + (n === 1 ? ' Eintrag bereit zum Export.' : ' Einträge bereit zum Export.');
    $('btnXlsx').disabled = n === 0;
    $('btnCsv').disabled = n === 0;
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 15000);
  }

  function exportXlsx() {
    if (!entries.length) return;
    var blob = BPXlsx.build(exportRows(), { sheetName: 'Blutdruck', colWidths: [12, 10, 12, 12, 8, 18, 44] });
    downloadBlob(blob, 'Blutdruck-Messwerte.xlsx');
    toast('Excel-Datei erstellt');
  }

  function csvField(v) {
    var s = String(v === null || v === undefined ? '' : v);
    if (/[";\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportCsv() {
    if (!entries.length) return;
    var rows = exportRows();
    var csv = '\ufeff' + rows.map(function (r) { return r.map(csvField).join(';'); }).join('\r\n') + '\r\n';
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, 'Blutdruck-Messwerte.csv');
    toast('CSV-Datei erstellt');
  }

  /* ---------------- init ---------------- */

  function init() {
    loadEntries();
    if (!Array.isArray(entries)) entries = [];

    $('inpDate').value = nowDateStr();
    $('inpTime').value = nowTimeStr();

    // tabs
    var tabs = document.querySelectorAll('#tabs button');
    for (var i = 0; i < tabs.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () { setView(btn.getAttribute('data-view')); });
      })(tabs[i]);
    }
    $('btnHelp').addEventListener('click', function () { setView('hilfe'); });

    // photo inputs
    $('btnCamera').addEventListener('click', function () { $('fileCamera').click(); });
    $('btnGallery').addEventListener('click', function () { $('fileGallery').click(); });
    ['fileCamera', 'fileGallery'].forEach(function (id) {
      $(id).addEventListener('change', function (ev) {
        var file = ev.target.files && ev.target.files[0];
        ev.target.value = '';
        handleFile(file);
      });
    });

    $('btnRemovePhoto').addEventListener('click', function () {
      clearPhoto();
      $('inpSys').value = ''; $('inpDia').value = ''; $('inpPulse').value = '';
      setStatus('', '');
    });
    $('btnRetry').addEventListener('click', function () { runRecognition(); });
    $('btnCrop').addEventListener('click', function () {
      if (!photo) return;
      cropMode = !cropMode;
      cropRect = null;
      drag = null;
      $('photoWrap').classList.toggle('cropping', cropMode);
      $('btnCrop').textContent = cropMode ? 'Abbrechen' : 'Ausschnitt wählen';
      if (cropMode) {
        setStatus('Ziehe mit dem Finger einen Rahmen um die Zahlen im Display.', '');
        drawPhoto();
      } else {
        drawPhoto();
      }
    });

    initCropEvents();

    // numeric inputs: digits only
    ['inpSys', 'inpDia', 'inpPulse'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        this.value = this.value.replace(/[^0-9]/g, '').slice(0, 3);
        showFormHint('');
      });
    });
    ['inpDate', 'inpTime', 'inpNote'].forEach(function (id) {
      $(id).addEventListener('input', function () { showFormHint(''); });
    });

    // Tabletteneinnahme: Ja / Nein, erneutes Tippen hebt die Auswahl auf
    var medBtns = document.querySelectorAll('#segMed button');
    for (var j = 0; j < medBtns.length; j++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          var val = btn.getAttribute('data-val');
          setMed(segMedVal === val ? '' : val);
          showFormHint('');
        });
      })(medBtns[j]);
    }

    $('btnSave').addEventListener('click', saveEntry);
    $('btnClearForm').addEventListener('click', function () { resetForm(); });
    $('btnCancelEdit').addEventListener('click', function () { resetForm(); });

    $('btnXlsx').addEventListener('click', exportXlsx);
    $('btnCsv').addEventListener('click', exportCsv);

    $('btnSheetConnect').addEventListener('click', connectSheet);
    $('btnSheetRetry').addEventListener('click', function () { BPSync.flush(); });
    $('btnSheetOff').addEventListener('click', function () {
      if (window.confirm('Verbindung trennen? Die Tabelle und die Messungen auf dem iPhone bleiben erhalten.')) BPSync.disconnect();
    });
    BPSync.init({ entries: function () { return entries; }, onChange: renderSheet });

    renderList();
    renderExportInfo();

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () { /* offline shell is optional */ });
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
