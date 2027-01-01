/**
 * Blutdruck – nimmt Messungen aus der Web-App an und schreibt sie in diese Tabelle.
 * Einrichtung: siehe README, Abschnitt „Google Tabelle verbinden“.
 *
 * Das Skript kann nur schreiben. Gespeicherte Messwerte gibt es nie heraus.
 * Zugriff nur auf diese eine Tabelle:
 * @OnlyCurrentDoc
 */
var BLATT = 'Blutdruck';
var KOPF = ['Datum', 'Uhrzeit', 'Systolisch', 'Diastolisch', 'Puls', 'Tabletteneinnahme', 'Notiz', 'ID'];
var ID_SPALTE = 8;

function doGet() {
  return antwort_({ ok: true, app: 'blutdruck' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var daten = JSON.parse(e.postData.contents);
    if (daten.app !== 'blutdruck') throw new Error('Unbekannte Anfrage');
    var eintraege = Array.isArray(daten.entries) ? daten.entries.slice(0, 200) : [];
    var geloescht = Array.isArray(daten.deleted) ? daten.deleted.slice(0, 200) : [];
    var blatt = blatt_();
    var fertig = [];

    geloescht.forEach(function (id) {
      if (!gueltigeId_(id)) return;
      var zeile = zeileZuId_(blatt, id);
      if (zeile) blatt.deleteRow(zeile);
      fertig.push(id);
    });

    eintraege.forEach(function (m) {
      if (!gueltig_(m)) return;
      var zeile = zeileZuId_(blatt, m.id) || blatt.getLastRow() + 1;
      // Formate zuerst setzen, damit Datum und Uhrzeit als echte Werte ankommen
      blatt.getRange(zeile, 1, 1, KOPF.length)
        .setNumberFormats([['dd.mm.yyyy', 'hh:mm', '0', '0', '0', '@', '@', '@']])
        .setValues([[
          m.date, m.time, m.sys, m.dia, m.pulse === null ? '' : m.pulse,
          m.med === 'ja' ? 'Ja' : m.med === 'nein' ? 'Nein' : '',
          text_(m.note), m.id
        ]]);
      fertig.push(m.id);
    });

    var zeilen = blatt.getLastRow() - 1;
    if (eintraege.length && zeilen > 1) {
      blatt.getRange(2, 1, zeilen, blatt.getLastColumn())
        .sort([{ column: 1, ascending: true }, { column: 2, ascending: true }]);
    }
    SpreadsheetApp.flush();
    return antwort_({ ok: true, app: 'blutdruck', done: fertig, sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl() });
  } catch (err) {
    return antwort_({ ok: false, app: 'blutdruck', error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function blatt_() {
  var mappe = SpreadsheetApp.getActiveSpreadsheet();
  var blatt = mappe.getSheetByName(BLATT);
  if (!blatt) blatt = mappe.insertSheet(BLATT, 0);
  if (blatt.getLastRow() === 0) {
    blatt.getRange(1, 1, 1, KOPF.length).setValues([KOPF]).setFontWeight('bold');
    blatt.setFrozenRows(1);
    blatt.hideColumns(ID_SPALTE);
    return blatt;
  }
  var kopf = blatt.getRange(1, 1, 1, KOPF.length).getValues()[0];
  if (kopf.join('|') !== KOPF.join('|')) {
    throw new Error('Das Blatt „' + BLATT + '“ hat andere Spalten als erwartet. Bitte umbenennen, dann legt die App ein neues an.');
  }
  return blatt;
}

function zeileZuId_(blatt, id) {
  var anzahl = blatt.getLastRow() - 1;
  if (anzahl < 1) return 0;
  var ids = blatt.getRange(2, ID_SPALTE, anzahl, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}

function gueltigeId_(id) { return typeof id === 'string' && /^[0-9A-Za-z-]{5,60}$/.test(id); }
function zahl_(v, min, max) { return typeof v === 'number' && v % 1 === 0 && v >= min && v <= max; }
function gueltig_(m) {
  return m && gueltigeId_(m.id) &&
    /^\d{4}-\d{2}-\d{2}$/.test(m.date) && /^\d{2}:\d{2}$/.test(m.time) &&
    zahl_(m.sys, 40, 300) && zahl_(m.dia, 20, 200) && (m.pulse === null || zahl_(m.pulse, 20, 250));
}
// Notizen wie „=1+1“ sollen Text bleiben und keine Formel werden
function text_(v) {
  var s = String(v || '').slice(0, 200);
  return /^[=+]/.test(s) ? "'" + s : s;
}
function antwort_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
