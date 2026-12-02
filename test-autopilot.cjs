// Show-Autopilot: Demo-Show starten, eingreifen, anhalten, fortsetzen – bis die Sendung von selbst endet.
const { chromium } = require('playwright');
const path = require('path');
const out = process.env.OUT || require('os').tmpdir();
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const fehler = [];
  p.on('pageerror', (e) => fehler.push('pageerror: ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/fonts|qrcode|ERR_/.test(m.text()) && fehler.push('console: ' + m.text()));
  await p.goto('file://' + path.join(__dirname, 'index.html') + '?test&neu');
  const shot = (n) => p.evaluate(() => window.scrollTo(0, 0)).then(() => p.screenshot({ path: `${out}/${n}.png` }));
  const status = () => p.textContent('#apStatus');
  const t0 = Date.now();
  await p.click('#apDemo');
  await p.waitForSelector('section[data-s="8"].aktiv', { timeout: 30000 });
  console.log('Live nach', ((Date.now() - t0) / 1000).toFixed(1), 's | Jetzt:', await p.textContent('#spTitel'), '|', await status());
  await p.waitForTimeout(9500);
  console.log('Nach Intro-Clip:', await p.textContent('#spTitel'), '| Szene:', await p.textContent('#pgmSzene'), '|', await status());
  console.log('Vorschau:', await p.textContent('#apVorschau'));
  await shot('ap1_faehrt');
  // Anhalten: Restzeit bleibt stehen
  await p.keyboard.press('p'); const r1 = await p.textContent('#spRest'); await p.waitForTimeout(2500); const r2 = await p.textContent('#spRest');
  console.log('Pause:', r1, '→', r2, '|', await status()); await shot('ap2_pause');
  await p.keyboard.press('p'); await p.waitForTimeout(1500); console.log('Fortgesetzt:', await p.textContent('#spRest'), '|', await status());
  // Eingriff: selbst schneiden
  await p.keyboard.press('2'); await p.waitForTimeout(400);
  console.log('Eingriff:', (await p.$$eval('.meldung', (v) => v.map((x) => x.textContent)))[0]);
  // Von Hand weiter, dann wieder Autopilot
  await p.click('#apModus [data-m="hand"]'); await p.waitForTimeout(300); console.log('Hand:', await status());
  await p.click('#weiterLive'); await p.waitForTimeout(400); console.log('Weiter von Hand →', await p.textContent('#spTitel'));
  await p.click('#apModus [data-m="auto"]'); await p.waitForTimeout(300); console.log('Auto:', await status());
  await p.waitForTimeout(8000); await shot('ap3_regie');
  console.log('Regie-Schnitte bisher:', await p.evaluate(() => Z.proto.filter((x) => x.aktion === 'regie_schnitt').length));
  // bis zum Ende laufen lassen
  await p.waitForSelector('#apEnde', { state: 'visible', timeout: 120000 });
  console.log('Ende angekündigt:', await p.textContent('#apEndeText')); await shot('ap4_ende');
  await p.waitForSelector('section[data-s="9"].aktiv', { timeout: 20000 });
  console.log('Sendung selbst beendet nach', ((Date.now() - t0) / 1000).toFixed(0), 's');
  const z = await p.$$eval('#ergebnisZahlen > div, .zahlen > div', (v) => v.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  console.log('Ergebnis:', z.join(' | '));
  await shot('ap5_ergebnis');
  const weiter = await p.evaluate(() => Z.proto.filter((x) => x.aktion === 'weiter').map((x) => JSON.parse(x.detail).art + ':' + JSON.parse(x.detail).titel));
  console.log('Weiter:', weiter.join(' · '));
  console.log('Eigene Einrichtung unangetastet:', await p.evaluate(() => localStorage.getItem('sende-assistent.einrichtung.v3') === null));
  console.log(fehler.length ? 'FEHLER:\n' + fehler.join('\n') : 'Keine Fehler.');
  await b.close();
})();
