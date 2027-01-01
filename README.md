# Blutdruck – Foto zur Liste (Web-App / PWA)

Mobile Web-App für das iPhone (Safari): Foto vom Display eines Blutdruckmessgeräts
aufnehmen, Systolisch/Diastolisch/Puls (und – wenn das Gerät sie anzeigt – Datum/Uhrzeit)
automatisch erkennen, in einer Liste speichern und als echte Excel-Datei (`.xlsx`) oder
CSV exportieren.

Alles läuft lokal im Browser: keine Anmeldung, kein API-Key, keine Server-Verbindung,
keine Übertragung von Gesundheitsdaten. Die Werte werden immer in editierbaren Feldern
angezeigt und können von Hand korrigiert werden.

## Dateien

| Datei | Zweck |
|---|---|
| `index.html` | Oberfläche (Erfassen, Verlauf, Export, Anleitung) |
| `app.js` | Logik: Foto, Liste (localStorage), Export, Bedienung |
| `ocr.js` | Offline-Erkennung der Siebensegment-Ziffern (Canvas/JS, ohne Abhängigkeiten) |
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

Nach Änderungen am Code in `sw.js` die Versionsnummer (`blutdruck-v4`) hochzählen, damit das
iPhone die neue Fassung lädt.

## Auf dem iPhone

1. Seite in **Safari** öffnen.
2. **Erfassen → „Foto aufnehmen“**: Display fotografieren (ganze Zahlen, scharf, möglichst gerade).
3. Werte prüfen/korrigieren, **Tabletteneinnahme** (Ja/Nein) wählen → **Speichern**.
4. **Verlauf**: bearbeiten oder löschen.
5. **Export**: „Excel-Datei (.xlsx)“ → Datei landet in *Dateien → Downloads*.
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

Die Messwerte liegen nur im Browser-Speicher dieses iPhones. Wer die Website-Daten in Safari
löscht oder das Gerät wechselt, verliert sie. Deshalb regelmäßig die Excel-Datei exportieren.
Sie enthält jedes Mal alle Einträge. Einlesen kann die App eine vorhandene Excel-Datei nicht.

## Excel-Export

Spalten: **Datum** (`TT.MM.JJJJ`), **Uhrzeit** (`HH:MM`), **Systolisch**, **Diastolisch**,
**Puls**, **Tabletteneinnahme** (`Ja`/`Nein`, leer wenn nicht gewählt), **Notiz** – sortiert
nach Datum und Uhrzeit. Systolisch/Diastolisch/Puls sind Zahlen, alle übrigen Spalten Text. Die Datei ist eine echte `.xlsx` (Blatt „Blutdruck“)
und öffnet sich in Excel, Numbers, LibreOffice und Google Sheets.
