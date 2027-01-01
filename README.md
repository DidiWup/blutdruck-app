# Blutdruck – Foto zur Liste (Web-App / PWA)

Mobile Web-App für das iPhone (Safari): Foto vom Display eines Blutdruckmessgeräts
aufnehmen, Systolisch/Diastolisch/Puls (und – wenn das Gerät sie anzeigt – Datum/Uhrzeit)
automatisch erkennen, in einer Liste speichern und direkt in eine Google Tabelle eintragen.
Eine Excel-Datei (`.xlsx`) oder CSV lässt sich zusätzlich herunterladen.

Die Erkennung läuft lokal im Browser, das Foto verlässt das iPhone nie. Messwerte werden nur
übertragen, wenn eine Google Tabelle verbunden ist, und dann nur dorthin. Die Werte werden immer in editierbaren Feldern
angezeigt und können von Hand korrigiert werden.

## Dateien

| Datei | Zweck |
|---|---|
| `index.html` | Oberfläche (Erfassen, Verlauf, Export, Anleitung) |
| `app.js` | Logik: Foto, Liste (localStorage), Export, Bedienung |
| `ocr.js` | Offline-Erkennung der Siebensegment-Ziffern (Canvas/JS, ohne Abhängigkeiten) |
| `sync.js` | Überträgt Messungen in die Google Tabelle, mit Warteschlange für Zeiten ohne Netz |
| `google-tabelle/Code.gs` | Skript für die Google Tabelle, nimmt die Messungen entgegen |
| `xlsx.js` | Kleiner XLSX-Generator (echte `.xlsx` mit ZIP/Office Open XML) |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA: Installieren auf dem Home-Bildschirm, Offline-Betrieb |

## Online stellen mit GitHub Pages

Die App ist eine reine Statik-Seite und braucht keinen Server-Code.

1. Im Repository: **Settings → Pages**.
2. Unter „Build and deployment“: **Deploy from a branch**, Branch `main`, Ordner `/ (root)`, **Save**.
3. Nach ein bis zwei Minuten ist die App unter `https://didiwup.github.io/blutdruck-app/` erreichbar.

Im kostenlosen GitHub-Tarif geht das nur mit einem öffentlichen Repository. Öffentlich ist dann
der Programmcode; Messwerte und Fotos bleiben im Browser des iPhones.

Lokal testen:

```bash
python3 -m http.server 8787 --directory .
# dann http://localhost:8787 öffnen
```

Nach Änderungen am Code in `sw.js` die Versionsnummer (`blutdruck-v5`) hochzählen, damit das
iPhone die neue Fassung lädt.

## Google Tabelle verbinden

Einmalig, am besten am Mac, rund fünf Minuten:

1. Neue Tabelle anlegen: <https://sheets.new>
2. **Erweiterungen → Apps Script** öffnen, den vorhandenen Inhalt löschen, den Inhalt von
   [`google-tabelle/Code.gs`](google-tabelle/Code.gs) einfügen und speichern.
3. **Bereitstellen → Neue Bereitstellung**, Typ **Web-App** wählen:
   - Ausführen als: **Ich**
   - Zugriff: **Jeder** (nicht „Jeder mit Google-Konto“)
4. **Bereitstellen**, Zugriff erlauben. Google warnt vor einer nicht überprüften App. Das ist
   das eben eingefügte eigene Skript: **Erweitert → Zu … wechseln**.
5. Die **Web-App-URL** (endet auf `/exec`) kopieren und aufs iPhone bringen.
6. In der App unter **Tabelle** einfügen und **Verbinden** antippen. Vorhandene Messungen
   werden nachgetragen.

Wissenswertes:

- **Die Web-App-URL geheim halten.** Wer sie kennt, kann Zeilen eintragen und mit bekannter ID
  ändern. Messwerte herausgeben kann das Skript nicht. Die URL gehört nicht in dieses Repository.
- Ändern und Löschen in der App wirkt auch in der Tabelle, umgekehrt nicht.
- Spalte H enthält die ausgeblendete ID. Die Spalten A bis H bitte so lassen, ab Spalte I ist Platz
  für Eigenes.
- Safari und die App auf dem Home-Bildschirm speichern getrennt. Dort verbinden, wo gemessen wird.
- Als Excel-Datei: in Google Tabellen **Datei → Herunterladen → Microsoft Excel (.xlsx)**.

## Auf dem iPhone

1. Seite in **Safari** öffnen.
2. **Erfassen → „Foto aufnehmen“**: Display fotografieren (ganze Zahlen, scharf, möglichst gerade).
3. Werte prüfen/korrigieren, **Tabletteneinnahme** (Ja/Nein) wählen → **Speichern**.
4. **Verlauf**: bearbeiten oder löschen.
5. **Tabelle**: Google Tabelle öffnen oder eine Excel-Datei herunterladen (landet in *Dateien → Downloads*).
6. **Zum Home-Bildschirm**: Safari → Teilen-Symbol → „Zum Home-Bildschirm“ → „Hinzufügen“.

## Tipps zur Erkennung

- Das Display soll vollständig im Bild und scharf sein; schräge Aufnahmen funktionieren,
  aber gerade ist besser.
- Klappt die Automatik nicht, „Ausschnitt wählen“ antippen und einen Rahmen um die Zahlen ziehen.
- Die Erkennung ist für Siebensegment-Anzeigen der üblichen Blutdruckmessgeräte gebaut
  (dunkle Ziffern auf hellem LCD oder helle Ziffern auf dunklem/beleuchtetem LCD).
- Datum/Uhrzeit werden nur übernommen, wenn das Display sie klar anzeigt (z. B. `15.11 07:32`);
  sonst wird die Aufnahmezeit vorbelegt. Beides ist jederzeit änderbar.
- Auch dunkle, nicht beleuchtete Displays (z. B. visocor OM50 bei wenig Licht) werden erkannt:
  Scheitern die Standardverfahren, schaltet die App auf eine lokal kontrastnormierte
  Erkennung um.
- Anzeigen mit sichtbaren Lücken zwischen den Segmenten werden ebenfalls erkannt. Mehrere
  Verfahren stimmen über das Ergebnis ab; bei Widerspruch meldet die App „unsicher“.

## Daten sichern

Ohne verbundene Google Tabelle liegen die Messwerte nur im Browser-Speicher dieses iPhones. Wer die Website-Daten in Safari
löscht oder das Gerät wechselt, verliert sie. Deshalb regelmäßig die Excel-Datei exportieren.
Sie enthält jedes Mal alle Einträge. Einlesen kann die App eine vorhandene Excel-Datei nicht.

## Excel-Export

Spalten: **Datum** (`TT.MM.JJJJ`), **Uhrzeit** (`HH:MM`), **Systolisch**, **Diastolisch**,
**Puls**, **Tabletteneinnahme** (`Ja`/`Nein`, leer wenn nicht gewählt), **Notiz** – sortiert
nach Datum und Uhrzeit. Systolisch/Diastolisch/Puls sind Zahlen, alle übrigen Spalten Text. Die Datei ist eine echte `.xlsx` (Blatt „Blutdruck“)
und öffnet sich in Excel, Numbers, LibreOffice und Google Sheets.
