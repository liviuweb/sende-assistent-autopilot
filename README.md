# Sende-Assistent v6

Web-App, die OBS Studio **im Hintergrund** über obs-websocket v5 einrichtet und danach als
Bildmischer- und Tonpult-Ersatz dient. Die Person arbeitet nur im Assistenten, nie in OBS.
Projekt „Heavy Duty → Easy Access“, TH Köln.

v3 setzt die Punkte aus dem Statusgespräch vom 20.11.2026 um (siehe unten).
v3.1 (21.11.2026) ergänzt den **Autopiloten** und macht den Live-Betrieb robust für echte Sendungen.
v5 (21.11.2026) sichert das **Streamen** ab, misst das **Übersprechen** für die Kamera-Automatik und bringt ein **Paket für Nutzungstests** mit.
v6 (01.12.2026) macht aus dem Sendeplan im Live-Schritt den **Show-Autopiloten** und bringt eine fertige Demo-Show mit, die er von selbst fährt.

## Neu in v6: Show-Autopilot

Aus dem Gespräch: „Hier wäre die Position vom Autopiloten, wo man nur auf Weiter drückt … der geht die Sendung komplett durch den Sendeplan von oben nach unten … mit dem Timer … oder ein Häkchen, ob er automatisch die Szenen wechselt.“

| Funktion | Was passiert |
|---|---|
| **Eigene Leiste „Show-Autopilot“** | Über dem Sendeplan, mit zwei Modi: **„Weiter“ von Hand** (der Plan sagt, was kommt, die Person entscheidet, wann) oder **Autopilot fährt** (wechselt nach der geplanten Zeit, Clips nach ihrem Ende). Umschalten jederzeit, auch per Taste **A**. Die Leiste sagt in einem Satz, was als Nächstes passiert: „Wechsel zu ‚Runde 1‘ in 0:10“. |
| **Vorschau „Dann“** | Unter „Als Nächstes“ steht, was der Autopilot beim nächsten Punkt in OBS tut: Bild, Mikros an/stumm, Musik aus/leise/laut, Bauchbinde, Kamera folgt Sprecher, „weiter, wenn der Clip endet“. |
| **Anhalten / Fortsetzen** | Knopf oder Taste **P**. Die Restzeit bleibt stehen (Uhr und Balken gelb), der Punkt läuft weiter, bis die Person fortsetzt oder selbst „Weiter“ drückt. |
| **Eingreifen** | Schneidet die Person selbst (Taste 1–9, Klick), bleibt der Autopilot an und macht beim nächsten Punkt im Plan weiter – mit Hinweis. Stummschalten, Effekte und Bauchbinden gehen wie bisher von Hand. |
| **Ende des Plans** | Neuer Haken im Ablaufplan: „Am Ende die Sendung selbst beenden“. Dann kündigt der Autopilot das Ende 10 s vorher an („Nicht beenden“ hält die Sendung offen) und beendet sie; danach kommen wie gewohnt die Statistiken. Ohne Haken: Hinweis, die Sendung von Hand zu beenden. |
| **Demo „Show-Autopilot ansehen“** | Neue Karte auf der Startseite unter „Demo starten“: eine fertig eingerichtete Quizshow (3 Kameras inkl. Folien, 2 Mikros, Logo, Bauchbinden, Intro- und Werbeclip, Musik, Richtig/Falsch-Effekte, 7 Punkte). Nach rund 10 s ist sie auf Aufnahme, der Autopilot fährt sie in knapp 2 Minuten durch und beendet sie selbst. Die eigene gespeicherte Einrichtung bleibt dabei unangetastet. |
| **Statistik** | Im Ergebnis zusätzlich „Eingriffe / Pausen beim Autopiloten“, im Protokoll `autopilot`, `autopilot_pause`, `autopilot_fortsetzen`, `autopilot_eingriff`, `plan_ende`, `autopilot_beendet`. |

Was schon vorher zum Autopiloten gehörte und bleibt: Ablaufplan-Vorlagen (Vorlesung, Talk, Quizshow) und CSV, Mikros stumm/an je Punkt, Musik je Punkt, Bauchbinde je Punkt, Kamera folgt Sprecher je Punkt, Clips als Szenen mit Ende-Ereignis aus OBS, Zeitkonto, Effekte per Taste (R/F).

## Neu in v5

| Funktion | Was passiert |
|---|---|
| **Live erst, wenn OBS es bestätigt** | OBS nimmt „Stream starten“ auch ohne erreichbaren Server an und bricht 0,3 s später ab (im Test mit OBS 30 beobachtet). v3 hätte dann „ON AIR“ gezeigt. Jetzt wartet der Assistent auf die Bestätigung von OBS; klappt es nicht, erklärt er, was zu prüfen ist (Server, Key, Freischaltung), und stellt Mikros und Bild wie vorher her. |
| **Plattform weg / Stream abgebrochen** | Reißt die Verbindung zur Plattform ab, zeigt ein rotes Band „die Zuschauer sehen gerade nichts“ – bis OBS neu verbunden hat (mit Dauer im Protokoll). Wird der Stream beendet, ohne dass man „Sendung beenden“ gedrückt hat, gibt es „Neu starten“. |
| **Übersprechen messen** | In Schritt 3: 15 s Gesprächsprobe, die Leute reden einfach abwechselnd. Der Assistent misst je Mikropaar, wie laut die eine Stimme im anderen Mikro ankommt – nach der Filterkette, also so, wie die Automatik es sieht. Daraus folgt der Vorsprung der Kamera-Automatik (gemessener Abstand − 3 dB, 2–6 dB). Unter 5 dB schaltet der Ablaufplan die Automatik nicht selbst ein. Ergebnis im Startcheck und in der Übersicht. |
| **Aufgaben für den Nutzungstest** | Testleiter-Modus mit Aufgabenkarte unten links: „Vorlesung aufzeichnen“ (10 Aufgaben) und „Talk mit Gast streamen“ (9). Der Assistent erkennt selbst, wann eine Aufgabe erledigt ist (z. B. „Folien groß, du klein“ erst, wenn wirklich eine solche Szene existiert); die Testleitung kann auch „erledigt“ oder „überspringen“ setzen. Dauer und Ergebnis je Aufgabe im Protokoll. |
| **Fragebogen (SUS)** | Nach der Sendung die System Usability Scale (10 Aussagen, deutsche Fassung nach Rummel/SAP, gemeinfrei) mit Auswertung 0–100. |
| **Ergebniszeilen** | Eine Zeile je Teilnehmer (57 Spalten: Stufe, Dauer je Schritt, Aufgaben, Korrekturen, Live-Kennzahlen, SUS je Item). Bleibt im Browser des Testrechners gesammelt; „als CSV“ gibt alle Teilnehmenden in einer Datei für Excel/R/SPSS. |

**Nutzungstest starten:** `index.html?stufe=C&teilnehmer=P03&aufgaben=vorlesung&sus` – oder auf der Startseite unter „Für Nutzungstests“.

## Neu in v3.1: Autopilot und Ernstfall

| Funktion | Was passiert |
|---|---|
| **Kamera folgt Sprecher** | Jedem Mikro wird in Schritt 2 eine Kamera zugeordnet. Live schneidet der Assistent auf die Person, die spricht – nur aus den Pegeln, die OBS ohnehin schickt. Ein Wechsel braucht 1,2 s Bestätigung, jede Einstellung steht mindestens 4 s, kurze Einwürfe lösen keinen Schnitt aus. Reden mehrere, kommt die Totale (z. B. Halb / Halb). Bei Stille bleibt das Bild. Im Ablaufplan je Punkt „Kamera: fest / folgt Sprecher“; live per Knopf oder Taste **K**. Schneidet die Person selbst, schaltet sich die Automatik ab (mit Hinweis). |
| **Verbindung reißt ab** | Der Assistent verbindet sich selbst neu (alle 2 s). OBS sendet in der Zeit weiter; nur die Steuerung fehlt kurz. |
| **Browser lädt mitten in der Sendung neu** | Beim Verbinden erkennt er die laufende Sendung/Aufnahme und holt Planposition, Restzeit, Tonpult, Automatik, Schnittzähler und das Nutzungsprotokoll zurück – ohne in OBS etwas neu anzulegen. |
| **Sendeüberwachung** | Alle 2 s: verworfene Bilder (Netz, Kodierung, Grafik), Netz-Engpass, Datenrate, CPU, Bildrate. Ampel in der ON-AIR-Leiste, Warnung mit Tipp (z. B. „per Kabel statt WLAN, nächstes Mal 720p30“). |
| **Zeitkonto** | „1:20 hinter Plan · Ende ≈ 14:32 Uhr“ unter dem aktuellen Punkt; am Ende die Abweichung vom Zeitplan. |
| **Protokoll** | zusätzlich: Automatik-Schnitte, Übersteuerungen von Hand, Technikwarnungen, Verbindungsabbrüche, Wiederaufnahmen. |

## Benutzen

**Demo (ohne OBS):** `index.html` öffnen → „Demo starten“. Ein simuliertes OBS beantwortet dieselben Befehle wie das echte Programm.

**Mit echtem OBS (ab Version 28):** OBS → *Werkzeuge → WebSocket-Servereinstellungen* → Server aktivieren, Passwort kopieren → Seite in Chrome/Edge/Firefox öffnen → „Verbinden“.

**Für Nutzungstests:** `index.html?stufe=A&teilnehmer=P03` öffnet direkt mit Stufe A und Teilnehmer-ID. `?neu` ignoriert die gespeicherte Einrichtung.

## Ablauf (10 Schritte)

| Schritt | Person | Assistent in OBS |
|---|---|---|
| Verbinden | Stufe A/B/C, Qualität; ggf. „letzte Einrichtung übernehmen“ | Auflösung/Bildrate setzen (nicht, wenn OBS gerade sendet) |
| UC1 Kameras & Mikros | Webcam, Smartphone (QR), Camcorder, **Bildschirm/Folien** | Quellen anlegen; Handy-Link bleibt gespeichert |
| UC2 Ton | 5 s sprechen | Lautheit messen, Filterkette, Kontrollmessung, **einmal nachregeln** |
| UC3 Bildaufteilung | Vorlagen passend zur Kamerazahl (2 oder 3 Bilder) | Szenen, Kameras je Szene **tauschbar (auch live)** |
| UC4 Grafik | Logo, **Bauchbinden** | Kollisionsprüfung gegen kleine Bilder und reservierten Bauchbinden-Platz |
| UC6 Zuspieler | Clips, Musik, Effekte | **Lautheitsmessung BS.1770**, Urteil, Angleichen, Ducking |
| UC7 Ablaufplan | Vorlage wählen oder Excel-CSV laden | prüft Szenen, Dauer |
| UC5 Startcheck | Stream-Key (mit Anleitung) oder nur aufnehmen | Übersicht mit „Ändern“, Ampel, Live-Sperre bei Rot |
| Live | **Show-Autopilot** (Hand / fährt, Anhalten), **Weiter**, Tasten 1–9, A, P, K, M, R/F | Szene, Mikros, Musik, Bauchbinde je Punkt; Tonpult mit Zielbereich |
| Ergebnis | – | Kennzahlen, **Nutzungsprotokoll als CSV/JSON** |

## Was aus dem Gespräch umgesetzt ist

| Punkt aus dem Gespräch | Umsetzung |
|---|---|
| Zielbereich „lose festgelegt“, muss mit Quelle belegt werden | Ziel in LUFS statt −12 dBFS. Vorgaben: −16 LUFS (AES TD1004, Standard), −14 LUFS (YouTube-Wiedergabe), −23 LUFS (EBU R 128). Spitzen max. −1 dBFS. Quelle steht in der Oberfläche. |
| Multikamera: 2 oder 3? Kamera später tauschen | Vorlagen je Kamerazahl (3 neue mit 3 Bildern). ⇄ an jeder Szene tauscht Kameras ohne Neueinrichtung, auch live. |
| Assistent nach der ersten Einrichtung wieder nutzen, nur einen Schritt ändern | Einrichtung wird gespeichert. Nächster Besuch: ein Klick, alles wird in OBS wiederhergestellt (Demo 6–8 s, echtes OBS ca. 5 s), dann Startcheck. Jeder Schritt einzeln änderbar; spätere Schritte zieht der Assistent automatisch nach. |
| „Erweitern“-Button für Fortgeschrittene, auch während der Sendung | Schalter „Erweitert“ in der Kopfzeile: Filterwerte von Hand, Zielvorgabe wählbar. |
| Reiter Grafik ist nur Logo | Logo + Bauchbinden (Name/Rolle), live per Knopf oder Ablaufplan. Logo und Bauchbinde werden nicht über Folien im Vollbild gelegt; Bauchbinde nur, wo die Person das Hauptbild ist. |
| Logo unten rechts wirkt wie Bauchbinde | Bauchbinden-Platz ist reserviert und fließt in die Kollisionsprüfung ein. |
| Stream-Key: wo bekommt man den? | Ausklappbare Anleitung für YouTube und Twitch. |
| Autopilot: Sendeplan von oben nach unten, Weiter oder Timer | Leiste „Show-Autopilot“ (v6): „Weiter“ von Hand oder Autopilot fährt nach Zeit, Clips wechseln nach ihrem Ende; Vorschau, Anhalten, Ende mit Vorwarnung. |
| Werbeclips in der Szenenliste | Clips werden eigene Szenen (Taste), starten beim Einschalten von vorn. |
| Videos prüfen: zu große Sprünge → „eignet sich nicht“ / „manuell prüfen“ | Messung nach BS.1770/EBU Tech 3342 mit Urteil grün/gelb/rot, Lautheitskurve, „Anhören“. Rot wird weggelassen, „Trotzdem nehmen“ möglich. |
| Musik: Intro laut, im Hintergrund leise | Musik je Ablaufpunkt aus/leise/laut; Ducking (Musik wird leiser, wenn jemand spricht). |
| Richtig/Falsch-Sounds per Taste (SPL) | Effekte, Tasten R und F. |
| Stummschalten laut Ablaufplan und manuell | Mikros je Punkt an/stumm; „Alle Mikros stumm“ (M) und Stumm je Kanal. |
| Live-Audiomischer, besser als OBS | Tonpult mit Lautheitsanzeige, Zielbereich, Fader, Zurück-auf-0. Warnung „zu leise/zu laut“ mit Ein-Klick-Korrektur (Stufe C) oder automatischem Nachregeln (Stufe A). |
| Ablaufplan-Vorlage zum Vorab-Ausfüllen | Vorlagen Vorlesung, Talk, Quizshow (wie SPL). Export/Import als CSV (Semikolon, öffnet direkt in deutschem Excel). |
| A/B/C-Test oder Usability-Test mit Profs | Stufe A (fast alles automatisch), B (selbst steuern), C (gemischt). Nutzungsprotokoll: Dauer je Schritt, Korrekturen, Zurück-Sprünge, Live-Aktionen (Hand vs. automatisch), Export CSV/JSON. |

## Festlegungen und Quellen

- **Zielpegel:** AES TD1004.1.15-10 (Streaming −20 … −16 LUFS, max. −1 dBTP); EBU R 128 (−23 LUFS, −1 dBTP); YouTube normalisiert auf etwa −14 LUFS.
- **Messung Mikros:** Schätzung aus dem RMS-Wert, den OBS liefert (nicht K-gewichtet), 400-ms-Blöcke mit Gating wie BS.1770 → etwa ±2 LU. Toleranz ±2 LU ist eigene Festlegung.
- **Messung Dateien:** ITU-R BS.1770 mit K-Filter (Koeffizienten für beliebige Abtastrate) und Gating; Loudness Range nach EBU Tech 3342. Geprüft: 997-Hz-Sinus 0 dBFS → −3,0 LUFS mono, 0,0 LUFS stereo.
- **Urteil Zuspieler:** rot, wenn die lauteste 3-s-Stelle > 8 LU über dem Rest liegt, die LRA > 15 LU ist oder > 25 % hörbar, aber > 15 LU leiser sind; gelb ab 5 LU / 10 LU / 10 %. Die 5 LU stammen aus EBU R 128 s1 (Kurzbeiträge), der Rest ist eigene Festlegung.
- **Musik leise:** −15 dB unter laut; Effekte 3 LU unter Sprache; Bauchbinde 8 s je Ablaufpunkt – eigene Festlegungen.
- **Kamera-Automatik:** „spricht“ ab −42 dB (RMS über 1 s), 6 dB Vorsprung, 1,2 s Bestätigung, 2,5 s für die Totale, 4 s Mindest-Standzeit – eigene Festlegung, angelehnt an übliche Automatik-Mischer.
- **Sendeüberwachung:** Gelb ab 1 % verworfener Bilder oder Engpass > 0,4, Rot ab 5 % bzw. > 0,8 oder bei Verbindungsverlust zur Plattform – eigene Festlegung.
- **Übersprechen:** Blöcke à 400 ms, lautester Sprecher über −42 dB; Blöcke mit weniger als 3 dB Abstand gelten als „beide reden“ und zählen nicht; vom Rest der Median je Mikropaar; maßgeblich ist das schlechteste Paar. Grün ab 9 dB, Gelb 5–9 dB, Rot unter 5 dB – eigene, vorsichtige Festlegung (siehe Test: bei 4,8 dB lief die Automatik noch sauber).
- **SUS:** Brooke (1996); deutsche Fassung nach Rummel et al. (SAP, gemeinfrei), die eine Validierungsstudie von 2024 empfiehlt, wenn negativ formulierte Items gebraucht werden. Wortlaut vor dem Test mit der Vorlage abgleichen. Auswertung: ungerade Items (Antwort − 1), gerade Items (5 − Antwort), Summe × 2,5. Vergleichswert ≈ 68 (Mittel vieler Studien).

## Dateien

| Datei | Inhalt |
|---|---|
| `index.html` | **fertige App** (eine Datei, von `build.js` erzeugt) |
| `core.js` | OBS-Logik: Quellen, Lautheit, Vorlagen, Grafik, Zuspieler, Ablaufplan, Startcheck |
| `fake-obs.js` | Simulation: ~55 obs-websocket-Befehle, Medienwiedergabe, Sidechain-Ducking, Text, verschachtelte Szenen |
| `ui.js`, `index.template.html`, `style.css` | Oberfläche |
| `demo-show.js` | fertig eingerichtete Quizshow für „Show-Autopilot ansehen“ (nur Simulation) |
| `obs-ws.global.js` | obs-websocket-js 5 (MIT) |
| `test-demo.cjs` | Gesamtdurchlauf Demo inkl. CSV-Rundweg, Live, Protokoll, Übernehmen, Schritt ändern |
| `test-stream.cjs` | Echtes OBS + lokaler RTMP-Server (ffmpeg): Übersprechen-Messung, Start ohne/mit Server, Kamera-Automatik gemessen vs. Standard, Serverausfall, Stream-Abbruch und Neustart |
| `test-nutzungstest.cjs` | Testperson löst das Aufgabenset „Vorlesung“, füllt den SUS aus, Ergebniszeile wird gesammelt |
| `test-autopilot.cjs` | Demo-Show: Autopilot fährt, Anhalten/Fortsetzen, Eingriff, Wechsel Hand/Autopilot, Ende mit Vorwarnung, Statistik |
| `test-obs.cjs` | Gesamtdurchlauf gegen echtes OBS mit echten Medien-Dateien: Einrichtung, Kamera-Automatik, Verbindungsabbruch, Neuladen während der Aufnahme, Clip-Ende, zweiter Besuch mit Übernahme |

Bauen: `node build.js`. Tests: `npm install`, dann `npm test`, `npm run test:autopilot` bzw. `npm run test:obs`.

## Getestet am 01.12.2026 (v6)

**Demo „Show-Autopilot ansehen“:** nach 9–11 s auf Aufnahme (zwei Läufe). Intro-Clip → nach Clipende automatisch weiter. Anhalten: Restzeit 0:10 → nach 2,5 s weiter 0:10. Eingriff per Taste 2 → Hinweis, Autopilot bleibt an. Umschalten auf Hand, „Weiter“, zurück auf Autopilot. 4–5 Schnitte der Kamera-Automatik in den Gesprächsrunden. Ende nach 10 s Vorwarnung von selbst, Sendung nach 114–116 s beendet (Plan 98 s, davon einer per „Weiter“ abgekürzt, plus 2,5 s Pause und 10 s Vorwarnung). Wechsel: 6 automatisch, 1 von Hand. Eigene Einrichtung im Browser unangetastet. Keine Seitenfehler.

**Gesamtdurchlauf Demo** (`test-demo.cjs`) und **echtes OBS 30.0.2** (`test-obs.cjs`): unverändert grün, 0 fehlgeschlagene Befehle; Clip-Ende aus OBS schaltet über die neue Autopilot-Leiste weiter. Anhalten und Ende-Vorwarnung laufen nur im Browser und sind gegen echtes OBS nicht eigens getestet.

## Getestet am 21.11.2026 (v5)

**Echtes OBS 30.0.2 mit lokalem RTMP-Server** (ffmpeg), zwei Mikros als Audiodateien mit 6 dB eingemischtem Übersprechen:
- Stream starten ohne laufenden Server → Fehlermeldung statt „ON AIR“; Mikros danach wieder an
- mit Server: live, 2,6–2,7 Mbit/s in der Überwachung
- Server abgeschossen → rotes Band sofort, nach Neustart des Servers „Stream nach 5 s wieder verbunden“
- Stream in OBS beendet → „abgebrochen“ + „Neu starten“ → läuft wieder
- Übersprechen: 6 dB eingemischt, nach der Filterkette **4,3–4,8 dB** gemessen (der Kompressor drückt die eigene Stimme, das Übersprechen nicht) → Rot, Plan schaltet die Automatik nicht ein
- Kamera-Automatik von Hand eingeschaltet, je 30 s: **mit gemessenem Vorsprung** K1 → K2 → K1 → K2 (fehlerfrei); **mit festem Standard 6 dB** zweimal fälschlich auf die Totale
- 0 fehlgeschlagene Befehle; Überwachung meldete echte Renderaussetzer der Testmaschine (Software-Rendering ohne Grafikkarte)

**Demo:** Übersprechen 11–13 dB (Grün), falscher Stream-Key abgefangen, Plattform-Abriss 6 s, Nutzungstest „Vorlesung“: 10 von 10 Aufgaben automatisch erkannt, SUS 85 (rechnerisch geprüft), Ergebniszeile bleibt nach Neuladen gesammelt.

## Getestet am 21.11.2026 (v3.1)

**Echtes OBS 30.0.2**, zwei Audiodateien als Mikros, die sich alle 7 s abwechseln:
- Kamera-Automatik: in 30 s fünf Schnitte, jeder auf den richtigen Sprecher (OBS bestätigt die Programmszene)
- Verbindung künstlich getrennt → nach unter 1 s wieder verbunden, Sendung lief weiter
- Seite während der Aufnahme neu geladen → gleicher Planpunkt, gleiche Schnittzahl, Uhr läuft weiter, Automatik wieder an, Protokoll vollständig
- danach Clip-Ende → automatisch weiter; 0 fehlgeschlagene Befehle in beiden Durchläufen

**Demo:** Automatik (Sprecher 1 → 2 → beide → Totale), Handschnitt schaltet ab, K schaltet an, „Netz wird langsam“ erzeugt Warnung.

**Beim Testen gefunden und behoben:** Ein stilles, aber intaktes Mikro lag nach der Rauschunterdrückung unter −90 dBFS und hat den Live-Knopf gesperrt. Stille ist jetzt Gelb (Hinweis), nur „stumm geschaltet“ ist Rot.

## Getestet am 20.11.2026

**Demo:** kompletter Durchlauf in Stufe C, kurz in A und B, ohne Seitenfehler. Auch bei 390 px Breite.

**Echtes OBS 30.0.2** (obs-websocket 5.3.4, Ubuntu 24.04, virtuelles Display, Testbild + Bildschirmaufnahme, Audiodatei als Mikro, echte MP4/MP3/WAV als Zuspieler):
- 1. Durchlauf bis Aufnahme und zurück: 379 Befehle, **0 fehlgeschlagen**
- 2. Besuch „Einrichtung übernehmen“: 5,3 s bis Startcheck, alles grün, 0 fehlgeschlagen
- Clip-Ende kommt als Ereignis von OBS, Ablaufplan springt automatisch weiter
- Musik auf −15 dB, Ducking-Kompressor mit Sidechain auf Mikrofon 1 gesetzt
- Trailer (6 s leise, 6 s laut) als MP4 → „eignet sich nicht“
- Bauchbinde mit Textquelle (`text_ft2_source_v2`) korrekt gerendert

### Beim Testen gefundene und behobene Punkte

- **Bildschirmaufnahme liefert nur ein Bild, solange sie gezeigt wird.** Der Startcheck meldete Schwarz. Jetzt schaltet er vor dem Livegang kurz auf die Quelle und zurück.
- **OBS lässt die Bildqualität nicht ändern, solange eine Ausgabe läuft** (z. B. Browser während der Sendung neu geladen). Der Assistent lässt sie dann, wie sie ist.
- **Trailer leise → laut wurde nicht erkannt:** Das EBU-Gating blendet die leise Hälfte aus. Zusätzliches Kriterium „Anteil zu leiser Passagen“.
- **Logo/Bauchbinde über Folien:** Folien haben bis in die Ecken Inhalt → dort ausgeblendet.
- **Startcheck meldete Sprechpausen als „kein Signal“:** Jetzt bis 3 s lauschen; Stille ist Gelb (siehe v3.1).

## Bekannte Grenzen

- Der Browser kennt keine Dateipfade: Logo und Zuspieler brauchen im echten Modus einmal den Pfad (wird gespeichert).
- Lautheit der Mikros ist eine Schätzung (±2 LU), keine normgerechte BS.1770-Messung.
- Bildschirmaufnahme: Die Vorschaukachel aktualisiert sich nur, solange die Folien auf Sendung sind (OBS-Verhalten).
- Echte Kamerasuche ist weiterhin nicht mit Hardware getestet – erster Test am Studio-Rechner.
- Getestet nur mit OBS unter Linux; Streamen gegen einen lokalen RTMP-Server, nicht gegen YouTube/Twitch selbst. OBS unter Windows/macOS steht noch aus.
- Übersprechen im Test mit gleichbleibender Einmischung; im echten Raum schwankt es mit Kopfhaltung und Lautstärke – Grenzen im Studio prüfen.
- SUS-Wortlaut aus mehreren Quellen zusammengetragen; vor der Studie mit der SAP-Vorlage abgleichen.
- Gesammelte Ergebniszeilen liegen im Browser des Testrechners – nach jeder Sitzung als CSV sichern.
- Wiederaufnahme nach Neuladen nur mit echtem OBS (die Simulation lebt im Browser und ist nach dem Neuladen weg).
- Gespeicherte Einrichtung liegt im Browser (localStorage) des jeweiligen Rechners, der Stream-Key wird bewusst nicht gespeichert.
