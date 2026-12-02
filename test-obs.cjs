// Durchlauf gegen ein echtes OBS Studio (WebSocket auf localhost:4455).
// Ohne Kamera-Hardware: Testbild-Quellen, Bildschirmaufnahme und eine Audiodatei als Mikrofon.
// Testdateien (Clip, Trailer, Musik, Effekte, Logo, Sprache) liegen in MEDIEN (Standard /tmp/medien).
const { chromium } = require('playwright');
const http = require('http'); const fs = require('fs'); const path = require('path');
const M = process.env.MEDIEN || '/tmp/medien';
const out = process.env.OUT || require('os').tmpdir();
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(fs.readFileSync(path.join(__dirname, 'index.html'))); }).listen(8080);
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const fehler = [];
  global.P = p;
  p.on('pageerror', (e) => fehler.push(e.message));
  const url = `http://localhost:8080/?test&ohnekamerasuche&stufe=C&testaudio=${encodeURIComponent(M + '/sprecher1.wav,' + M + '/sprecher2.wav')}`;
  const shot = (n) => p.screenshot({ path: `${out}/echt_${n}.png` });
  const warte = (fn, ms = 20000) => p.waitForFunction(fn, null, { timeout: ms });
  const fehlgeschlagen = () => p.$$eval('#log .no', (v) => v.map((x) => x.closest('.e').textContent.replace(/\s+/g, ' ') + ' → ' + x.closest('.e').title));
  await p.goto(url + '&neu');
  await p.selectOption('#qualitaet', '1080p30');
  await p.click('#verbinden');
  await p.waitForSelector('section[data-s="1"].aktiv', { timeout: 15000 });
  console.log('OBS:', await p.textContent('#obsVersion'));
  const opts = await p.$$eval('#kamListe select:first-of-type option', (o) => o.map((x) => x.value));
  console.log('Bild-Optionen:', opts.join(', '));
  await p.selectOption('#anzK', '3');
  await p.selectOption('#kamListe .geraet:nth-child(1) select', 'testbild');
  await p.selectOption('#kamListe .geraet:nth-child(2) select', 'testbild');
  await p.selectOption('#kamListe .geraet:nth-child(3) select', opts.includes('bildschirm') ? 'bildschirm' : 'testbild');
  console.log('Mikro → Kamera:', await p.$$eval('#mikListe .geraet', (v) => v.map((x) => x.querySelector('select.gw').value + ' → ' + x.querySelector('select.kz').value).join(' | ')));
  await p.click('#quellenAnlegen');
  await warte(() => !document.querySelector('#weiter1').disabled);
  await p.click('#weiter1');
  // Sprecher wechseln sich alle 7 s ab: Mikro 2 erst einmessen, wenn es spricht
  for (const [i, b] of (await p.$$('#tonListe .kopf button')).entries()) {
    const imZyklus = (await p.evaluate(() => performance.now())) / 1000;
    await b.click();
    await p.waitForFunction((i) => document.querySelectorAll('#tonListe .karte')[i].querySelector('.vergleich, .fehlerbox'), i, { timeout: 30000 });
  }
  console.log('Ton:', await p.$$eval('#tonListe .ergebnis', (v) => v.map((x) => x.textContent.replace(/\s+/g, ' ').slice(0, 90)).join(' || ')));
  await p.click('#weiter2');
  await p.click('#szenenBauen');
  await warte(() => !document.querySelector('#weiter3').disabled);
  console.log('Szenen:', await p.textContent('#szenenStatus'));
  await p.click('#szenenKacheln .kachel[data-szene="Bild im Bild unten rechts"] .tausch');
  const tauschOpts = await p.$$eval('#szenenKacheln .tauschbox select[data-slot="A"] option', (o) => o.map((x) => x.value));
  await p.selectOption('#szenenKacheln .tauschbox select[data-slot="A"]', tauschOpts[1]);
  await p.selectOption('#szenenKacheln .tauschbox select[data-slot="B"]', tauschOpts[0]);
  await p.click('#szenenKacheln .tauschbox button:not(.zweit)');
  await p.waitForTimeout(800);
  console.log('Getauscht:', await p.textContent('#szenenKacheln .kachel[data-szene="Bild im Bild unten rechts"] .zuinfo'));
  await p.click('#weiter3');
  await p.fill('#logoPfad', M + '/logo.png');
  await p.click('#logoEinfuegen');
  await p.waitForSelector('#kollision .warnbox, #kollision .okbox', { timeout: 15000 });
  console.log('Kollision:', (await p.textContent('#kollision')).replace(/\s+/g, ' ').slice(0, 200));
  if (await p.$('#verschieben')) { await p.click('#verschieben'); await p.waitForSelector('#kollision .okbox'); console.log('Nachher:', (await p.textContent('#kollision')).trim()); }
  const bb = await p.$$('#bbListe .bbzeile');
  for (const [i, z] of bb.entries()) { await (await z.$('[data-f=name]')).fill(['Maria Beispiel', 'Jonas Muster'][i]); await (await z.$('[data-f=rolle]')).fill(['Moderation', 'Gast'][i]); }
  await p.click('#bbAnlegen');
  await p.waitForSelector('#bbErgebnis .okbox, #bbErgebnis .warnbox', { timeout: 20000 });
  console.log('Bauchbinden:', (await p.textContent('#bbErgebnis')).replace(/\s+/g, ' ').slice(0, 160));
  await p.click('#weiter4');
  for (const [datei, art] of [['werbeclip.mp4', 'clip'], ['trailer.mp4', 'clip'], ['musik.mp3', 'musik'], ['richtig.wav', 'effekt'], ['falsch.wav', 'effekt']]) {
    await p.selectOption('#zsArt', art);
    await p.setInputFiles('#zsDatei', path.join(M, datei));
    await p.fill('#zsPfad', path.join(M, datei));
    const n = await p.$$eval('#zsListe .zs', (v) => v.length);
    await p.click('#zsHinzu');
    await p.waitForFunction((n) => document.querySelectorAll('#zsListe .zs').length > n, n, { timeout: 20000 });
  }
  console.log('Zuspieler:', await p.$$eval('#zsListe .zs', (v) => v.map((x) => x.querySelector('b').textContent + ' → ' + x.className.replace('zs ', '') + ' · ' + x.querySelector('.zsurteil span').textContent + ' · ' + x.querySelector('.zsmess').textContent.replace(/\s+/g, ' ').trim())));
  await p.click('#zsAnlegen');
  await warte(() => !document.querySelector('#weiter5').disabled, 30000);
  console.log('Zuspieler angelegt:', await p.textContent('#zsStatus'));
  await shot('5_zuspieler');
  await p.click('#weiter5');
  await p.click('[data-vorlage="talk"]');
  console.log('Plan:', await p.$$eval('#plan tbody tr', (v) => v.map((x) => x.querySelector('[data-k=titel]').value + '=' + x.querySelector('[data-k=szene]').value).join(' | ')));
  await p.click('#planFertig');
  await p.waitForSelector('section[data-s="7"].aktiv');
  await p.check('#nurAufnahme');
  await p.click('#pruefen');
  await warte(() => document.querySelectorAll('#ampel .p').length > 0, 30000);
  console.log('Ampel:', await p.$$eval('#ampel .p', (v) => v.map((x) => x.className.split(' ')[1] + ' ' + x.querySelector('b').textContent + ': ' + x.querySelector('span').textContent).join(' | ')));
  await shot('7_startcheck');
  await p.click('#liveGehen');
  await p.waitForSelector('section[data-s="8"].aktiv');
  await p.waitForTimeout(1500);
  console.log('Jetzt:', await p.textContent('#spTitel'), '| Szene:', await p.textContent('#pgmSzene'));
  await p.keyboard.press('Space'); await p.waitForTimeout(1200);
  console.log('Weiter:', await p.textContent('#spTitel'), '| Szene:', await p.textContent('#pgmSzene'));
  await p.waitForTimeout(1500);
  await p.evaluate(() => window.scrollTo(0, 0)); await shot('8_live_bauchbinde');
  await p.keyboard.press('r'); await p.waitForTimeout(400);
  await p.keyboard.press('m'); await p.waitForTimeout(400); await p.keyboard.press('m'); await p.waitForTimeout(400);
  // Kamera live tauschen
  await p.click('#multiview .mv[data-szene="Zwei Drittel / Drittel"] .tausch');
  const o2 = await p.$$eval('#multiview .tauschbox select[data-slot="A"] option', (o) => o.map((x) => x.value));
  await p.selectOption('#multiview .tauschbox select[data-slot="A"]', o2[1]); await p.selectOption('#multiview .tauschbox select[data-slot="B"]', o2[0]);
  await p.click('#multiview .tauschbox button:not(.zweit)'); await p.waitForTimeout(800);
  console.log('Live getauscht:', await p.textContent('#multiview .mv[data-szene="Zwei Drittel / Drittel"] .zuinfo'));
  // Kamera folgt Sprecher: Sprung in den Gesprächsteil, OBS-Pegel entscheiden
  await p.click('#spListe li:has-text("Gespräch, Teil 1")'); await p.waitForTimeout(500);
  console.log('Gespräch:', await p.textContent('#spTitel'), '| Automatik:', await p.getAttribute('#regieKnopf', 'class'), '|', await p.textContent('#regieInfo'));
  await p.waitForTimeout(30000);
  console.log('Regie-Schnitte (echtes OBS):', (await p.evaluate(() => Z.proto.filter((x) => x.aktion === 'regie_schnitt').map((x) => { const r = JSON.parse(x.detail); return `${(x.t / 1000).toFixed(0)}s ${r.grund} → ${r.szene}`; }))).join(' | '));
  console.log('Programm laut OBS:', await p.evaluate(async () => (await Z.roh.call('GetCurrentProgramScene')).currentProgramSceneName), '| Technik:', await p.textContent('#technik'), '| Konto:', await p.textContent('#spKonto'));
  // Verbindung reißt ab → selbst neu verbinden
  await p.evaluate(() => Z.roh.disconnect());
  await p.waitForSelector('#verbBand', { state: 'visible', timeout: 5000 });
  console.log('Abbruch:', await p.textContent('#verbBand'));
  await p.waitForSelector('#verbBand', { state: 'hidden', timeout: 20000 });
  console.log('Neu verbunden:', (await p.$$eval('.meldung', (v) => v.map((x) => x.textContent)))[0]);
  // Browser lädt mitten in der Sendung neu → laufende Sendung übernehmen
  const vorher = { titel: await p.textContent('#spTitel'), schnitte: await p.textContent('#schnitte') };
  await p.reload();
  await p.click('#verbinden');
  await p.waitForSelector('section[data-s="8"].aktiv', { timeout: 20000 });
  console.log('Nach Neuladen:', await p.textContent('#spTitel'), `(vorher ${vorher.titel})`, '| Schnitte', await p.textContent('#schnitte'), `(vorher ${vorher.schnitte})`, '| Uhr', await p.textContent('#liveZeit'), '|', (await p.$$eval('.meldung', (v) => v.map((x) => x.textContent)))[0]);
  console.log('Automatik nach Neuladen:', await p.getAttribute('#regieKnopf', 'class'), '| Befehle bis hierher:', await p.textContent('#nBefehle'));
  await p.evaluate(() => window.scrollTo(0, 0)); await shot('8_nach_neuladen');
  // Clip: Sprung, automatisch weiter nach Clipende (Ereignis von OBS)
  await p.click('#spListe li:has-text("Werbeclip")'); await p.waitForTimeout(1500);
  console.log('Clip läuft:', await p.textContent('#spTitel'), '| Szene:', await p.textContent('#pgmSzene'));
  await p.click('#apModus [data-m="auto"]');
  await p.waitForFunction(() => !/Werbeclip/.test(document.querySelector('#spTitel').textContent), null, { timeout: 25000 });
  console.log('Nach Clipende automatisch:', await p.textContent('#spTitel'), '| Szene:', await p.textContent('#pgmSzene'), '|', (await p.$$eval('.meldung', (v) => v.map((x) => x.textContent))).join(' / '));
  const status = await p.evaluate(async () => ({ musik: await Z.roh.call('GetInputVolume', { inputName: 'musik' }).catch((e) => e.message), filter: (await Z.roh.call('GetSourceFilterList', { sourceName: 'musik' }).catch(() => ({ filters: [] }))).filters.map((f) => f.filterName + ' ' + JSON.stringify(f.filterSettings)) }));
  console.log('Musik in OBS:', JSON.stringify(status));
  await p.click('#apModus [data-m="hand"]');
  await p.click('#beenden');
  await p.waitForSelector('section[data-s="9"].aktiv');
  console.log('Zahlen:', await p.$$eval('.zahl', (v) => v.map((x) => x.textContent.trim()).join(' | ')));
  console.log('Fehlgeschlagene Befehle (1. Durchlauf):', (await fehlgeschlagen()).length ? await fehlgeschlagen() : 'keine');

  // ---- Zweiter Besuch: gleiche Einrichtung übernehmen (OBS behält seinen Zustand) ----
  await p.goto(url);
  await p.waitForSelector('#merkKarte', { state: 'visible' });
  const t0 = Date.now();
  await p.click('#verbinden');
  await p.waitForSelector('section[data-s="7"].aktiv', { timeout: 60000 });
  console.log(`Übernommen in ${((Date.now() - t0) / 1000).toFixed(1)} s:`, await p.$$eval('#uebersicht .ureihe', (v) => v.map((x) => x.className.split(' ')[1] + ' ' + x.querySelector('b').textContent).join(' | ')));
  await p.click('#pruefen');
  await warte(() => document.querySelectorAll('#ampel .p').length > 0, 30000);
  console.log('Ampel nach Übernahme:', await p.$$eval('#ampel .p', (v) => v.map((x) => x.className.split(' ')[1] + ' ' + x.querySelector('b').textContent).join(' | ')));
  console.log('Befehle gesamt (2. Durchlauf):', await p.textContent('#nBefehle'));
  console.log('Fehlgeschlagene Befehle (2. Durchlauf):', (await fehlgeschlagen()).length ? await fehlgeschlagen() : 'keine');
  console.log('Seitenfehler:', fehler.length ? fehler : 'keine');
  await b.close(); srv.close();
})().catch(async (e) => {
  console.error(e.message.split('\n')[0]);
  console.log('Fehlerbox:', await global.P.textContent('section.aktiv .fehlerbox').catch(() => '-'));
  console.log('Log-Ende:', (await global.P.$$eval('#log > *', (v) => v.slice(-8).map((x) => x.textContent + ' ' + (x.title || '')))).join('\n'));
  process.exit(1);
});
