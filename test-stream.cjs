// Echtes OBS + lokaler RTMP-Server (ffmpeg): Streamen, Übersprechen, Kamera-Automatik, Ausfälle.
// Mikros: zwei Audiodateien mit 6 dB Übersprechen (jede Stimme ist im anderen Mikro halb so laut).
const { chromium } = require('playwright'); const { spawn } = require('child_process');
const http = require('http'); const fs = require('fs'); const path = require('path');
const M = process.env.MEDIEN || '/tmp/medien'; const out = process.env.OUT || require('os').tmpdir();
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(fs.readFileSync(path.join(__dirname, 'index.html'))); }).listen(8081);
let rtmp = null;
const rtmpStart = () => { rtmp = spawn('ffmpeg', ['-loglevel', 'error', '-listen', '1', '-i', 'rtmp://127.0.0.1:1935/live/test', '-c', 'copy', '-f', 'null', '-'], { stdio: 'ignore' }); };
const rtmpStop = () => { rtmp?.kill('SIGKILL'); rtmp = null; };
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } }); global.P = p;
  const fehler = []; p.on('pageerror', (e) => fehler.push(e.message));
  const warte = (fn, ms = 20000, arg) => p.waitForFunction(fn, arg, { timeout: ms });
  const meldung = async () => (await p.$$eval('.meldung', (v) => v.map((x) => x.textContent)))[0];
  await p.goto(`http://localhost:8081/?test&neu&ohnekamerasuche&stufe=C&testaudio=${encodeURIComponent(M + '/ue1.wav,' + M + '/ue2.wav')}`);
  await p.click('#verbinden'); await p.waitForSelector('section[data-s="1"].aktiv', { timeout: 15000 });
  await p.selectOption('#kamListe .geraet:nth-child(1) select', 'testbild'); await p.selectOption('#kamListe .geraet:nth-child(2) select', 'testbild');
  await p.click('#quellenAnlegen'); await warte(() => !document.querySelector('#weiter1').disabled);
  await p.click('#weiter1');
  for (const [i, btn] of (await p.$$('#tonListe .kopf button')).entries()) { await btn.click(); await warte((i) => document.querySelectorAll('#tonListe .karte')[i].querySelector('.vergleich, .fehlerbox'), 30000, i); }
  console.log('Ton:', await p.$$eval('#tonListe .vergleich', (v) => v.map((x) => x.textContent.replace(/\s+/g, ' ').slice(0, 60)).join(' || ')));
  await p.click('#ueStart'); await p.waitForSelector('#ueErgebnis div', { timeout: 25000 });
  console.log('Übersprechen (echtes OBS, 6 dB eingemischt):', (await p.textContent('#ueErgebnis')).replace(/\s+/g, ' ').slice(0, 260));
  await p.click('#weiter2'); await p.click('#szenenBauen'); await warte(() => !document.querySelector('#weiter3').disabled);
  await p.click('#weiter3'); await p.click('#logoSkip'); await p.click('#weiter4'); await p.click('#zsSkip');
  await p.waitForSelector('section[data-s="6"].aktiv'); await p.click('[data-vorlage="talk"]'); await p.click('#planFertig');
  await p.selectOption('#plattform', ''); await p.fill('#server', 'rtmp://127.0.0.1:1935/live'); await p.fill('#key', 'test');
  await p.click('#pruefen'); await warte(() => !document.querySelector('#liveGehen').disabled, 30000);
  console.log('Startcheck Automatik:', await p.$$eval('#ampel .p', (v) => v.filter((x) => /Automatik|Stream/.test(x.textContent)).map((x) => x.className.split(' ')[1] + ' ' + x.textContent.replace(/\s+/g, ' ')).join(' | ')));
  // 1) Server läuft nicht → nicht live, Zustand wie vorher
  await p.click('#liveGehen'); await p.waitForSelector('section[data-s="7"] .fehlerbox.auto', { timeout: 20000 });
  console.log('Ohne Server:', (await p.textContent('section[data-s="7"] .fehlerbox.auto')).slice(0, 95));
  console.log('Mikros danach stumm?', await p.evaluate(async () => Promise.all(Z.mikros.map(async (m) => (await Z.roh.call('GetInputMute', { inputName: m.rolle })).inputMuted))));
  // 2) mit Server
  rtmpStart(); await p.waitForTimeout(800);
  await p.click('#pruefen'); await warte(() => !document.querySelector('#liveGehen').disabled, 30000);
  await p.click('#liveGehen'); await p.waitForSelector('section[data-s="8"].aktiv', { timeout: 20000 });
  await p.waitForTimeout(6000);
  console.log('Live, Technik:', await p.textContent('#technik'), '| Warnungen:', await p.evaluate(() => Z.proto.filter((x) => x.aktion === 'technik').map((x) => x.detail).join(' ')));
  // 3) Kamera-Automatik mit gemessenem Vorsprung vs. Standard 6 dB
  await p.click('#spListe li:has-text("Gespräch, Teil 1")'); await p.waitForTimeout(500);
  console.log('Automatik vom Plan:', await p.textContent('#regieInfo'));
  await p.keyboard.press('k'); await p.waitForTimeout(300);
  console.log('Von Hand an (K):', await p.textContent('#regieInfo'));
  const zaehle = async (sek) => { const t0 = await p.evaluate(() => Z.proto.length); await p.waitForTimeout(sek * 1000); return p.evaluate((t0) => Z.proto.slice(t0).filter((x) => x.aktion === 'regie_schnitt').map((x) => JSON.parse(x.detail).szene.replace('Vollbild ', '')), t0); };
  console.log('30 s mit gemessenem Vorsprung:', (await zaehle(30)).join(' → '));
  await p.evaluate(() => { Z.regie.w = { ...Z.regie.w, vorsprungDb: 6 }; });
  console.log('30 s mit festem Standard (6 dB):', (await zaehle(30)).join(' → ') || 'kein Schnitt');
  // 4) Server bricht weg und kommt wieder
  rtmpStop(); await p.waitForSelector('#ausfallBand', { state: 'visible', timeout: 10000 });
  console.log('Server weg:', (await p.textContent('#ausfallBand')).slice(0, 70));
  await p.waitForTimeout(3000); rtmpStart();
  await p.waitForSelector('#ausfallBand', { state: 'hidden', timeout: 30000 });
  console.log('Server wieder:', await meldung());
  // 5) Stream wird in OBS beendet (z. B. versehentlich) → Neu starten
  await p.waitForTimeout(2000);
  await p.evaluate(() => Z.roh.call('StopStream'));
  await p.waitForSelector('#ausfallBand button', { state: 'visible', timeout: 10000 });
  console.log('Abgebrochen:', (await p.textContent('#ausfallBand')).slice(0, 70));
  rtmpStop(); rtmpStart(); await p.waitForTimeout(800);
  await p.click('#ausfallBand button'); await p.waitForSelector('#ausfallBand', { state: 'hidden', timeout: 20000 });
  console.log('Neu gestartet:', await meldung(), '| OBS-Stream aktiv:', await p.evaluate(async () => (await Z.roh.call('GetStreamStatus')).outputActive));
  await p.click('#beenden'); await p.waitForSelector('section[data-s="9"].aktiv');
  console.log('Protokoll:', await p.$$eval('#protoTabelle tbody tr', (v) => v.filter((x) => /Live:/.test(x.textContent)).map((x) => x.textContent.replace(/\s+/g, ' ').trim()).join(' | ')));
  const fehlg = await p.$$eval('#log .no', (v) => v.map((x) => x.closest('.e').textContent.replace(/\s+/g, ' ') + ' → ' + x.closest('.e').title));
  console.log('Fehlgeschlagene Befehle:', fehlg.length ? fehlg : 'keine');
  console.log('Seitenfehler:', fehler.length ? fehler : 'keine');
  rtmpStop(); await b.close(); srv.close();
})().catch(async (e) => { console.error(e.message.split('\n')[0]); console.log('Fehlerbox:', await global.P.textContent('section.aktiv .fehlerbox').catch(() => '-')); rtmpStop(); process.exit(1); });
