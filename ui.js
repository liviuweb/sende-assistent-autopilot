// =====================================================================
// Oberfläche des Sende-Assistenten
// =====================================================================
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, html = '') => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (html) e.innerHTML = html; return e; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtZeit = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtHms = (ms) => { const s = Math.floor(ms / 1000); return [s / 3600, (s / 60) % 60, s % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':'); };
const fmtDb = (v) => (v < -99 ? '−∞' : v.toFixed(1).replace('.', ',').replace('-', '−')) + ' dBFS';
const fmtL = (v) => (v < -99 ? '−∞' : '≈ ' + fmtLu(v)) + ' LUFS';
const fmtDbRel = (v) => `${v > 0 ? '+' : ''}${fmtLu(v)} dB`;
const TEST = new URLSearchParams(location.search);
const SPEICHER = 'sende-assistent.einrichtung.v3';
const SCHRITTE = ['Verbinden', 'Kameras & Mikros', 'Ton', 'Bildaufteilung', 'Grafik', 'Zuspieler', 'Ablaufplan', 'Startcheck', 'Live', 'Ergebnis'];
const BB_DAUER_MS = 8000; // Bauchbinde bei Punktbeginn so lange zeigen (eigene Festlegung)

// Assistenz-Stufen (für den Vergleichstest A/B/C)
const STUFEN = {
  A: { name: 'Fast alles automatisch', autoWeiter: true, autoKollision: true, autoPegel: true, ducking: true, erweitert: false },
  C: { name: 'Gemischt', autoWeiter: false, autoKollision: false, autoPegel: false, ducking: true, erweitert: false },
  B: { name: 'Ich steuere selbst', autoWeiter: false, autoKollision: false, autoPegel: false, ducking: false, erweitert: true },
};

const Z = {
  roh: null, obs: null, fake: false, os: 'windows', qualitaet: '1080p60', stufe: 'C', zielKey: 'aes',
  gefunden: { kamera: { geraete: [] }, mikro: { geraete: [] } }, bildschirmKind: null,
  kameras: [], mikros: [], handy: null,
  vorlagen: new Set(['Bild im Bild unten rechts', 'Zwei Drittel / Drittel']), zuordnung: {}, szenenZu: {}, szenen: [], szenenInfo: {},
  logo: null, grafik: null, bb: null,
  zuspieler: [], clipSzenen: [], ducking: true,
  ablauf: [], autoWeiter: false, autoEnde: false,
  angewendet: new Set(), start: 0, setupEnde: 0, liveStart: 0, schnitte: 0, befehle: 0, filter: 0,
  program: null, schritt: 0, weitester: 0, demoBackup: {},
  proto: [], protoStart: performance.now(), dauer: {}, schrittSeit: performance.now(), teilnehmer: '',
  live: { idx: -1, start: 0, clipEnde: false, bbTimer: null, alleStumm: false, faders: {}, warn: {}, auto: {} },
};
const ziel = () => ZIELE[Z.zielKey];
const stufe = () => STUFEN[Z.stufe];
const alleSzenen = () => [...Z.szenen, ...Z.clipSzenen];
const bildRollen = () => Z.kameras.map((k) => k.rolle);
// Szenen, in denen Folien das ganze Bild füllen: Folien haben bis in die Ecken Inhalt,
// darum blendet der Assistent dort das Logo aus.
const folienRollen = () => Z.kameras.filter((k) => k.typ === 'bildschirm').map((k) => k.rolle);
const logoFreieSzenen = () => Z.szenen.filter((s) => { const i = Z.szenenInfo[s]; const a = felderVon(i?.vorlage).find((f) => f.slot === 'A'); return i && a && a.w === 1 && a.h === 1 && folienRollen().includes(i.zu.A); });
const logoSzenen = () => Z.szenen.filter((s) => !logoFreieSzenen().includes(s));
async function logoAufFolienAus() { const aus = logoFreieSzenen(); if (aus.length) await quelleInSzenenZeigen(Z.obs, aus, LOGO_NAME, false); return aus; }
const personenKameras = () => Z.kameras.filter((k) => k.typ !== 'bildschirm').map((k) => k.rolle);

// ---------- Nutzungsprotokoll (für Usability- und A/B/C-Tests) ----------
function proto(aktion, detail = '') {
  Z.proto.push({ t: Math.round(performance.now() - Z.protoStart), uhr: new Date().toISOString(), schritt: SCHRITTE[Z.schritt], aktion, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
}

// ---------- Protokoll der OBS-Befehle ----------
function kurz(t, d) {
  if (!d) return '';
  const teile = [d.sceneName, d.inputName, d.sourceName, d.filterName, d.transitionName].filter(Boolean);
  if (d.inputKind) teile.push(d.inputKind);
  if (d.filterKind) teile.push(d.filterKind);
  if (t === 'SetVideoSettings') teile.push(`${d.outputWidth}×${d.outputHeight} @ ${d.fpsNumerator}`);
  if (t === 'SetSceneItemTransform') { const x = d.sceneItemTransform; teile.push(`#${d.sceneItemId} ${x.boundsWidth ?? ''}×${x.boundsHeight ?? ''} @ ${x.positionX},${x.positionY}`); }
  if (t === 'SetInputMute') teile.push(d.inputMuted ? 'stumm' : 'an');
  if (t === 'SetInputVolume') teile.push(`${d.inputVolumeDb} dB`);
  if (t === 'SetSourceFilterSettings') teile.push(JSON.stringify(d.filterSettings));
  if (t === 'TriggerMediaInputAction') teile.push(d.mediaAction.replace('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_', ''));
  if (t === 'SetSceneItemEnabled') teile.push(d.sceneItemEnabled ? 'ein' : 'aus');
  if (t === 'SetStreamServiceSettings') teile.push(d.streamServiceSettings.server);
  return teile.join(' · ');
}
function logGruppe(text) { const d = el('div', { class: 'grp' }, '▸ ' + esc(text)); $('log').append(d); $('log').scrollTop = 1e9; }
function mitProtokoll(roh) {
  return {
    isFake: !!roh.isFake,
    on: (e, f) => roh.on(e, f), off: (e, f) => roh.off(e, f),
    async call(t, d) {
      const t0 = performance.now(); const zeit = new Date().toLocaleTimeString('de-DE', { hour12: false }) + '.' + String(Date.now() % 1000).padStart(3, '0').slice(0, 2);
      const z = el('div', { class: 'e' }, `<span class="t">${zeit}</span><span class="r"><b>${esc(t)}</b> <i>${esc(kurz(t, d))}</i></span><span class="s">…</span>`);
      $('log').append(z); if ($('log').children.length > 1500) $('log').firstChild.remove(); $('log').scrollTop = 1e9;
      Z.befehle++; $('nBefehle').textContent = Z.befehle; $('hBefehle').textContent = Z.befehle;
      try { const r = await roh.call(t, d); z.querySelector('.s').outerHTML = `<span class="ok">✓ ${Math.round(performance.now() - t0)} ms</span>`; return r; }
      catch (e) { z.querySelector('.s').outerHTML = `<span class="no">✗ ${esc(e.code || '')}</span>`; z.title = e.message; throw e; }
    },
  };
}

// ---------- Navigation ----------
function zeige(n) {
  const jetzt = performance.now();
  Z.dauer[Z.schritt] = (Z.dauer[Z.schritt] || 0) + (jetzt - Z.schrittSeit); Z.schrittSeit = jetzt;
  if (n < Z.schritt && Z.schritt <= 7 && n > 0) proto('zurueck', `${SCHRITTE[Z.schritt]} → ${SCHRITTE[n]}`);
  Z.schritt = n; Z.weitester = Math.max(Z.weitester, n);
  if (n !== 8) proto('schritt', SCHRITTE[n]);
  document.querySelectorAll('section.schritt').forEach((s) => s.classList.toggle('aktiv', +s.dataset.s === n));
  document.querySelectorAll('#schritte li').forEach((l) => {
    const s = +l.dataset.s;
    l.classList.toggle('aktiv', s === n); l.classList.toggle('fertig', s !== n && (s < n || (s <= 7 && Z.weitester >= 7)));
    l.classList.toggle('klickbar', klickbar(s));
  });
  $('aendernBand').style.display = n >= 1 && n <= 6 && Z.weitester >= 7 ? '' : 'none';
  document.body.classList.toggle('weit', n === 6 || n === 8);
  if (n === 6) planRendern();
  if (n === 7) uebersichtRendern();
  if (n === 5 && Z.fake) demoZuspielerVorbereiten();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  document.querySelector('nav li.aktiv')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
const klickbar = (s) => !!Z.obs && s > 0 && s <= 7 && s <= Z.weitester && Z.schritt !== 8;
document.querySelectorAll('#schritte li').forEach((li) => li.onclick = () => { const n = +li.dataset.s; if (klickbar(n) && n !== Z.schritt) zeige(n); });
$('aendernFertig').onclick = () => { zeige(7); };

async function sicher(btn, fn) {
  btn && (btn.disabled = true);
  try { await fn(); } catch (e) { console.error(e); proto('fehler', e.message || String(e)); alertInline(e); } finally { btn && (btn.disabled = false); }
}
function alertInline(e) {
  const sec = document.querySelector('section.schritt.aktiv');
  sec.querySelector('.fehlerbox.auto')?.remove();
  sec.append(el('div', { class: 'fehlerbox auto' }, 'Das hat nicht geklappt: ' + esc(e.message || e)));
}
function meldung(text, art = 'info') {
  const m = $('liveMeldungen'); if (!m) return;
  const d = el('div', { class: 'meldung ' + art }, `<span>${new Date().toLocaleTimeString('de-DE', { hour12: false }).slice(0, 5)}</span> ${text}`);
  m.prepend(d); while (m.children.length > 6) m.lastChild.remove();
}
function herunterladen(name, inhalt, typ) {
  const a = el('a', { href: URL.createObjectURL(new Blob([inhalt], { type: typ })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------- Stufe, Erweitert, Ziel ----------
function stufeSetzen(s, { still = false } = {}) {
  Z.stufe = s; const st = stufe();
  document.querySelectorAll('.stufenkarte').forEach((b) => b.classList.toggle('an', b.dataset.stufe === s));
  $('stufeBadge').textContent = `Stufe ${s} · ${st.name}`;
  Z.autoWeiter = st.autoWeiter; $('autoWeiter').checked = st.autoWeiter; $('autoWeiterLive').checked = st.autoWeiter;
  Z.ducking = st.ducking; $('ducking').checked = st.ducking;
  erweitertSetzen(st.erweitert);
  if (!still) proto('stufe', s);
}
function erweitertSetzen(an) { $('erweitert').checked = an; document.body.classList.toggle('erw', an); }
document.querySelectorAll('.stufenkarte').forEach((b) => b.onclick = () => stufeSetzen(b.dataset.stufe));
$('erweitert').onchange = () => { erweitertSetzen($('erweitert').checked); proto('erweitert', $('erweitert').checked ? 'an' : 'aus'); };
for (const [k, z] of Object.entries(ZIELE)) $('zielWahl').append(new Option(z.label, k));
function zielAnzeigen() {
  const z = ziel(); $('zielText').textContent = `${z.label}, Spitzen max. ${fmtLu(z.tp)} dBFS, Toleranz ±${TOLERANZ_LU} LU`;
  $('zielQuelle').textContent = 'Quelle: ' + z.quelle; $('hTon').textContent = z.kurz; $('zielWahl').value = Z.zielKey;
}
$('zielWahl').onchange = () => sicher(null, async () => {
  const alt = ziel(); Z.zielKey = $('zielWahl').value; const delta = ziel().lufs - alt.lufs; zielAnzeigen(); proto('ziel', Z.zielKey);
  if (!Z.obs || !delta) return;
  logGruppe(`Zielpegel geändert (${fmtLu(delta)} LU) – Verstärkung angleichen`);
  for (const m of Z.mikros) {
    const g = m.ton?.kette.find((k) => k.kind === 'gain_filter'); if (!g) continue;
    const alt = g.settings.db; g.settings = { db: +clamp(g.settings.db + delta, -20, 30).toFixed(1) }; await filterEinstellen(Z.obs, m.rolle, g);
    m.ton.nachher = { ...m.ton.nachher, lautheit: +(m.ton.nachher.lautheit + g.settings.db - alt).toFixed(1), geschaetzt: true };
  }
  if (Z.angewendet.has(5)) for (const z of Z.zuspieler.filter((x) => x.aktiv && x.analyse?.integriert > -69)) {
    const db = +clamp(ziel().lufs - (z.art === 'effekt' ? 3 : 0) - z.analyse.integriert, -30, 20).toFixed(1);
    await Z.obs.call('SetSourceFilterSettings', { sourceName: z.name, filterName: 'Pegel (auto)', filterSettings: { db } }).catch(() => {});
  }
  tonFormular(); zsRendern(); speichern();
});

// ---------- Monitor, Kacheln, Pegel ----------
function sichtbar(c) { return c.offsetParent !== null; }
function zeichneFake() {
  if (Z.fake && Z.roh) {
    const f = Z.roh;
    for (const c of document.querySelectorAll('canvas[data-program],canvas[data-scene],canvas[data-source]')) {
      if (!sichtbar(c)) continue;
      const ctx = c.getContext('2d');
      if (c.dataset.program) f.renderProgram(ctx, c.width, c.height);
      else if (c.dataset.scene) f.renderScene(ctx, c.dataset.scene, c.width, c.height);
      else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); f.drawSource(ctx, c.dataset.source, 0, 0, c.width, c.height); }
    }
  }
  requestAnimationFrame(zeichneFake);
}
let rundeIdx = 0;
async function screenshotSchleife() {
  // echtes OBS: Programmbild öfter, Kacheln reihum (Befehle werden nicht protokolliert)
  while (true) {
    await sleep(250);
    if (Z.fake || !Z.roh) continue;
    try {
      if (Z.program) await malScreenshot($('pgm'), Z.program);
      const kacheln = [...document.querySelectorAll('canvas[data-scene],canvas[data-source]')].filter(sichtbar);
      if (kacheln.length) { const c = kacheln[rundeIdx++ % kacheln.length]; await malScreenshot(c, c.dataset.scene || c.dataset.source); }
    } catch (e) { /* Quelle evtl. gerade gelöscht */ }
  }
}
async function malScreenshot(c, quelle) {
  const r = await Z.roh.call('GetSourceScreenshot', { sourceName: quelle, imageFormat: 'jpg', imageWidth: c.width, imageCompressionQuality: 70 });
  await new Promise((res) => { const img = new Image(); img.onload = () => { c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); res(); }; img.onerror = res; img.src = r.imageData; });
}
// Pegel je Quelle: Spitze (fallend wie ein Spitzenpegelmesser) und RMS-Leistung der letzten 10 s
const pegel = new Map();
function pegelHandler({ inputs }) {
  const jetzt = performance.now();
  for (const i of inputs) {
    const k = i.inputLevelsMul;
    const peak = k.length ? Math.max(...k.map((c) => c[1])) : 0;
    const p = k.length ? k.reduce((a, c) => a + c[0] * c[0], 0) / k.length : 0;
    let st = pegel.get(i.inputName); if (!st) pegel.set(i.inputName, (st = { spitze: -100, f: [], zeit: 0 }));
    const db = dbAus(peak);
    st.spitze = db > st.spitze ? db : st.spitze - 1.2; st.zeit = jetzt;
    st.f.push(p); if (st.f.length > 200) st.f.shift();
  }
}
function lautheitVon(name, frames, gate = true) {
  const st = pegel.get(name); if (!st || performance.now() - st.zeit > 400) return -100;
  const f = st.f.slice(-frames); const g = gate ? f.filter((p) => p > 1e-7) : f;
  if (!g.length) return -100; const m = g.reduce((a, b) => a + b, 0) / g.length;
  return m > 0 ? 10 * Math.log10(m) : -100;
}
function sprechanteil(name, frames = 200) { const st = pegel.get(name); if (!st) return 0; const f = st.f.slice(-frames); return f.filter((p) => p > 1e-5).length / Math.max(1, f.length); }
const lufsProzent = (v) => Math.max(0, Math.min(100, ((v + 40) / 40) * 100));
function zeichnePegel() {
  for (const m of document.querySelectorAll('.lmeter[data-input]')) {
    const n = m.dataset.input; const st = pegel.get(n); const alt = !st || performance.now() - st.zeit > 400;
    const mom = alt ? -100 : lautheitVon(n, 8, false);
    const fill = m.querySelector('.fill'), zl0 = ziel().lufs;
    fill.style.width = lufsProzent(mom) + '%';
    fill.style.background = mom > zl0 + 6 ? 'var(--red)' : mom > zl0 + TOLERANZ_LU ? 'var(--amber)' : mom >= zl0 - TOLERANZ_LU ? 'var(--green)' : '#2a7a58';
    m.querySelector('.spitze').style.left = lufsProzent(alt ? -100 : st.spitze) + '%';
    const z = m.querySelector('.zone'); const zl = ziel().lufs;
    z.style.left = lufsProzent(zl - TOLERANZ_LU) + '%'; z.style.width = (lufsProzent(zl + TOLERANZ_LU) - lufsProzent(zl - TOLERANZ_LU)) + '%';
    const t = m.closest('[data-pegelbox]')?.querySelector('.dbwert');
    if (t) { const kz = lautheitVon(n, 60); t.textContent = alt || kz < -60 ? '–' : t.closest('.kanal') ? fmtL(kz) : `${fmtL(kz)} · Spitze ${fmtDb(st.spitze)}`; }
  }
  requestAnimationFrame(zeichnePegel);
}
function meterHtml(name, gross = false) {
  return `<div class="lmeter ${gross ? 'gross' : ''}" data-input="${esc(name)}"><div class="zone"></div><div class="fill"></div><div class="spitze"></div></div>
  ${gross ? `<div class="skala"><span>−40</span><span>−30</span><span>−20</span><span>−10</span><span>0 LUFS</span></div>` : ''}`;
}

// ---------- Uhr in der Kopfzeile ----------
setInterval(() => {
  if (Z.start && !Z.setupEnde) $('hZeit').textContent = fmtZeit(performance.now() - Z.start);
  if (Z.liveStart) { $('liveZeit').textContent = fmtHms(performance.now() - Z.liveStart); liveTakt(); }
}, 250);

// ---------- Speichern / Übernehmen ----------
function speichern() {
  if (!Z.obs || Z.demoShow) return; // die Demo-Show überschreibt nicht die eigene Einrichtung
  const K = {
    version: 3, datum: new Date().toISOString(), modus: Z.fake ? 'demo' : 'echt', stufe: Z.stufe, qualitaet: Z.qualitaet, zielKey: Z.zielKey,
    kameras: Z.kameras, mikros: Z.mikros.map((m) => ({ ...m })), handyId: Z.handy?.id || null,
    vorlagen: [...Z.vorlagen], zuordnung: Z.zuordnung, szenenZu: Z.szenenZu,
    logo: Z.logo ? { ...Z.logo, dataUrl: Z.logo.dataUrl && Z.logo.dataUrl.length < 400000 ? Z.logo.dataUrl : null } : null,
    bb: Z.bb, uebersprechen: Z.uebersprechen || null, zuspieler: Z.zuspieler.map(({ datei, ton, ...z }) => z), ducking: Z.ducking, ablauf: Z.ablauf, autoWeiter: Z.autoWeiter, autoEnde: Z.autoEnde,
    plattform: $('plattform').value, server: $('server').value, nurAufnahme: $('nurAufnahme').checked, angewendet: [...Z.angewendet],
  };
  try { localStorage.setItem(SPEICHER, JSON.stringify(K)); } catch (e) { /* Speicher voll oder gesperrt */ }
}
function gespeichert() { try { return JSON.parse(localStorage.getItem(SPEICHER) || 'null'); } catch (e) { return null; } }
function merkKarteZeigen() {
  const K = gespeichert(); if (!K || K.version !== 3 || TEST.has('neu')) return;
  const d = new Date(K.datum);
  const teile = [`${K.kameras.length} Bildquellen`, `${K.mikros.length} Mikros`];
  if (K.angewendet.includes(3)) teile.push(`${K.vorlagen.length + K.kameras.length} Szenen`);
  if (K.logo) teile.push('Logo'); if (K.bb) teile.push('Bauchbinden');
  if (K.zuspieler.filter((z) => z.aktiv).length) teile.push(`${K.zuspieler.filter((z) => z.aktiv).length} Zuspieler`);
  if (K.ablauf.length) teile.push(`Ablaufplan mit ${K.ablauf.length} Punkten`);
  $('merkInfo').textContent = `vom ${d.toLocaleDateString('de-DE')}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} (${K.modus === 'demo' ? 'Demo' : 'echtes OBS'}): ${teile.join(', ')}. Danach änderst du nur, was anders ist.`;
  $('merkKarte').style.display = '';
}
$('merkVerwerfen').onclick = () => { localStorage.removeItem(SPEICHER); $('merkKarte').style.display = 'none'; };

// ---------- 0 Verbinden ----------
for (const [k, q] of Object.entries(QUALITAET)) $('qualitaet').append(new Option(q.label, k));
$('qualitaet').onchange = () => { Z.qualitaet = $('qualitaet').value; $('hZiel').textContent = Z.qualitaet; };
const lokal = location.protocol === 'file:' || /^(localhost|127\.|\[::1\])/.test(location.hostname);
if (/claude|anthropic/.test(location.hostname)) {
  $('echtKarte').classList.add('aus');
  $('echtHinweis').textContent = 'Geht nicht in dieser Vorschau – öffne die Seite auf GitHub Pages oder die Datei lokal.';
} else if (!lokal) {
  $('echtHinweis').textContent = 'Am besten in Chrome, Edge oder Firefox. Fragt der Browser nach Zugriff aufs lokale Netzwerk, bitte erlauben.';
}

async function nachVerbinden(roh, fake, Kfest = null) {
  Z.roh = roh; Z.fake = fake; Z.obs = mitProtokoll(roh); Z.start = performance.now();
  Z.teilnehmer = $('teilnehmer').value.trim();
  ereignisseAnmelden(roh);
  $('modusBadge').textContent = fake ? 'Simulation' : 'Echtes OBS'; $('modusBadge').className = 'badge ' + (fake ? 'sim' : 'echt');
  $('pgmLeer').style.display = 'none';
  const K = Kfest || ($('merkKarte').style.display !== 'none' && $('merkUebernehmen').checked ? gespeichert() : null);
  if (K) { Z.qualitaet = K.qualitaet; $('qualitaet').value = K.qualitaet; Z.zielKey = K.zielKey; stufeSetzen(K.stufe, { still: true }); }
  zielAnzeigen();
  proto('verbinden', { modus: fake ? 'demo' : 'echt', stufe: Z.stufe, teilnehmer: Z.teilnehmer, uebernommen: !!K });
  logGruppe('Verbinden & Qualitätsstandard');
  const v = await Z.obs.call('GetVersion');
  Z.os = v.platform === 'windows' ? 'windows' : v.platform === 'macos' ? 'macos' : 'linux'; // Linux meldet die Distribution, z. B. „ubuntu“
  $('obsVersion').textContent = `OBS ${v.obsVersion} · ${v.platform}`;
  // Läuft schon eine Sendung oder Aufnahme (z. B. Browser neu geladen), lässt OBS die Bildqualität
  // nicht ändern – dann bleibt sie, wie sie ist, statt mit einem Fehler abzubrechen.
  const [stream, aufnahme] = await Promise.all([Z.obs.call('GetStreamStatus').catch(() => ({})), Z.obs.call('GetRecordStatus').catch(() => ({}))]);
  const L = liveGespeichert(), K0 = gespeichert();
  if ((stream.outputActive || aufnahme.outputActive) && L && K0 && !fake) {
    // Browser wurde während der Sendung neu geladen: laufende Sendung übernehmen, in OBS nichts neu anlegen
    $('logoDemoZeile').style.display = 'none'; $('logoPfadZeile').style.display = ''; $('zsEcht').style.display = '';
    await laufendeUebernehmen(K0, L, !!stream.outputActive);
    return;
  }
  if (stream.outputActive || aufnahme.outputActive) {
    $('verbindenFehler').innerHTML = `<div class="warnbox">OBS ${stream.outputActive ? 'sendet' : 'nimmt'} gerade ${stream.outputActive ? '' : 'auf'}. Der Assistent lässt die Bildqualität deshalb, wie sie ist.</div>`;
    proto('ausgabe_aktiv', stream.outputActive ? 'stream' : 'aufnahme');
  } else await qualitaetSetzen(Z.obs, Z.qualitaet);
  const { currentProgramSceneName } = await Z.obs.call('GetSceneList');
  setzeProgramm(currentProgramSceneName);
  if (fake) { $('demoFehler').style.display = ''; $('demoKey').style.display = ''; $('zsDemo').style.display = ''; }
  else { $('logoDemoZeile').style.display = 'none'; $('logoPfadZeile').style.display = ''; $('zsEcht').style.display = ''; }
  await geraeteSuchen();
  if (K) await uebernehmen(K); else zeige(1);
}
$('demoStart').onclick = () => sicher($('demoStart'), async () => { const f = new FakeOBS(); await f.connect(); await nachVerbinden(f, true); });
// „Show-Autopilot ansehen“: fertige Quizshow übernehmen, Startcheck, nur aufnehmen, Autopilot fährt
$('apDemo').onclick = () => sicher($('apDemo'), async () => {
  Z.demoShow = true;
  const f = new FakeOBS(); await f.connect();
  await nachVerbinden(f, true, JSON.parse(JSON.stringify(DEMO_SHOW)));
  $('nurAufnahme').checked = true; $('nurAufnahme').onchange();
  $('autoWeiter').checked = true; $('autoEnde').checked = true; Z.autoEnde = true;
  proto('autopilot_demo', { punkte: Z.ablauf.length, dauer_s: Z.ablauf.reduce((a, p) => a + p.dauer, 0) });
  $('pruefen').click();
  const bis = performance.now() + 20000;
  while ($('liveGehen').disabled && performance.now() < bis) await new Promise((r) => setTimeout(r, 200));
  if ($('liveGehen').disabled) return; // Startcheck zeigt, was fehlt
  $('liveGehen').click();
});
function ereignisseAnmelden(roh) {
  roh.on('InputVolumeMeters', pegelHandler);
  roh.on('CurrentProgramSceneChanged', ({ sceneName }) => setzeProgramm(sceneName));
  roh.on('MediaInputPlaybackEnded', ({ inputName }) => clipZuEnde(inputName));
  roh.on('ConnectionClosed', () => { if (roh === Z.roh) verbindungVerloren(); });
  roh.on('StreamStateChanged', (e) => ausgabeEreignis(e, true));
  roh.on('RecordStateChanged', (e) => ausgabeEreignis(e, false));
}
// Was OBS über die laufende Ausgabe meldet: Plattform weg, wieder da, unerwartet beendet
function ausgabeEreignis({ outputState }, stream) {
  if (!Z.liveStart || Z.beendet || stream === $('nurAufnahme').checked) return;
  const st = outputState.replace('OBS_WEBSOCKET_OUTPUT_', '');
  if (st === 'RECONNECTING' && !Z.live.wegSeit) {
    Z.live.wegSeit = performance.now(); proto('plattform_weg');
    ausfallZeigen('Verbindung zur Plattform abgerissen. OBS verbindet von selbst neu – die Zuschauer sehen gerade nichts. Netzkabel und WLAN prüfen.', false);
  }
  if (st === 'RECONNECTED' && Z.live.wegSeit) {
    const sek = Math.round((performance.now() - Z.live.wegSeit) / 1000); Z.live.wegSeit = 0;
    proto('plattform_wieder', { sek }); $('ausfallBand').style.display = 'none';
    meldung(`Stream nach ${sek} s wieder verbunden.`);
  }
  if (st === 'STOPPED') {
    Z.live.wegSeit = 0; proto('ausgabe_abgebrochen', stream ? 'stream' : 'aufnahme');
    ausfallZeigen(stream ? 'Der Stream ist abgebrochen – OBS hat aufgegeben oder jemand hat ihn in OBS beendet.' : 'Die Aufnahme ist abgebrochen (Speicherplatz?).', true, stream);
  }
}
function ausfallZeigen(text, neuStarten, stream) {
  const b = $('ausfallBand'); b.style.display = '';
  b.innerHTML = `<b>${esc(text)}</b>${neuStarten ? ' <button class="klein">Neu starten</button>' : ''}`;
  meldung(esc(text), 'rot');
  if (neuStarten) b.querySelector('button').onclick = () => sicher(b.querySelector('button'), async () => {
    logGruppe(stream ? 'Stream neu starten' : 'Aufnahme neu starten');
    await ausgabeStarten(Z.obs, stream);
    b.style.display = 'none'; proto('ausgabe_neu_gestartet', stream ? 'stream' : 'aufnahme'); meldung(stream ? 'Stream läuft wieder.' : 'Aufnahme läuft wieder.');
  });
}
async function verbindeEcht(url, pw) {
  const o = new OBSWebSocket();
  await o.connect(url, pw || undefined, { eventSubscriptions: OBSWebSocket.EventSubscription.All | OBSWebSocket.EventSubscription.InputVolumeMeters });
  return o;
}
// Verbindung weg (WLAN, OBS-Absturz, Rechner schläft): selbst neu verbinden.
// OBS sendet in der Zeit weiter – nur die Steuerung fehlt kurz.
let neuVerbinden = null;
function verbindungVerloren() {
  if (Z.fake || neuVerbinden) return;
  const t0 = performance.now(); let n = 0;
  proto('verbindung_weg', Z.liveStart ? 'live' : SCHRITTE[Z.schritt]);
  $('modusBadge').textContent = 'Verbindung weg'; $('modusBadge').className = 'badge rot';
  $('verbBand').style.display = '';
  neuVerbinden = (async () => {
    while (true) {
      n++;
      $('verbBand').innerHTML = `<b>Verbindung zu OBS unterbrochen.</b> ${Z.liveStart ? 'Die Sendung läuft in OBS weiter. ' : ''}Verbinde neu … (Versuch ${n})`;
      await sleep(n === 1 ? 400 : 2000);
      try { const o = await verbindeEcht(Z.url, Z.pw); Z.roh = o; Z.obs = mitProtokoll(o); ereignisseAnmelden(o); break; } catch (e) { /* nächster Versuch */ }
    }
    const sek = Math.round((performance.now() - t0) / 1000);
    proto('neu_verbunden', { sek, versuche: n });
    $('verbBand').style.display = 'none'; $('modusBadge').textContent = 'Echtes OBS'; $('modusBadge').className = 'badge echt';
    logGruppe(`Wieder verbunden nach ${sek} s`);
    const { currentProgramSceneName } = await Z.obs.call('GetCurrentProgramScene'); setzeProgramm(currentProgramSceneName);
    if (Z.liveStart) meldung(`Verbindung nach ${sek} s wieder da. In OBS ist nichts verloren gegangen.`, 'info');
    neuVerbinden = null;
  })();
}
$('verbinden').onclick = () => sicher($('verbinden'), async () => {
  $('verbindenFehler').innerHTML = '';
  if (typeof OBSWebSocket === 'undefined') throw new Error('Die WebSocket-Bibliothek fehlt.');
  let o;
  Z.url = $('url').value.trim(); Z.pw = $('pw').value;
  try { o = await verbindeEcht(Z.url, Z.pw); }
  catch (e) {
    const https = location.protocol === 'https:' ? ' Falls ja: Manche Browser (z. B. Safari) blocken von einer Webseite aus die Verbindung zum eigenen Rechner – dann Chrome/Edge/Firefox nehmen oder index.html herunterladen und lokal öffnen.' : '';
    throw new Error(`Keine Verbindung zu ${$('url').value}. Läuft OBS und ist der WebSocket-Server aktiviert? (${e.message || e.code || 'abgelehnt'})${https}`);
  }
  await nachVerbinden(o, false);
});

function setzeProgramm(n) {
  Z.program = n; $('pgmSzene').textContent = n || '–';
  document.querySelectorAll('.mv').forEach((b) => b.classList.toggle('pgm', b.dataset.szene === n));
}

// Gespeicherte Einrichtung in OBS wiederherstellen, dann direkt zum Startcheck
function zustandLaden(K, { ohneAbgleich = false } = {}) {
  const hinweise = [];
  const abgleich = (liste, art) => liste.map((x) => {
    x = { ...x };
    if (x.typ !== 'geraet' || ohneAbgleich) return x;
    const g = Z.gefunden[art].geraete;
    if (g.some((d) => d.wert === x.wert)) return x;
    const gleichName = g.find((d) => d.name === x.geraet);
    if (gleichName) { x.wert = gleichName.wert; return x; }
    hinweise.push({ schritt: 1, text: `${x.rolle}: „${x.geraet}“ nicht gefunden – bitte neu wählen.` });
    x.fehlt = true; return x;
  });
  Z.kameras = abgleich(K.kameras, 'kamera');
  Z.mikros = abgleich(K.mikros, 'mikro');
  for (const k of Z.kameras.filter((x) => x.fehlt)) { const ersatz = Z.gefunden.kamera.geraete[0]; if (ersatz) { k.wert = ersatz.wert; k.geraet = ersatz.name; } else { k.typ = 'testbild'; } delete k.fehlt; }
  for (const m of Z.mikros.filter((x) => x.fehlt)) { const ersatz = Z.gefunden.mikro.geraete[0]; if (ersatz) { m.wert = ersatz.wert; m.geraet = ersatz.name; } delete m.ton; delete m.fehlt; }
  if (K.handyId) Z.handy = { ...vdoNinjaLinks(K.handyId), rolle: Z.kameras.find((k) => k.typ === 'handy')?.rolle };
  Z.vorlagen = new Set(K.vorlagen); Z.zuordnung = K.zuordnung || {}; Z.szenenZu = K.szenenZu || {};
  Z.logo = K.logo; Z.bb = K.bb; Z.uebersprechen = K.uebersprechen || null; Z.zuspieler = K.zuspieler || []; Z.ducking = K.ducking; $('ducking').checked = K.ducking;
  Z.autoWeiter = K.autoWeiter; $('autoWeiter').checked = K.autoWeiter; $('autoWeiterLive').checked = K.autoWeiter;
  Z.autoEnde = !!K.autoEnde; $('autoEnde').checked = Z.autoEnde;
  $('plattform').value = K.plattform; $('server').value = K.server; $('nurAufnahme').checked = K.nurAufnahme; $('nurAufnahme').onchange();
  if (Z.logo?.ecke) $('logoEcke').value = Z.logo.ecke;
  if (!Z.fake && Z.logo?.pfad) $('logoPfad').value = Z.logo.pfad;
  if (Z.fake) demoZuspielerVorbereiten();
  return hinweise;
}
async function uebernehmen(K) {
  logGruppe('Letzte Einrichtung übernehmen');
  const hinweise = zustandLaden(K);
  const ang = new Set(K.angewendet);
  geraeteFormular();
  await anwendenQuellen(); Z.angewendet.add(1);
  if (ang.has(2)) { await anwendenTon(); Z.angewendet.add(2); }
  vorlagenFormular();
  if (ang.has(3)) { await anwendenSzenen(); Z.angewendet.add(3); }
  if (ang.has(4) && (Z.logo || Z.bb)) { await anwendenGrafik(); Z.angewendet.add(4); }
  if (ang.has(5)) { await anwendenZuspieler(); Z.angewendet.add(5); }
  Z.ablauf = K.ablauf || [];
  const kaputt = Z.ablauf.filter((p) => !alleSzenen().includes(p.szene));
  if (kaputt.length) hinweise.push({ schritt: 6, text: `${kaputt.length} Punkt(e) im Ablaufplan ohne passende Szene.` });
  if (ang.has(6)) Z.angewendet.add(6);
  Z.uebernahmeHinweise = hinweise;
  tonFormular(); bbFormular(); zsRendern(); grafikStatusNachUebernahme();
  for (const b of ['weiter1', 'weiter3', 'weiter5']) { $(b).disabled = false; $(b).className = 'zweit'; }
  Z.weitester = 7; proto('uebernommen', { hinweise: hinweise.length });
  zeige(7);
}
function grafikStatusNachUebernahme() {
  if (Z.grafik) $('kollision').innerHTML = `<div class="okbox">Logo ${ECKEN[Z.logo.ecke]} aus der letzten Einrichtung übernommen.</div>`;
}

// ---------- 1 Geräte ----------
async function geraeteSuchen() {
  logGruppe('Geräte suchen (UC1)');
  for (const art of ['kamera', 'mikro']) {
    if (art === 'kamera' && TEST.has('ohnekamerasuche')) continue; // nur für Testrechner ohne Videogeräte
    Z.gefunden[art] = await geraeteErkennen(Z.obs, Z.os, art).catch(() => ({ geraete: [] }));
  }
  Z.bildschirmKind = TEST.has('ohnebildschirm') ? null : await bildschirmArt(Z.obs, Z.os).catch(() => null);
  geraeteFormular();
}
function optionenFuer(art) {
  const o = Z.gefunden[art].geraete.map((g) => ({ v: 'g:' + g.wert, t: g.name }));
  if (art === 'kamera') {
    if (Z.bildschirmKind) o.push({ v: 'bildschirm', t: 'Bildschirm / Folien' });
    o.push({ v: 'handy', t: 'Smartphone (über VDO.Ninja, kabellos)' });
    if (!Z.fake) o.push({ v: 'testbild', t: 'Testbild (ohne Kamera)' });
  }
  // nur für Testrechner ohne Mikro: ?testaudio=/pfad/a.wav,/pfad/b.wav
  if (art === 'mikro' && TEST.get('testaudio')) TEST.get('testaudio').split(',').forEach((p, i) => o.push({ v: 'datei:' + i, t: `Testton aus Datei ${i + 1}` }));
  return o;
}
const wertVon = (x) => (x.typ === 'geraet' ? 'g:' + x.wert : x.typ === 'datei' ? 'datei:' + (x.wert || 0) : x.typ);
function geraeteFormular() {
  const baue = (art, anzahl, liste, name, vorschlag, vorher) => {
    const opts = optionenFuer(art); const alt = [...liste.querySelectorAll('select.gw')].map((s) => s.value);
    liste.innerHTML = '';
    if (!opts.length) liste.innerHTML = `<p class="hinweis">Kein Gerät gefunden.</p>`;
    for (let i = 0; i < anzahl; i++) {
      const row = el('div', { class: 'geraet' }, `<b>${name} ${i + 1}</b>`);
      const sel = el('select', { class: 'gw' }); opts.forEach((o) => sel.append(new Option(o.t, o.v)));
      const w = alt[i] || (vorher[i] && wertVon(vorher[i])) || vorschlag(opts, i);
      sel.value = opts.some((o) => o.v === w) ? w : vorschlag(opts, i);
      row.append(sel); liste.append(row);
      if (art === 'mikro') {
        // Für „Kamera folgt Sprecher“: wer an diesem Mikro spricht, ist auf welcher Kamera
        const z = el('label', { class: 'kamzu' }, '<span>spricht auf</span>'); const s2 = el('select', { class: 'kz' });
        s2.dataset.vorher = vorher[i]?.kamera ?? (i < 9 ? `Kamera ${i + 1}` : '');
        z.append(s2); row.append(z);
      }
    }
  };
  const kamVorschlag = (o, i) => {
    const echte = o.filter((x) => x.v.startsWith('g:') && !/virtual/i.test(x.t));
    if (Z.fake) return [echte[0], echte.find((x) => /Cam Link/.test(x.t)), { v: 'bildschirm' }, { v: 'handy' }][i]?.v || o[0].v;
    return (echte[i] || o.find((x) => x.v === 'testbild') || o[0]).v;
  };
  const mikVorschlag = (o, i) => {
    const echte = o.filter((x) => !/^g:default$/.test(x.v));
    if (Z.fake) return [echte.find((x) => /NT-USB/.test(x.t)), echte.find((x) => /EW-D/.test(x.t)), echte[1]][i]?.v || o[0]?.v;
    return (o.find((x) => x.v === 'datei:' + i) || o.find((x) => x.v.startsWith('datei')) || echte[i] || o[0])?.v;
  };
  if (Z.kameras.length && !$('kamListe').children.length) { $('anzK').value = Z.kameras.length; $('anzM').value = Z.mikros.length; }
  baue('kamera', +$('anzK').value, $('kamListe'), 'Bild', kamVorschlag, Z.kameras);
  baue('mikro', +$('anzM').value, $('mikListe'), 'Mikrofon', mikVorschlag, Z.mikros);
  kamZuordnungAktualisieren();
  $('kamListe').querySelectorAll('select').forEach((s) => s.onchange = kamZuordnungAktualisieren);
}
// Auswahl „spricht auf Kamera n“ passend zu den gewählten Bildquellen
function kamZuordnungAktualisieren() {
  const n = [...$('kamListe').querySelectorAll('select.gw')].filter((s) => s.value !== 'bildschirm').length;
  $('mikListe').querySelectorAll('select.kz').forEach((s) => {
    const w = s.value || s.dataset.vorher; s.innerHTML = '';
    s.append(new Option('– keine Kamera –', ''));
    for (let k = 1; k <= n; k++) s.append(new Option(`Kamera ${k}`, `Kamera ${k}`));
    s.value = [...s.options].some((o) => o.value === w) ? w : '';
  });
}
$('anzK').onchange = geraeteFormular; $('anzM').onchange = geraeteFormular;

// Auswahl aus dem Formular in Z übernehmen (Rollen: Kamera n, Bildschirm → Folien)
function auswahlLesen() {
  const kamSel = [...$('kamListe').querySelectorAll('select.gw')];
  const mikSel = [...$('mikListe').querySelectorAll('select.gw')];
  let nk = 0, nf = 0;
  const kameras = kamSel.map((s) => {
    const v = s.value, typ = v.startsWith('g:') ? 'geraet' : v;
    const rolle = typ === 'bildschirm' ? (nf++ ? `Folien ${nf}` : 'Folien') : `Kamera ${++nk}`;
    return { rolle, typ, wert: typ === 'geraet' ? v.slice(2) : null, geraet: s.selectedOptions[0].text };
  });
  const mikros = mikSel.map((s, i) => {
    const v = s.value, typ = v.startsWith('g:') ? 'geraet' : v.split(':')[0], rolle = `Mikrofon ${i + 1}`;
    const alt = Z.mikros.find((m) => m.rolle === rolle);
    const wert = typ === 'geraet' ? v.slice(2) : typ === 'datei' ? v.split(':')[1] : null;
    // gleiche Quelle wie vorher: Einmessung behalten
    const kamera = s.closest('.geraet').querySelector('select.kz')?.value || '';
    return { rolle, typ, wert, geraet: s.selectedOptions[0].text, kamera, ...(alt && alt.wert === wert && alt.typ === typ && alt.ton ? { ton: alt.ton } : {}) };
  });
  return { kameras, mikros };
}
async function anwendenQuellen() {
  logGruppe('Quellen anlegen (UC1)');
  $('quellenStatus').textContent = 'wird angelegt …';
  await szeneSicherstellen(Z.obs, HALTER);
  const farben = [0xff8a5a2b, 0xff2b5a8a, 0xff3c8a2b, 0xff6b2b8a];
  for (const [i, k] of Z.kameras.entries()) {
    if (k.typ === 'handy') { Z.handy = Z.handy?.id ? { ...Z.handy, rolle: k.rolle } : { ...vdoNinjaLinks(), rolle: k.rolle }; await quelleAnlegen(Z.obs, { rolle: k.rolle, typ: 'handy', url: Z.handy.view }); }
    else if (k.typ === 'testbild') await quelleAnlegen(Z.obs, { rolle: k.rolle, typ: 'testbild', farbe: farben[i % 4] });
    else if (k.typ === 'bildschirm') await quelleAnlegen(Z.obs, { rolle: k.rolle, typ: 'bildschirm', kind: Z.bildschirmKind });
    else await quelleAnlegen(Z.obs, { rolle: k.rolle, typ: 'geraet', kind: Z.gefunden.kamera.kind, prop: Z.gefunden.kamera.prop, wert: k.wert });
  }
  if (!Z.kameras.some((k) => k.typ === 'handy')) Z.handy = Z.handy?.id ? { ...Z.handy, rolle: null } : null;
  for (const m of Z.mikros) {
    if (m.typ === 'datei') await quelleAnlegen(Z.obs, { rolle: m.rolle, typ: 'datei', pfad: (TEST.get('testaudio') || '').split(',')[+m.wert || 0] });
    else await quelleAnlegen(Z.obs, { rolle: m.rolle, typ: 'geraet', kind: Z.gefunden.mikro.kind, prop: Z.gefunden.mikro.prop, wert: m.wert });
  }
  // Programm zeigt bis zur Bildaufteilung die erste Bildquelle
  const erste = 'Vollbild ' + Z.kameras[0].rolle;
  await szeneAusVorlage(Z.obs, erste, null, { A: Z.kameras[0].rolle }, Z.mikros.map((m) => m.rolle));
  await Z.obs.call('SetCurrentProgramScene', { sceneName: erste }); setzeProgramm(erste);
  $('quellenStatus').textContent = `${Z.kameras.length} Bildquellen und ${Z.mikros.length} Mikrofone in OBS angelegt.`;
  $('quellenKacheln').innerHTML = '';
  for (const k of Z.kameras) $('quellenKacheln').append(el('div', { class: 'kachel' }, `<canvas width="320" height="180" data-source="${esc(k.rolle)}"></canvas><div class="unter"><span>${esc(k.rolle)}</span><span>${esc(k.geraet.split(' (')[0])}</span></div>`));
  for (const m of Z.mikros) $('quellenKacheln').append(el('div', { class: 'kachel', style: 'background:var(--panel);padding:12px', 'data-pegelbox': '1' }, `<div style="font-size:13px;margin-bottom:8px"><b>${esc(m.rolle)}</b> <span class="hinweis">${esc(m.geraet)}</span></div>${meterHtml(m.rolle)}<div class="dbwert hinweis mono" style="margin-top:4px"></div>`));
  handyAnzeigen();
}
$('quellenAnlegen').onclick = () => sicher($('quellenAnlegen'), async () => {
  const vorher = JSON.stringify(Z.kameras.map((k) => [k.rolle, k.typ, k.wert]));
  Object.assign(Z, auswahlLesen());
  await anwendenQuellen(); Z.angewendet.add(1);
  proto('quellen', { kameras: Z.kameras.map((k) => k.geraet), mikros: Z.mikros.map((m) => m.geraet) });
  if (Z.weitester > 1) await nachziehen(1, vorher !== JSON.stringify(Z.kameras.map((k) => [k.rolle, k.typ, k.wert])));
  tonFormular(); vorlagenFormular(); bbFormular();
  $('weiter1').disabled = false; $('weiter1').className = '';
  speichern();
});
function handyAnzeigen() {
  const b = $('handyBox'); b.innerHTML = '';
  if (!Z.handy?.rolle) return;
  b.innerHTML = `<div class="karte qr"><div class="code" id="qrCode"></div><div><b>${esc(Z.handy.rolle)}: Smartphone verbinden</b><p class="hinweis" style="margin:4px 0 8px">QR-Code mit der Handykamera scannen, Kamera erlauben – fertig. Keine App nötig. Der Link bleibt gespeichert, nächstes Mal geht es ohne neuen Code.</p><code>${esc(Z.handy.push)}</code></div></div>`;
  if (window.QRCode) new QRCode($('qrCode'), { text: Z.handy.push, width: 116, height: 116, correctLevel: QRCode.CorrectLevel.M });
  else $('qrCode').innerHTML = '<span class="hinweis" style="color:#333">QR-Code braucht Internet</span>';
}
$('weiter1').onclick = () => zeige(2);

// Nach einer Änderung in Schritt n die späteren, schon erledigten Schritte nachziehen
async function nachziehen(ab, bildquellenGeaendert = true) {
  const meldungen = [];
  if (ab < 2 && Z.angewendet.has(2)) { await anwendenTon(); const ohne = Z.mikros.filter((m) => !m.ton).map((m) => m.rolle); if (ohne.length) meldungen.push(`${ohne.join(', ')} neu einmessen`); }
  if (ab < 3 && Z.angewendet.has(3)) { await anwendenSzenen(); meldungen.push('Szenen neu aufgebaut'); }
  if (ab < 4 && Z.angewendet.has(4) && (Z.logo || Z.bb)) { await anwendenGrafik({ still: true }); meldungen.push('Grafik neu eingefügt und geprüft'); }
  if (ab < 5 && Z.angewendet.has(5)) { await anwendenZuspieler(); meldungen.push('Zuspieler neu eingebettet'); }
  if (Z.ablauf.length) { const kaputt = Z.ablauf.filter((p) => !alleSzenen().includes(p.szene)); if (kaputt.length) meldungen.push(`${kaputt.length} Punkt(e) im Ablaufplan brauchen eine neue Szene`); }
  if (meldungen.length) {
    const sec = document.querySelector('section.schritt.aktiv');
    sec.querySelector('.nachzug')?.remove();
    sec.append(el('div', { class: 'okbox nachzug' }, `Automatisch angepasst: ${esc(meldungen.join(' · '))}.`));
    proto('nachgezogen', meldungen.join(' · '));
  }
}

// ---------- 2 Ton ----------
async function anwendenTon() {
  const mit = Z.mikros.filter((m) => m.ton?.kette);
  if (!mit.length) return;
  logGruppe('Gespeicherte Einmessung übernehmen (UC2)');
  for (const m of mit) await ketteAnwenden(Z.obs, m.rolle, m.ton.kette);
}
// ---------- Übersprechen (für die Kamera-Automatik) ----------
const sprecherMikros = () => Z.mikros.filter((m) => m.kamera).map((m) => m.rolle);
function ueAnzeigen() {
  const mk = sprecherMikros();
  $('uePruefung').style.display = mk.length >= 2 ? '' : 'none';
  if (mk.length < 2) return;
  const fehlt = Z.mikros.filter((m) => m.kamera && !m.ton).map((m) => m.rolle);
  $('ueStart').disabled = !!fehlt.length;
  $('ueStatus').textContent = fehlt.length ? `Erst ${fehlt.join(' und ')} einmessen.` : '';
  $('ueDemoEng').style.display = Z.fake ? '' : 'none';
  $('ueStart').textContent = Z.uebersprechen ? 'Probe wiederholen' : 'Gesprächsprobe starten';
  ueErgebnisZeigen();
}
function ueErgebnisZeigen() {
  const u = Z.uebersprechen; const box = $('ueErgebnis');
  if (!u) { box.innerHTML = ''; return; }
  const zeilen = Object.entries(u.paare).map(([k, v]) => { const [von, nach] = k.split('→'); return `<tr><td>Stimme an ${esc(von)}</td><td>im ${esc(nach)}</td><td class="mono">${fmtDbRel(v)}</td></tr>`; }).join('');
  const satz = u.fehlt.length ? `${u.fehlt.join(' und ')} hat nicht genug gesprochen – bitte die Probe wiederholen. Bis dahin arbeitet die Automatik mit dem Standard (${REGIE.vorsprungDb} dB).`
    : u.stufe === 'gruen' ? `Gut getrennt (${fmtLu(u.abstand)} dB). Die Kamera-Automatik arbeitet mit dem vollen Vorsprung von ${u.vorsprung} dB.`
    : u.stufe === 'gelb' ? `Mäßig getrennt (${fmtLu(u.abstand)} dB). Die Automatik arbeitet mit ${u.vorsprung} dB Vorsprung – das klappt, sie nimmt aber eher die Totale. Besser: Mikros näher an den Mund (Ansteckmikro) oder weiter auseinander.`
    : `Zu starkes Übersprechen (${fmtLu(u.abstand)} dB): Die Automatik würde falsch schneiden. Der Ablaufplan schaltet sie deshalb nicht von selbst ein. Mikros näher an den Mund (Ansteckmikro) oder weiter auseinander stellen und neu prüfen.`;
  box.innerHTML = `<div class="${u.stufe === 'gruen' ? 'okbox' : u.stufe === 'gelb' ? 'warnbox' : 'fehlerbox'}">${esc(satz)}${u.veraltet ? '<br><b>Ein Mikro wurde neu eingemessen – bitte die Probe wiederholen.</b>' : ''}</div>${zeilen ? `<table class="ersatz uetab"><tbody>${zeilen}</tbody></table>` : ''}`;
}
$('ueDemoEng').onclick = () => { Z.roh.uebersprechen = Z.roh.uebersprechen === 4 ? 14 : 4; $('ueDemoEng').textContent = Z.roh.uebersprechen === 4 ? 'Vorführung: Mikros wieder normal' : 'Vorführung: Mikros stehen eng beieinander'; proto('demo_uebersprechen', Z.roh.uebersprechen); };
$('ueStart').onclick = () => sicher($('ueStart'), async () => {
  const mk = sprecherMikros(); const dauer = 15000; const t0 = performance.now();
  logGruppe('Übersprechen prüfen (Gesprächsprobe)');
  if (Z.fake) { Z.roh.gespraech = true; Z.roh.gespraechSlot = 5; Z.roh.gespraechStart = (performance.now() - Z.roh.t0) / 1000; }
  const iv = setInterval(() => { $('ueStatus').textContent = `Sprecht abwechselnd … noch ${Math.max(0, Math.ceil((dauer - (performance.now() - t0)) / 1000))} s`; }, 250);
  let bloecke;
  try {
    bloecke = await gespraechsprobe(Z.obs, mk, dauer, (b) => {
      const s = Object.entries(b).sort((x, y) => y[1] - x[1])[0];
      $('ueStatus').dataset.jetzt = s && s[1] > REGIE.schwelleDb ? s[0] : '';
    });
  } finally { clearInterval(iv); if (Z.fake) { Z.roh.gespraech = false; Z.roh.gespraechSlot = 0; } }
  Z.uebersprechen = uebersprechenAuswerten(bloecke, mk);
  $('ueStatus').textContent = '';
  proto('uebersprechen', { abstand: Z.uebersprechen.abstand, vorsprung: Z.uebersprechen.vorsprung, stufe: Z.uebersprechen.stufe, fehlt: Z.uebersprechen.fehlt });
  ueErgebnisZeigen(); speichern(); $('ueStart').textContent = 'Probe wiederholen';
});
function tonFormular() {
  const l = $('tonListe'); l.innerHTML = '';
  for (const m of Z.mikros) {
    const k = el('div', { class: 'karte mik', 'data-pegelbox': '1' });
    k.innerHTML = `<div class="kopf"><div><b>${esc(m.rolle)}</b> <small>${esc(m.geraet)}</small></div><button class="klein">${m.ton ? 'Neu einmessen' : 'Einmessen'}</button></div>
      ${meterHtml(m.rolle, true)}<div class="dbwert mono hinweis" style="text-align:right;margin-top:4px"></div>
      <div class="phase"></div><div class="ergebnis"></div>`;
    const btn = k.querySelector('button'), ph = k.querySelector('.phase'), erg = k.querySelector('.ergebnis');
    if (m.ton) erg.innerHTML = tonErgebnisHtml(m);
    feinEinstellen(k, m);
    btn.onclick = () => sicher(btn, async () => {
      logGruppe(`Ton einmessen: ${m.rolle} (UC2)`);
      proto(m.ton ? 'neu_einmessen' : 'einmessen', m.rolle);
      erg.innerHTML = '';
      let rest = 5; ph.textContent = `Sprich jetzt in normaler Lautstärke … ${rest}`;
      const iv = setInterval(() => { rest--; if (rest > 0) ph.textContent = `Sprich jetzt in normaler Lautstärke … ${rest}`; }, 1000);
      const r = await tonEinrichten(Z.obs, m.rolle, {
        ziel: ziel(),
        onPhase: (p) => { if (p !== 'messen') clearInterval(iv); ph.textContent = { messen: ph.textContent, filter: 'Filterkette wird in OBS angelegt …', pruefen: 'Kontrollmessung – bitte weitersprechen …', nachregeln: 'Noch nicht im Ziel – regle nach und messe erneut …' }[p]; },
      });
      clearInterval(iv); ph.textContent = '';
      if (r.fehler) { erg.innerHTML = `<div class="fehlerbox">${esc(r.fehler)}</div>`; proto('einmessen_fehler', m.rolle); return; }
      Z.filter += r.kette.length; m.ton = { kette: r.kette, vorher: r.vorher, nachher: r.nachher, korrektur: r.korrektur, ziel: Z.zielKey };
      proto('eingemessen', { mikro: m.rolle, vorher: r.vorher.lautheit, nachher: r.nachher.lautheit, korrektur: r.korrektur });
      if (Z.uebersprechen && m.kamera) Z.uebersprechen.veraltet = true; // neue Filterkette → Übersprechen neu prüfen
      erg.innerHTML = tonErgebnisHtml(m); feinEinstellen(k, m);
      btn.textContent = 'Neu einmessen'; Z.angewendet.add(2); speichern(); ueAnzeigen();
    });
    l.append(k);
  }
  ueAnzeigen();
}
function tonErgebnisHtml(m) {
  const r = m.ton; const z = ziel(); const ok = Math.abs(r.nachher.lautheit - z.lufs) <= TOLERANZ_LU;
  return `<div class="vergleich"><span class="hinweis">vorher</span><span class="gross" style="color:var(--muted)">${fmtL(r.vorher.lautheit)}</span><span>→</span><span class="hinweis">${r.nachher.geschaetzt ? 'erwartet' : 'nachher'}</span><span class="gross" style="color:${ok ? 'var(--green)' : 'var(--amber)'}">${fmtL(r.nachher.lautheit)}</span><span class="hinweis">Ziel ${z.kurz} · Spitze ${fmtDb(r.nachher.spitzeDb)}</span></div>
    ${r.kette.find((k) => k.kind === 'gain_filter')?.settings.db >= 29.9 && !r.nachher.geschaetzt ? `<div class="warnbox" style="margin-top:10px">Das Mikro ist sehr leise eingestellt – der Assistent ist schon bei der höchsten Verstärkung (+30 dB). Dreh am Mikro oder Audio-Interface den Eingangspegel (Gain) etwas auf und miss neu ein. Digital verstärken hebt auch das Rauschen.</div>` : ''}
    ${r.nachher.geschaetzt ? `<div class="hinweis" style="margin-top:6px">Werte geändert – „erwartet“ ist gerechnet, nicht gemessen. Zur Sicherheit neu einmessen.</div>` : r.korrektur ? `<div class="hinweis" style="margin-top:6px">Nach der Kontrollmessung um ${fmtDbRel(r.korrektur)} nachgeregelt.</div>` : ''}
    <div class="chips">${r.kette.map((f) => `<span class="chip">${esc(f.name)}<i>${esc(f.info)}</i></span>`).join('')}</div>`;
}
// Stufe B / Erweitert: Filterwerte von Hand ändern
function feinEinstellen(karte, m) {
  karte.querySelector('.fein')?.remove();
  if (!m.ton) return;
  const komp = m.ton.kette.find((k) => k.kind === 'compressor_filter'), gain = m.ton.kette.find((k) => k.kind === 'gain_filter'), lim = m.ton.kette.find((k) => k.kind === 'limiter_filter');
  const f = el('div', { class: 'fein nur-erw' }, `<div class="feinraster">
    <label class="feld">Kompressor ab (dB)<input type="number" step="1" data-k="thr" value="${komp.settings.threshold}"></label>
    <label class="feld">Verhältnis (x:1)<input type="number" step="0.5" min="1" data-k="ratio" value="${komp.settings.ratio}"></label>
    <label class="feld">Verstärkung (dB)<input type="number" step="0.5" data-k="gain" value="${gain.settings.db}"></label>
    <label class="feld">Limiter (dBFS)<input type="number" step="0.5" max="0" data-k="lim" value="${lim.settings.threshold}"></label>
    <button class="zweit klein">Werte übernehmen</button></div>`);
  f.querySelector('button').onclick = () => sicher(f.querySelector('button'), async () => {
    const w = (k) => +f.querySelector(`[data-k=${k}]`).value;
    logGruppe(`Filter von Hand: ${m.rolle}`);
    komp.settings = { ...komp.settings, threshold: w('thr'), ratio: Math.max(1, w('ratio')) }; await filterEinstellen(Z.obs, m.rolle, komp);
    const gAlt = gain.settings.db; gain.settings = { db: clamp(w('gain'), -30, 30) }; await filterEinstellen(Z.obs, m.rolle, gain);
    if (gain.settings.db !== gAlt || w('thr') !== komp.settings.threshold) m.ton.nachher = { ...m.ton.nachher, lautheit: +(m.ton.nachher.lautheit + gain.settings.db - gAlt).toFixed(1), geschaetzt: true };
    lim.settings = { ...lim.settings, threshold: Math.min(0, w('lim')) }; await filterEinstellen(Z.obs, m.rolle, lim);
    proto('filter_hand', { mikro: m.rolle, thr: w('thr'), ratio: w('ratio'), gain: w('gain'), lim: w('lim') });
    karte.querySelector('.ergebnis').innerHTML = tonErgebnisHtml(m); feinEinstellen(karte, m); speichern();
  });
  karte.append(f);
}
$('weiter2').onclick = () => { if (Z.mikros.some((m) => m.ton)) Z.angewendet.add(2); zeige(3); };

// ---------- 3 Bild ----------
function vorlageSvg(name) {
  const f = VORLAGEN[name].felder; const W = 160, H = 90; const farbe = { A: '#3a4250', B: '#5aa0ff', C: '#3ecf8e' };
  return `<svg viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#000"/>${f.map((x) => `<rect x="${x.x * W + 1}" y="${x.y * H + 1}" width="${x.w * W - 2}" height="${x.h * H - 2}" rx="2" fill="${farbe[x.slot]}" stroke="#0c0e11" stroke-width="1.5"/><text x="${(x.x + x.w / 2) * W}" y="${(x.y + x.h / 2) * H + 4}" font-size="11" font-family="IBM Plex Mono,monospace" fill="#fff" text-anchor="middle">${x.slot}</text>`).join('')}</svg>`;
}
function vorlagenFormular() {
  const n = Z.kameras.length; const erlaubt = vorlagenFuer(n);
  const v = $('vorlagen'); v.innerHTML = '';
  $('vorlagenHilfe').textContent = n < 2
    ? 'Mit einer Bildquelle gibt es nur das Vollbild. Füge in Schritt 2 eine zweite Kamera oder den Bildschirm hinzu, um Aufteilungen zu nutzen.'
    : `Passend zu deinen ${n} Bildquellen. Jede Aufteilung wird eine Szene und damit eine Taste beim Live-Schalten. Vollbild je Bildquelle ist immer dabei.`;
  for (const name of erlaubt) {
    const b = el('button', { class: 'vorlage' + (Z.vorlagen.has(name) ? ' an' : ''), type: 'button' }, `${vorlageSvg(name)}<span class="n">${esc(name)}<i>✓</i></span><small class="kamzahl">${VORLAGEN[name].kam} Bilder</small>`);
    b.onclick = () => { Z.vorlagen.has(name) ? Z.vorlagen.delete(name) : Z.vorlagen.add(name); b.classList.toggle('an'); slotsZeigen(); };
    v.append(b);
  }
  for (const [id, i] of [['slotA', 0], ['slotB', 1], ['slotC', 2]]) {
    const s = $(id); s.innerHTML = ''; Z.kameras.forEach((k) => s.append(new Option(`${k.rolle} – ${k.geraet.split(' (')[0]}`, k.rolle)));
    const slot = id.slice(-1); const gewuenscht = Z.zuordnung[slot];
    s.value = bildRollen().includes(gewuenscht) ? gewuenscht : Z.kameras[Math.min(i, n - 1)]?.rolle;
  }
  slotsZeigen();
}
function slotsZeigen() {
  const n = Z.kameras.length; const aktiv = [...Z.vorlagen].filter((v) => VORLAGEN[v] && VORLAGEN[v].kam <= n);
  $('slotZeile').style.display = n < 2 ? 'none' : '';
  $('slotCFeld').style.display = aktiv.some((v) => VORLAGEN[v].kam >= 3) ? '' : 'none';
}
function szenenPlan() {
  const n = Z.kameras.length; const rollen = bildRollen();
  const zu = { A: rollen[0], B: rollen[1] || rollen[0], C: rollen[2] || rollen[1] || rollen[0] };
  for (const s of ['A', 'B', 'C']) if (rollen.includes(Z.zuordnung[s])) zu[s] = Z.zuordnung[s];
  const plan = Z.kameras.map((k) => ({ name: 'Vollbild ' + k.rolle, vorlage: null, zu: { A: k.rolle } }));
  for (const v of Object.keys(VORLAGEN)) if (Z.vorlagen.has(v) && VORLAGEN[v].kam <= n) {
    const eigen = Z.szenenZu[v]; const z = { ...zu };
    if (eigen) for (const s of Object.keys(eigen)) if (rollen.includes(eigen[s])) z[s] = eigen[s];
    plan.push({ name: v, vorlage: v, zu: z });
  }
  return plan.slice(0, 10);
}
async function anwendenSzenen() {
  logGruppe('Szenen aus Vorlagen anlegen (UC3)');
  const plan = szenenPlan();
  const tonquellen = [...Z.mikros.map((m) => m.rolle)];
  const { scenes } = await Z.obs.call('GetSceneList');
  for (const alt of Z.szenen) if (!plan.some((p) => p.name === alt) && alt !== Z.program && scenes.some((s) => s.sceneName === alt)) await Z.obs.call('RemoveScene', { sceneName: alt }).catch(() => {});
  for (const p of plan) { $('szenenStatus').textContent = `lege „${p.name}“ an …`; await szeneAusVorlage(Z.obs, p.name, p.vorlage, p.zu, tonquellen); }
  Z.szenen = plan.map((p) => p.name); Z.szenenInfo = Object.fromEntries(plan.map((p) => [p.name, p]));
  Z.grafik = null;
  await Z.obs.call('SetCurrentProgramScene', { sceneName: Z.szenen[0] }); setzeProgramm(Z.szenen[0]);
  $('szenenStatus').textContent = `${Z.szenen.length} Szenen angelegt – jede ist eine Taste beim Live-Schalten.`;
  szenenKachelnRendern();
}
function szenenKachelnRendern() {
  const box = $('szenenKacheln'); box.innerHTML = '';
  Z.szenen.forEach((s, i) => box.append(szenenKachel(s, i, 'kachel')));
  $('tauschHinweis').style.display = Z.szenen.some((s) => Z.szenenInfo[s]?.vorlage) ? '' : 'none';
}
function zuText(info) { return info?.vorlage ? Object.entries(info.zu).filter(([s]) => felderVon(info.vorlage).some((f) => f.slot === s)).map(([s, r]) => `${s}: ${r}`).join(' · ') : ''; }
function szenenKachel(s, i, klasse) {
  const info = Z.szenenInfo[s];
  const d = el(klasse === 'mv' ? 'div' : 'div', { class: klasse === 'mv' ? 'mv' + (s === Z.program ? ' pgm' : '') : 'kachel', 'data-szene': s });
  d.innerHTML = `<canvas width="320" height="180" data-scene="${esc(s)}"></canvas><div class="unter">${i < 10 ? `<span class="taste">${(i + 1) % 10}</span>` : ''}<span class="sname" title="${esc(s)}">${esc(s)}</span>${info?.vorlage ? `<button class="tausch" title="Kameras in dieser Szene tauschen">⇄</button>` : ''}${s.startsWith('Zuspieler: ') ? '<span class="zstag">▶</span>' : ''}</div>${info?.vorlage ? `<div class="zuinfo">${esc(zuText(info))}</div>` : ''}`;
  if (klasse === 'mv') d.onclick = (e) => { if (!e.target.closest('.tausch,.tauschbox')) schalteAuf(s, 'klick'); };
  const t = d.querySelector('.tausch'); if (t) t.onclick = (e) => { e.stopPropagation(); tauschDialog(d, s); };
  return d;
}
function tauschDialog(kachel, szene) {
  kachel.querySelector('.tauschbox')?.remove();
  const info = Z.szenenInfo[szene]; const felder = felderVon(info.vorlage);
  const box = el('div', { class: 'tauschbox' });
  box.innerHTML = felder.map((f) => `<label>${f.slot}<select data-slot="${f.slot}">${bildRollen().map((r) => `<option ${info.zu[f.slot] === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>`).join('') + '<button class="klein">Tauschen</button><button class="klein zweit">×</button>';
  box.querySelector('button.zweit').onclick = (e) => { e.stopPropagation(); box.remove(); };
  box.querySelector('button:not(.zweit)').onclick = (e) => sicher(e.target, async () => {
    e.stopPropagation();
    const neu = { ...info.zu }; box.querySelectorAll('select').forEach((s) => (neu[s.dataset.slot] = s.value));
    logGruppe(`Kameras tauschen in „${szene}“`);
    await zuordnungAendern(Z.obs, szene, info.vorlage, info.zu, neu, bildRollen());
    proto('kamera_getauscht', { szene, von: zuText(info), nach: zuText({ ...info, zu: neu }) });
    info.zu = neu; Z.szenenZu[szene] = neu; speichern();
    if (Z.grafik) await quelleInSzenenZeigen(Z.obs, [szene], LOGO_NAME, logoSzenen().includes(szene));
    kachel.querySelector('.zuinfo').textContent = zuText(info); box.remove();
    if (Z.grafik) {
      const k = await kollisionPruefen(Z.obs, [szene], LOGO_NAME, { bauchbinde: Z.bb?.seite });
      if (k.treffer.length) { const m = `Achtung: In „${szene}“ verdeckt das Logo jetzt ${k.treffer[0].quelle}.`; Z.schritt === 8 ? meldung(m, 'warn') : alertInline(m); }
    }
  });
  box.onclick = (e) => e.stopPropagation();
  kachel.append(box);
}
$('szenenBauen').onclick = () => sicher($('szenenBauen'), async () => {
  Z.zuordnung = { A: $('slotA').value, B: $('slotB').value, C: $('slotC').value };
  for (const v of Object.keys(Z.szenenZu)) if (!Z.vorlagen.has(v)) delete Z.szenenZu[v];
  await anwendenSzenen(); Z.angewendet.add(3);
  proto('szenen', { anzahl: Z.szenen.length, vorlagen: [...Z.vorlagen] });
  if (Z.weitester > 3) await nachziehen(3);
  $('weiter3').disabled = false; $('weiter3').className = '';
  bbFormular(); speichern();
});
$('weiter3').onclick = () => zeige(4);

// ---------- 4 Grafik ----------
let logoDaten = null; // { pfad, dataUrl }
function beispielLogo() {
  const c = document.createElement('canvas'); c.width = 420; c.height = 150; const x = c.getContext('2d');
  x.fillStyle = 'rgba(12,14,17,.88)'; x.beginPath(); x.roundRect(4, 4, 412, 142, 22); x.fill();
  x.fillStyle = '#ff3b30'; x.beginPath(); x.arc(74, 75, 26, 0, 7); x.fill();
  x.fillStyle = '#fff'; x.font = '700 46px "IBM Plex Sans", sans-serif'; x.fillText('CAMPUS', 120, 72);
  x.font = '600 30px "IBM Plex Mono", monospace'; x.fillStyle = '#9aa2ad'; x.fillText('LIVE · TV', 122, 112);
  return c.toDataURL('image/png');
}
$('logoDatei').onchange = () => {
  const f = $('logoDatei').files[0]; if (!f) return;
  const r = new FileReader(); r.onload = () => { logoDaten = { pfad: 'C:\\Users\\Studio\\Bilder\\' + f.name, dataUrl: r.result }; $('logoName').textContent = f.name; }; r.readAsDataURL(f);
};
async function logoRegistrieren(logo) {
  if (!Z.fake) return logo.pfad;
  const img = new Image(); img.src = logo.dataUrl || beispielLogo(); await img.decode().catch(() => {});
  Z.roh.images.set(logo.pfad, img); return logo.pfad;
}
async function anwendenGrafik({ still = false } = {}) {
  // Bauchbinden zuerst: Ihr Platz ist reserviert und fließt in die Logo-Prüfung ein
  if (Z.bb) await anwendenBauchbinden({ still });
  if (Z.logo) {
    logGruppe('Grafik einfügen & Kollision prüfen (UC4)');
    const datei = await logoRegistrieren(Z.logo);
    await grafikEinfuegen(Z.obs, Z.szenen, { datei, ecke: Z.logo.ecke }); Z.grafik = LOGO_NAME;
    await logoAufFolienAus();
    await kollisionZeigen(Z.logo.ecke, { still });
  }
}
$('logoEinfuegen').onclick = () => sicher($('logoEinfuegen'), async () => {
  if (!Z.fake && !$('logoPfad').value.trim()) throw new Error('Bitte den Pfad zur Bilddatei eintragen.');
  if (Z.fake && !logoDaten) logoDaten = Z.logo?.dataUrl ? { pfad: Z.logo.pfad, dataUrl: Z.logo.dataUrl } : { pfad: 'C:\\Users\\Studio\\Bilder\\campus-live-logo.png', dataUrl: beispielLogo() };
  Z.logo = Z.fake ? { ecke: $('logoEcke').value, pfad: logoDaten.pfad, dataUrl: logoDaten.dataUrl } : { ecke: $('logoEcke').value, pfad: $('logoPfad').value.trim() };
  logGruppe('Grafik einfügen & Kollision prüfen (UC4)');
  const datei = await logoRegistrieren(Z.logo);
  await grafikEinfuegen(Z.obs, Z.szenen, { datei, ecke: Z.logo.ecke }); Z.grafik = LOGO_NAME;
  await logoAufFolienAus();
  proto('logo', Z.logo.ecke);
  await kollisionZeigen(Z.logo.ecke);
  Z.angewendet.add(4); speichern();
});
$('logoSkip').onclick = () => sicher($('logoSkip'), async () => {
  if (Z.grafik) { await quelleEntfernenFallsDa(Z.obs, LOGO_NAME); Z.grafik = null; }
  Z.logo = null; $('kollision').innerHTML = '<div class="okbox">Ohne Logo.</div>'; proto('logo', 'ohne'); speichern();
});
async function kollisionZeigen(ecke, { still = false } = {}) {
  const { c, treffer } = await kollisionPruefen(Z.obs, Z.szenen, Z.grafik, { bauchbinde: Z.bb?.seite });
  const k = $('kollision');
  const folien = logoFreieSzenen();
  const folienSatz = folien.length ? ` In ${folien.map((s) => `„${esc(s)}“`).join(', ')} bleibt es aus – Folien haben bis in die Ecken Inhalt.` : '';
  if (!treffer.length) { k.innerHTML = `<div class="okbox">✓ Geprüft in ${Z.szenen.length} Szenen: Das Logo ${ECKEN[ecke]} verdeckt kein Kamerabild${Z.bb ? ' und nicht die Bauchbinde' : ''}.${folienSatz}</div>`; return; }
  const frei = await freieEcke(Z.obs, Z.szenen, null, { bauchbinde: Z.bb?.seite });
  proto('kollision', { ecke, treffer: treffer.map((t) => `${t.szene}: ${t.quelle} ${t.anteil}%`) });
  // Stufe A (oder automatisches Nachziehen): selbst in die freie Ecke verschieben
  if (frei && (stufe().autoKollision || still)) {
    logGruppe(`Grafik automatisch nach ${ECKEN[frei]} verschoben`);
    await grafikVerschieben(Z.obs, Z.szenen, Z.grafik, frei); Z.logo.ecke = frei; $('logoEcke').value = frei;
    proto('kollision_behoben', { art: 'auto', ecke: frei });
    k.innerHTML = `<div class="okbox">✓ Das Logo ${ECKEN[ecke]} hätte ${esc(treffer[0].quelle === 'Bauchbinde' ? 'die Bauchbinde' : treffer[0].quelle)} in „${esc(treffer[0].szene)}“ verdeckt. Der Assistent hat es nach <b>${ECKEN[frei]}</b> verschoben.</div>`;
    speichern(); return;
  }
  const t = treffer.sort((a, b) => b.anteil - a.anteil)[0];
  const pct = (v, g) => (v / g * 100).toFixed(2) + '%';
  const ix = Math.max(t.grafik.x, t.bild.x), iy = Math.max(t.grafik.y, t.bild.y);
  const iw = Math.min(t.grafik.x + t.grafik.w, t.bild.x + t.bild.w) - ix, ih = Math.min(t.grafik.y + t.grafik.h, t.bild.y + t.bild.h) - iy;
  const satz = (x) => x.quelle === 'Bauchbinde' ? `Es liegt auf dem Platz der Bauchbinde – das wirkt wie die Namenseinblendung der Person.` : `In „${esc(x.szene)}“ liegt es über <b>${x.anteil} %</b> von ${esc(x.quelle)}.`;
  k.innerHTML = `<div class="warnbox"><b>Achtung: Das Logo ${ECKEN[ecke]} stört.</b><br>
    ${treffer.map(satz).join('<br>')}
    <div class="kollbild"><canvas width="420" height="236" data-scene="${esc(t.szene)}"></canvas>
      <div class="box" style="left:${pct(t.bild.x, c.w)};top:${pct(t.bild.y, c.h)};width:${pct(t.bild.w, c.w)};height:${pct(t.bild.h, c.h)}"></div>
      <div class="box x" style="left:${pct(ix, c.w)};top:${pct(iy, c.h)};width:${pct(iw, c.w)};height:${pct(ih, c.h)}"></div></div>
    <div class="zeile" style="margin-bottom:0">${frei ? `<button class="gruen" id="verschieben">In freie Ecke verschieben (${ECKEN[frei]})</button>` : '<span>Keine Ecke ist in allen Szenen frei.</span>'}<button class="zweit" id="lassen">So lassen</button></div></div>`;
  if (frei) $('verschieben').onclick = () => sicher($('verschieben'), async () => {
    logGruppe(`Grafik verschieben nach ${ECKEN[frei]} & nachprüfen`);
    await grafikVerschieben(Z.obs, Z.szenen, Z.grafik, frei); Z.logo.ecke = frei; $('logoEcke').value = frei;
    proto('kollision_behoben', { art: 'hand', ecke: frei }); speichern();
    await kollisionZeigen(frei);
  });
  $('lassen').onclick = () => { proto('kollision_gelassen', ecke); k.innerHTML = `<div class="okbox">Logo bleibt ${ECKEN[ecke]} – bewusst so entschieden.</div>`; };
}
// Bauchbinden
function bbFormular() {
  const l = $('bbListe'); l.innerHTML = '';
  const vorschlag = { 'Kamera 1': ['Prof. Dr. Maria Beispiel', 'Moderation'], 'Kamera 2': ['Jonas Muster', 'Gast · Medientechnik'], 'Kamera 3': ['Lea Probe', 'Gast'] };
  for (const k of personenKameras()) {
    const alt = Z.bb?.liste.find((x) => x.kamera === k);
    const [n, r] = alt ? [alt.name, alt.rolle] : Z.fake ? vorschlag[k] || ['', ''] : ['', ''];
    l.append(el('div', { class: 'bbzeile', 'data-kamera': k }, `<b>${esc(k)}</b><input type="text" data-f="name" placeholder="Name" value="${esc(n)}"><input type="text" data-f="rolle" placeholder="Rolle, z. B. Moderation" value="${esc(r)}">`));
  }
  if (!personenKameras().length) l.innerHTML = '<p class="hinweis">Keine Personenkamera eingerichtet.</p>';
  if (Z.bb) $('bbSeite').value = Z.bb.seite;
}
async function anwendenBauchbinden({ still = false } = {}) {
  logGruppe('Bauchbinden anlegen & prüfen (UC4)');
  const pruef = await bauchbindePruefen(Z.obs, Z.szenen, Z.bb.seite);
  if (pruef.treffer.length && pruef.frei && (stufe().autoKollision || still)) {
    proto('bauchbinde_verschoben', { von: Z.bb.seite, nach: pruef.frei, art: 'auto' }); Z.bb.seite = pruef.frei; $('bbSeite').value = pruef.frei;
  }
  for (const e of Z.bb.liste) {
    const s = await bauchbindeAnlegen(Z.obs, { ...e, seite: Z.bb.seite });
    await overlayInSzenen(Z.obs, Z.szenen, s, { an: false });
  }
  await bbErgebnisZeigen();
}
async function bbErgebnisZeigen() {
  const p = await bauchbindePruefen(Z.obs, Z.szenen, Z.bb.seite);
  const seite = Z.bb.seite === 'l' ? 'links' : 'rechts';
  if (!p.treffer.length) { $('bbErgebnis').innerHTML = `<div class="okbox">✓ ${Z.bb.liste.length} Bauchbinde(n) unten ${seite} angelegt, in allen Szenen ausgeblendet. Sie verdecken kein kleines Bild. Live blendest du sie per Knopf oder Ablaufplan ein. ${bbVorschau()}</div>`; return; }
  $('bbErgebnis').innerHTML = `<div class="warnbox">Die Bauchbinde unten ${seite} verdeckt in „${esc(p.treffer[0].szene)}“ das kleine Bild (${esc(p.treffer[0].quelle)}).
    <div class="zeile" style="margin-bottom:0">${p.frei ? `<button class="gruen klein" id="bbSeiteTauschen">Nach ${p.frei === 'l' ? 'links' : 'rechts'} setzen</button>` : ''}<button class="zweit klein" id="bbLassen">So lassen</button></div></div>`;
  if (p.frei) $('bbSeiteTauschen').onclick = () => sicher($('bbSeiteTauschen'), async () => { Z.bb.seite = p.frei; $('bbSeite').value = p.frei; proto('bauchbinde_verschoben', { nach: p.frei, art: 'hand' }); await anwendenBauchbinden(); if (Z.grafik) await kollisionZeigen(Z.logo.ecke); speichern(); });
  $('bbLassen').onclick = () => { proto('bauchbinde_gelassen'); $('bbErgebnis').innerHTML = '<div class="okbox">Bauchbinde bleibt – bewusst so entschieden.</div>'; };
}
function bbVorschau() { return `<div class="kollbild" style="margin-top:10px"><canvas width="420" height="236" data-scene="${esc(bauchbindeSzene(Z.bb.liste[0].kamera))}"></canvas></div>`; }
$('bbAnlegen').onclick = () => sicher($('bbAnlegen'), async () => {
  const liste = [...$('bbListe').querySelectorAll('.bbzeile')].map((z) => ({ kamera: z.dataset.kamera, name: z.querySelector('[data-f=name]').value.trim(), rolle: z.querySelector('[data-f=rolle]').value.trim() })).filter((x) => x.name);
  if (!liste.length) throw new Error('Bitte mindestens einen Namen eintragen.');
  Z.bb = { seite: $('bbSeite').value, liste };
  proto('bauchbinden', { anzahl: liste.length, seite: Z.bb.seite });
  await anwendenBauchbinden();
  if (Z.grafik) await kollisionZeigen(Z.logo.ecke); // Logo gegen den reservierten Platz prüfen
  Z.angewendet.add(4); speichern();
});
$('bbSkip').onclick = () => { Z.bb = null; $('bbErgebnis').innerHTML = '<div class="okbox">Ohne Bauchbinden.</div>'; proto('bauchbinden', 'ohne'); speichern(); };
$('weiter4').onclick = () => { if (Z.logo || Z.bb) Z.angewendet.add(4); zeige(5); };

// ---------- 5 Zuspieler ----------
let demoVorbereitet = false;
function demoZuspielerVorbereiten() {
  if (!Z.fake) return;
  for (const d of DEMO_ZUSPIELER) {
    let z = Z.zuspieler.find((x) => x.id === d.id);
    if (!z) { z = { id: d.id, name: d.name, art: d.art, pfad: d.pfad, aktiv: true, demo: true }; Z.zuspieler.push(z); }
    if (!z.analyse) { const t = demoTon(d.id, d.dauer); z.analyse = lautheitAnalysieren(t.kanaele, t.fs); z.urteil = zuspielerUrteil(z.analyse); if (z.urteil.stufe === 'rot') z.aktiv = false; z.ton = t; }
    if (!z.ton) z.ton = demoTon(d.id, d.dauer);
    Z.roh.media.set(d.pfad, { dauer: z.analyse.dauer, kurve: z.analyse.kurve, look: d.look || null, titel: d.titel, unter: d.unter });
  }
  if (!demoVorbereitet) { demoVorbereitet = true; zsRendern(); }
}
function kurveSvg(a, art) {
  const W = 280, H = 54; const zl = ziel().lufs - (art === 'effekt' ? 3 : 0); const gain = clamp(zl - a.integriert, -30, 20);
  const y = (l) => H - ((clamp(l + gain, zl - 25, zl + 15) - (zl - 25)) / 40) * H;
  const k = a.kurve; if (!k.length) return '';
  const schritt = Math.max(1, Math.floor(k.length / W));
  let d = ''; for (let i = 0; i < k.length; i += schritt) d += `${i ? 'L' : 'M'}${(i / k.length * W).toFixed(1)},${y(k[i] < -69 ? -100 : k[i]).toFixed(1)}`;
  return `<svg class="kurve" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><rect x="0" y="${y(zl + 5)}" width="${W}" height="${y(zl - 5) - y(zl + 5)}" fill="rgba(62,207,142,.10)"/><line x1="0" x2="${W}" y1="${y(zl)}" y2="${y(zl)}" stroke="rgba(62,207,142,.6)" stroke-dasharray="3 3"/><line x1="0" x2="${W}" y1="${y(zl + 5)}" y2="${y(zl + 5)}" stroke="rgba(255,176,32,.5)" stroke-dasharray="2 3"/><path d="${d}" fill="none" stroke="#cfe3ff" stroke-width="1.4"/></svg>`;
}
const ART_TEXT = { clip: 'Clip', musik: 'Musik', effekt: 'Effekt' };
function zsRendern() {
  const ziel_ = $('zsDemoListe'); const liste = $('zsListe');
  ziel_.innerHTML = ''; liste.innerHTML = '';
  for (const z of Z.zuspieler) {
    const a = z.analyse, u = z.urteil;
    const zeile = el('div', { class: 'zs ' + (u?.stufe || '') + (z.aktiv ? '' : ' aus') });
    const gain = a && a.integriert > -69 ? clamp(ziel().lufs - (z.art === 'effekt' ? 3 : 0) - a.integriert, -30, 20) : 0;
    zeile.innerHTML = `<label class="haken"><input type="checkbox" ${z.aktiv ? 'checked' : ''}><span><b>${esc(z.name)}</b> <small>${ART_TEXT[z.art]}${a ? ` · ${fmtLu(a.dauer)} s` : ''}</small></span></label>
      <div class="zsmess">${a ? `${kurveSvg(a, z.art)}<div class="mono hinweis">gemessen ${fmtL(a.integriert)} · angeglichen ${fmtDbRel(gain)} · Spitze ${fmtDb(a.spitze)}</div>` : '<span class="hinweis">nicht gemessen</span>'}</div>
      <div class="zsurteil"><i class="dot"></i><span>${esc(u?.text || '')}</span>${z.ton || z.datei ? '<button class="zweit klein anhoeren">▶ Anhören</button>' : ''}${u?.stufe === 'rot' && !z.aktiv ? '<button class="zweit klein trotzdem">Trotzdem nehmen</button>' : ''}${!z.demo ? '<button class="link entfernen">entfernen</button>' : ''}</div>`;
    zeile.querySelector('input').onchange = (e) => { z.aktiv = e.target.checked; proto('zuspieler_auswahl', { name: z.name, aktiv: z.aktiv }); zsRendern(); };
    zeile.querySelector('.trotzdem')?.addEventListener('click', () => { z.aktiv = true; proto('zuspieler_trotzdem', z.name); zsRendern(); });
    zeile.querySelector('.entfernen')?.addEventListener('click', () => { Z.zuspieler = Z.zuspieler.filter((x) => x !== z); zsRendern(); });
    zeile.querySelector('.anhoeren')?.addEventListener('click', (e) => anhoeren(z, e.target));
    (z.demo ? ziel_ : liste).append(zeile);
  }
  $('weiter5').disabled = !Z.angewendet.has(5); $('weiter5').className = Z.angewendet.has(5) ? '' : 'zweit';
}
let wiedergabe = null;
function anhoeren(z, btn) {
  if (wiedergabe) { wiedergabe.stop(); const war = wiedergabe.z; wiedergabe = null; document.querySelectorAll('.anhoeren').forEach((b) => (b.textContent = '▶ Anhören')); if (war === z) return; }
  proto('zuspieler_anhoeren', z.name); btn.textContent = '■ Stopp';
  if (z.ton) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const b = ctx.createBuffer(1, z.ton.kanaele[0].length, z.ton.fs); b.copyToChannel(z.ton.kanaele[0], 0);
    const g = ctx.createGain(); g.gain.value = Math.pow(10, clamp(ziel().lufs - z.analyse.integriert, -30, 20) / 20) * 0.5;
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(g).connect(ctx.destination); s.start();
    s.onended = () => { btn.textContent = '▶ Anhören'; wiedergabe = null; ctx.close(); };
    wiedergabe = { z, stop: () => { try { s.stop(); } catch (e) {} ctx.close(); } };
  } else if (z.datei) {
    const a = new Audio(URL.createObjectURL(z.datei)); a.play(); a.onended = () => { btn.textContent = '▶ Anhören'; wiedergabe = null; };
    wiedergabe = { z, stop: () => a.pause() };
  }
}
$('zsDatei').onchange = () => { const f = $('zsDatei').files[0]; if (f && !$('zsPfad').value) $('zsPfad').value = f.name; };
$('zsHinzu').onclick = () => sicher($('zsHinzu'), async () => {
  const f = $('zsDatei').files[0], pfad = $('zsPfad').value.trim(), art = $('zsArt').value;
  if (!pfad) throw new Error('Bitte den Pfad der Datei auf dem OBS-Rechner eintragen.');
  let name = (f?.name || pfad.split(/[\\/]/).pop()).replace(/\.[^.]+$/, '');
  if (art === 'effekt' && !/effekt/i.test(name)) name = 'Effekt ' + name;
  while (Z.zuspieler.some((z) => z.name === name) || alleSzenen().includes(name)) name += ' 2';
  const z = { name, art, pfad, aktiv: true, datei: f || null };
  if (f) {
    $('zsStatus').textContent = 'messe Lautheit …';
    try { z.analyse = await dateiAnalysieren(await f.arrayBuffer()); z.urteil = zuspielerUrteil(z.analyse); if (z.urteil.stufe === 'rot') z.aktiv = false; }
    catch (e) { z.urteil = { stufe: 'gelb', text: 'Ton ließ sich im Browser nicht lesen – Lautheit unbekannt, bitte selbst anhören.' }; }
    $('zsStatus').textContent = '';
  } else z.urteil = { stufe: 'gelb', text: 'ohne Datei nicht gemessen – bitte selbst anhören' };
  Z.zuspieler.push(z); proto('zuspieler_gemessen', { name, art, urteil: z.urteil.stufe, lufs: z.analyse?.integriert });
  $('zsDatei').value = ''; $('zsPfad').value = ''; zsRendern();
});
$('ducking').onchange = () => { Z.ducking = $('ducking').checked; proto('ducking', Z.ducking ? 'an' : 'aus'); };
async function anwendenZuspieler() {
  logGruppe('Zuspieler anlegen (UC6)');
  if (Z.fake) demoZuspielerVorbereiten();
  const aktiv = Z.zuspieler.filter((z) => z.aktiv);
  const mikros = Z.mikros.map((m) => m.rolle);
  // nicht mehr gewählte Zuspieler und ihre Szenen entfernen
  for (const s of Z.clipSzenen) if (!aktiv.some((z) => z.art === 'clip' && clipSzene(z.name) === s)) await Z.obs.call('RemoveScene', { sceneName: s }).catch(() => {});
  for (const z of Z.zuspieler.filter((x) => !x.aktiv)) await quelleEntfernenFallsDa(Z.obs, z.name);
  Z.clipSzenen = [];
  for (const z of aktiv) {
    $('zsStatus').textContent = `lege „${z.name}“ an …`;
    await zuspielerAnlegen(Z.obs, z, ziel(), z.analyse);
    if (z.art === 'clip') Z.clipSzenen.push(await clipSzeneAnlegen(Z.obs, z.name, mikros));
  }
  const ton = aktiv.filter((z) => z.art !== 'clip').map((z) => z.name);
  for (const n of ton) await overlayInSzenen(Z.obs, alleSzenen(), n);
  const musik = aktiv.find((z) => z.art === 'musik');
  if (musik) { await duckingSetzen(Z.obs, musik.name, mikros, Z.ducking); await stumm(Z.obs, musik.name, true); }
  $('zsStatus').textContent = `${aktiv.length} Zuspieler angelegt${Z.clipSzenen.length ? `, ${Z.clipSzenen.length} als eigene Szene` : ''}${musik && Z.ducking ? ' · Ducking an' : ''}.`;
}
$('zsAnlegen').onclick = () => sicher($('zsAnlegen'), async () => {
  await anwendenZuspieler(); Z.angewendet.add(5);
  proto('zuspieler', { aktiv: Z.zuspieler.filter((z) => z.aktiv).map((z) => z.name), ducking: Z.ducking });
  zsRendern(); speichern();
});
$('zsSkip').onclick = () => sicher($('zsSkip'), async () => {
  Z.zuspieler.forEach((z) => (z.aktiv = false)); if (Z.angewendet.has(5) || Z.clipSzenen.length) await anwendenZuspieler();
  Z.angewendet.add(5); proto('zuspieler', 'ohne'); zsRendern(); speichern(); zeige(6);
});
$('weiter5').onclick = () => zeige(6);
const musikQuelle = () => Z.angewendet.has(5) ? Z.zuspieler.find((z) => z.aktiv && z.art === 'musik')?.name : null;
const effekte = () => Z.angewendet.has(5) ? Z.zuspieler.filter((z) => z.aktiv && z.art === 'effekt') : [];
const clipVonSzene = (s) => s?.startsWith('Zuspieler: ') ? Z.zuspieler.find((z) => clipSzene(z.name) === s) : null;

// ---------- 6 Ablaufplan ----------
function planRendern() {
  const tb = $('plan').querySelector('tbody'); tb.innerHTML = '';
  const szenen = alleSzenen(); const kameras = Z.bb ? Z.bb.liste.map((b) => b.kamera) : [];
  Z.ablauf.forEach((p, i) => {
    const tr = el('tr', { class: szenen.includes(p.szene) ? '' : 'fehlt' });
    const sel = (k, opts) => `<select data-k="${k}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${p[k] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    tr.innerHTML = `<td class="nr">${i + 1}</td><td><input type="text" data-k="titel" value="${esc(p.titel)}"><input type="text" class="notiz" data-k="notiz" placeholder="Notiz" value="${esc(p.notiz)}"></td>
      <td>${sel('szene', [['', '– Szene wählen –'], ...szenen.map((s) => [s, s])])}</td>
      <td><input type="text" data-k="dauer" class="dauer" value="${fmtDauer(p.dauer)}"></td>
      <td>${sel('mikros', [['an', 'an'], ['stumm', 'stumm']])}</td>
      <td>${sel('musik', [['aus', 'aus'], ['leise', 'leise'], ['laut', 'laut']])}</td>
      <td>${sel('bauchbinde', [['', '–'], ...kameras.map((k) => [k, k])])}</td>
      <td>${sel('regie', [['fest', 'fest'], ['sprecher', 'folgt Sprecher']])}</td>
      <td class="aktionen"><button class="mini" data-a="hoch" title="nach oben">↑</button><button class="mini" data-a="runter" title="nach unten">↓</button><button class="mini" data-a="weg" title="löschen">✕</button></td>`;
    tr.querySelectorAll('[data-k]').forEach((f) => f.onchange = () => {
      const k = f.dataset.k; p[k] = k === 'dauer' ? dauerAus(f.value) : f.value;
      if (k === 'szene') { const c = clipVonSzene(p.szene); if (c?.analyse) { p.dauer = Math.ceil(c.analyse.dauer); p.mikros = 'stumm'; } planRendern(); }
      if (k === 'dauer') f.value = fmtDauer(p.dauer);
      planSumme(); speichern();
    });
    tr.querySelectorAll('[data-a]').forEach((b) => b.onclick = () => {
      const a = b.dataset.a;
      if (a === 'weg') Z.ablauf.splice(i, 1);
      if (a === 'hoch' && i > 0) [Z.ablauf[i - 1], Z.ablauf[i]] = [Z.ablauf[i], Z.ablauf[i - 1]];
      if (a === 'runter' && i < Z.ablauf.length - 1) [Z.ablauf[i + 1], Z.ablauf[i]] = [Z.ablauf[i], Z.ablauf[i + 1]];
      planRendern(); speichern();
    });
    tb.append(tr);
  });
  if (!Z.ablauf.length) tb.innerHTML = '<tr><td colspan="9" class="leerzeile">Noch kein Plan. Nimm eine Vorlage oben oder füge Punkte hinzu.</td></tr>';
  planSumme();
}
function planSumme() {
  const s = Z.ablauf.reduce((a, p) => a + p.dauer, 0);
  $('planSumme').textContent = Z.ablauf.length ? `${Z.ablauf.length} Punkte · Gesamtdauer ${fmtDauer(s)} min` : '';
}
document.querySelectorAll('[data-vorlage]').forEach((b) => b.onclick = () => {
  const art = b.dataset.vorlage;
  if (Z.ablauf.length && !confirmErsetzen()) return;
  Z.ablauf = art === 'leer' ? [] : ablaufVorlage(art, { szenen: alleSzenen(), clips: Z.zuspieler.filter((z) => z.aktiv && z.art === 'clip' && Z.angewendet.has(5)).map((z) => z.name), kameras: personenKameras() });
  for (const p of Z.ablauf) { const c = clipVonSzene(p.szene); if (c?.analyse) p.dauer = Math.ceil(c.analyse.dauer); if (!Z.bb?.liste.some((x) => x.kamera === p.bauchbinde)) p.bauchbinde = ''; if (!musikQuelle()) p.musik = 'aus'; }
  proto('ablauf_vorlage', art); $('planProbleme').innerHTML = ''; planRendern(); speichern();
});
function confirmErsetzen() { return TEST.has('test') || window.confirm('Den aktuellen Plan durch die Vorlage ersetzen?'); }
$('planZeile').onclick = () => { Z.ablauf.push({ titel: `Punkt ${Z.ablauf.length + 1}`, szene: Z.program && alleSzenen().includes(Z.program) ? Z.program : alleSzenen()[0] || '', dauer: 60, mikros: 'an', musik: 'aus', bauchbinde: '', regie: 'fest', notiz: '' }); planRendern(); speichern(); };
$('planCsv').onclick = () => {
  const plan = Z.ablauf.length ? Z.ablauf : [{ titel: 'Begrüßung', szene: alleSzenen()[0] || '', dauer: 60, mikros: 'an', musik: 'aus', bauchbinde: '', notiz: '' }];
  herunterladen('ablaufplan-vorlage.csv', ablaufAlsCsv(plan) + `\r\n;;;;;;Mögliche Szenen: ${alleSzenen().join(' | ')}\r\n`, 'text/csv;charset=utf-8');
  proto('ablauf_export');
};
$('planLaden').onchange = async () => {
  const f = $('planLaden').files[0]; if (!f) return;
  const text = (await f.text()).split(/\r?\n/).filter((z) => !/Mögliche Szenen:/.test(z)).join('\n');
  const { plan, probleme } = ablaufAusCsv(text, alleSzenen());
  Z.ablauf = plan; proto('ablauf_import', { punkte: plan.length, probleme: probleme.length });
  $('planProbleme').innerHTML = probleme.length ? `<div class="warnbox">${probleme.map(esc).join('<br>')}</div>` : `<div class="okbox">✓ ${plan.length} Punkte geladen.</div>`;
  $('planLaden').value = ''; planRendern(); speichern();
};
$('autoEnde').onchange = () => { Z.autoEnde = $('autoEnde').checked; proto('auto_ende', Z.autoEnde ? 'an' : 'aus'); speichern(); };
$('autoWeiter').onchange = () => { Z.autoWeiter = $('autoWeiter').checked; $('autoWeiterLive').checked = Z.autoWeiter; proto('auto_weiter', Z.autoWeiter ? 'an' : 'aus'); speichern(); };
$('planFertig').onclick = () => {
  const fehlt = Z.ablauf.filter((p) => !alleSzenen().includes(p.szene));
  if (fehlt.length) { $('planProbleme').innerHTML = `<div class="fehlerbox">Bei ${fehlt.length} Punkt(en) fehlt die Szene – bitte auswählen.</div>`; return; }
  Z.angewendet.add(6); proto('ablauf', { punkte: Z.ablauf.length, dauer: Z.ablauf.reduce((a, p) => a + p.dauer, 0), auto: Z.autoWeiter }); speichern(); zeige(7);
};
$('planSkip').onclick = () => { Z.ablauf = []; Z.angewendet.add(6); proto('ablauf', 'ohne'); speichern(); zeige(7); };

// ---------- 7 Startcheck ----------
function uebersichtRendern() {
  const h = Z.uebernahmeHinweise || [];
  const hin = (s) => h.filter((x) => x.schritt === s).map((x) => x.text);
  const ton = Z.mikros.map((m) => m.ton ? `${m.rolle} ${fmtL(m.ton.nachher.lautheit)}` : `${m.rolle} nicht eingemessen`).join(' · ');
  const zs = Z.zuspieler.filter((z) => z.aktiv);
  const reihen = [
    [1, 'Kameras & Mikros', Z.kameras.length ? `${Z.kameras.map((k) => `${k.rolle}: ${k.geraet.split(' (')[0]}`).join(' · ')} · ${Z.mikros.length} Mikros` : '–', Z.angewendet.has(1) ? 'gruen' : 'grau'],
    [2, 'Ton', (ton || '–') + (Z.uebersprechen ? ` · Übersprechen ${fmtLu(Z.uebersprechen.abstand ?? 0)} dB` : ''), Z.mikros.every((m) => m.ton) ? (Z.uebersprechen?.stufe === 'rot' || Z.uebersprechen?.veraltet ? 'gelb' : 'gruen') : 'gelb'],
    [3, 'Bildaufteilung', Z.szenen.length ? `${Z.szenen.length} Szenen` : 'noch nicht angelegt', Z.szenen.length ? 'gruen' : 'grau'],
    [4, 'Grafik', [Z.logo ? `Logo ${ECKEN[Z.logo.ecke]}` : 'kein Logo', Z.bb ? `${Z.bb.liste.length} Bauchbinde(n) ${Z.bb.seite === 'l' ? 'links' : 'rechts'}` : 'keine Bauchbinden'].join(' · '), Z.logo || Z.bb ? 'gruen' : 'grau'],
    [5, 'Zuspieler', Z.angewendet.has(5) && zs.length ? `${zs.map((z) => z.name).join(', ')}${musikQuelle() && Z.ducking ? ' · Ducking' : ''}` : 'keine', Z.angewendet.has(5) && zs.length ? (zs.some((z) => z.urteil?.stufe !== 'gruen') ? 'gelb' : 'gruen') : 'grau'],
    [6, 'Ablaufplan', Z.ablauf.length ? `${Z.ablauf.length} Punkte · ${fmtDauer(Z.ablauf.reduce((a, p) => a + p.dauer, 0))} min · ${Z.autoWeiter ? 'automatisch weiter' : '„Weiter“ von Hand'}` : 'ohne Plan – live schaltest du per Taste', Z.ablauf.length ? (Z.ablauf.every((p) => alleSzenen().includes(p.szene)) ? 'gruen' : 'rot') : 'grau'],
  ];
  $('uebersicht').innerHTML = '';
  for (const [s, titel, text, st] of reihen) {
    const hs = hin(s);
    const z = el('div', { class: 'ureihe ' + (hs.length ? 'gelb' : st) }, `<i class="dot"></i><b>${titel}</b><span>${esc(text)}${hs.length ? `<br><em>${hs.map(esc).join('<br>')}</em>` : ''}</span><button class="zweit klein">Ändern</button>`);
    z.querySelector('button').onclick = () => { proto('aendern', titel); zeige(s); };
    $('uebersicht').append(z);
  }
}
$('plattform').onchange = () => { $('server').value = $('plattform').value; keyHilfe(); };
function keyHilfe() {
  const p = $('plattform').selectedOptions[0].text;
  $('keyHilfe').innerHTML = p === 'YouTube'
    ? '<ol><li><b>studio.youtube.com</b> öffnen → oben rechts <b>Erstellen</b> → <b>Livestream starten</b>.</li><li>Unter <b>Stream-Einstellungen</b> den <b>Streamschlüssel</b> kopieren und oben einfügen.</li><li>Beim allerersten Mal schaltet YouTube Livestreams erst frei – das kann bis zu 24 Stunden dauern. Also nicht erst am Sendetag ausprobieren.</li><li>Den Live-Kontrollraum bei YouTube während der Sendung offen lassen.</li></ol>'
    : p === 'Twitch'
      ? '<ol><li>Bei <b>twitch.tv</b> anmelden → oben rechts Profilbild → <b>Creator-Dashboard</b>.</li><li>Links <b>Einstellungen</b> → <b>Stream</b>.</li><li>Beim <b>primären Stream-Schlüssel</b> auf <b>Kopieren</b> klicken und oben einfügen.</li></ol>'
      : '<p>Server-Adresse und Schlüssel bekommst du von der Stelle, die den Server betreibt (z. B. das Rechenzentrum der Hochschule).</p>';
  $('keyHilfe').insertAdjacentHTML('beforeend', '<p class="hinweis">Den Schlüssel niemandem zeigen: Wer ihn hat, kann auf deinem Kanal senden. Der Assistent gibt ihn nur an dein OBS weiter und speichert ihn nicht.</p>');
}
keyHilfe();
$('demoKey').onclick = () => { $('key').value = 'demo-' + Math.random().toString(36).slice(2, 6) + '-' + Math.random().toString(36).slice(2, 6); };
$('nurAufnahme').onchange = () => { const a = $('nurAufnahme').checked; ['plattform', 'server', 'key'].forEach((i) => ($(i).disabled = a)); };
$('pruefen').onclick = () => sicher($('pruefen'), pruefen);
async function pruefen() {
  logGruppe('Startcheck (UC5)');
  $('pruefStatus').textContent = 'prüfe Bild, Ton, Grafik, Zuspieler und Ziel …'; $('liveGehen').disabled = true;
  const nurAufnahme = $('nurAufnahme').checked;
  if (!nurAufnahme && $('key').value.trim()) await Z.obs.call('SetStreamServiceSettings', { streamServiceType: 'rtmp_custom', streamServiceSettings: { server: $('server').value.trim(), key: $('key').value.trim() } });
  const erg = await startcheck(Z.obs, { kameras: bildRollen(), mikros: Z.mikros.map((m) => m.rolle), ziel: QUALITAET[Z.qualitaet], lautZiel: ziel(), grafik: Z.grafik, szenen: Z.szenen, nurAufnahme, zuspieler: Z.angewendet.has(5) ? Z.zuspieler.filter((z) => z.aktiv) : [], ablauf: Z.ablauf.map((p) => ({ ...p, szene: alleSzenen().includes(p.szene) ? p.szene : '' })), bauchbinde: Z.bb?.seite || null, vollbild: (k) => 'Vollbild ' + k });
  if (sprecherMikros().length >= 2 && Z.ablauf.some((p) => p.regie === 'sprecher')) {
    const u = Z.uebersprechen;
    erg.push({ punkt: 'Kamera-Automatik', art: 'regie', status: u && !u.veraltet && u.stufe === 'gruen' && !u.fehlt.length ? 'gruen' : 'gelb',
      info: !u ? 'Übersprechen nicht geprüft – Automatik nutzt den Standard' : u.veraltet ? 'Mikro neu eingemessen – Übersprechen neu prüfen' : u.fehlt.length ? 'Gesprächsprobe unvollständig' : u.stufe === 'rot' ? `Übersprechen zu stark (${fmtLu(u.abstand)} dB) – bleibt aus` : `Übersprechen ${fmtLu(u.abstand)} dB · Vorsprung ${u.vorsprung} dB` });
  }
  const a = $('ampel'); a.innerHTML = '';
  for (const p of erg) {
    const z = el('div', { class: 'p ' + p.status }, `<i class="dot"></i><b>${esc(p.punkt)}</b><span>${esc(p.info)}${p.soll ? ` (Ziel ${esc(p.soll)})` : ''}</span>`);
    let fix = null;
    if (p.fix === 'unmute') fix = ['Stumm aufheben', () => Z.obs.call('SetInputMute', { inputName: p.punkt, inputMuted: false })];
    else if (p.art === 'kamera' && p.status === 'rot' && Z.demoBackup[p.punkt]) fix = ['Neu verbinden', async () => { await Z.obs.call('SetInputSettings', { inputName: p.punkt, inputSettings: Z.demoBackup[p.punkt] }); delete Z.demoBackup[p.punkt]; }];
    else if (p.art === 'mikro' && /nicht eingemessen/.test(p.info)) fix = ['Einmessen', async () => zeige(2)];
    else if (p.art === 'grafik' && p.status !== 'gruen') fix = ['Ansehen', async () => zeige(4)];
    else if (p.art === 'zuspieler' && p.status !== 'gruen') fix = ['Ansehen', async () => zeige(5)];
    else if (p.art === 'ablauf' && p.status === 'rot') fix = ['Plan öffnen', async () => zeige(6)];
    else if (p.art === 'regie' && p.status !== 'gruen') fix = ['Prüfen', async () => zeige(2)];
    else if (p.punkt === 'Stream-Ziel' && p.status === 'rot') fix = ['Key eintragen', async () => $('key').focus()];
    if (fix) { const b = el('button', { class: 'zweit klein' }, fix[0]); b.onclick = () => sicher(b, async () => { proto('fix', `${p.punkt}: ${fix[0]}`); await fix[1](); if (Z.schritt === 7 && !['Key eintragen', 'Einmessen', 'Ansehen', 'Plan öffnen', 'Prüfen'].includes(fix[0])) await pruefen(); }); z.append(b); } else z.append(el('span'));
    a.append(z);
  }
  const rot = erg.filter((p) => p.status === 'rot').length, gelb = erg.filter((p) => p.status === 'gelb').length;
  proto('startcheck', { rot, gelb, gruen: erg.length - rot - gelb });
  $('liveGehen').disabled = rot > 0;
  $('liveGehen').textContent = nurAufnahme ? 'Aufnahme starten' : 'Live gehen';
  $('pruefStatus').textContent = '';
  $('liveHinweis').textContent = rot ? `${rot} Punkt(e) rot – erst beheben, dann geht es los.` : gelb ? `Startklar. ${gelb} Hinweis(e) in Gelb kannst du bewusst in Kauf nehmen.` : 'Alles grün – du bist startklar.';
  speichern();
}
$('fMute').onclick = () => sicher($('fMute'), async () => { logGruppe('Vorführung: Fehler auslösen'); await Z.obs.call('SetInputMute', { inputName: 'Mikrofon 1', inputMuted: true }); await pruefen(); });
$('fKamera').onclick = () => sicher($('fKamera'), async () => {
  logGruppe('Vorführung: Kamera abziehen');
  const k = Z.kameras.find((x) => Z.roh.s.inputs.get(x.rolle)?.kind === 'dshow_input') || Z.kameras[0];
  const { inputSettings } = await Z.obs.call('GetInputSettings', { inputName: k.rolle });
  Z.demoBackup[k.rolle] = { video_device_id: inputSettings.video_device_id };
  await Z.obs.call('SetInputSettings', { inputName: k.rolle, inputSettings: { video_device_id: '' } }); await pruefen();
});
$('liveGehen').onclick = () => sicher($('liveGehen'), async () => {
  logGruppe('Sendung starten');
  const nurAufnahme = $('nurAufnahme').checked;
  await uebergangWaehlen(Z.obs, 'cut');
  Z.live = liveZustandNeu();
  const vorherStumm = {}; for (const n of [...Z.mikros.map((m) => m.rolle), musikQuelle()].filter(Boolean)) vorherStumm[n] = (await Z.obs.call('GetInputMute', { inputName: n })).inputMuted;
  const vorherSzene = Z.program;
  for (const n of [...Z.mikros.map((m) => m.rolle), ...Z.zuspieler.filter((z) => z.aktiv && Z.angewendet.has(5)).map((z) => z.name)]) await lautstaerke(Z.obs, n, 0);
  Z.autoWeiter = $('autoWeiter').checked; $('autoWeiterLive').checked = Z.autoWeiter; Z.autoEnde = $('autoEnde').checked;
  liveAufbauen(); apAnzeigen();
  if (Z.ablauf.length) await weiterZu(0, 'start');
  $('liveHinweis').textContent = nurAufnahme ? 'Aufnahme startet …' : 'Verbinde mit dem Server …';
  Z.beendet = false;
  try { await ausgabeStarten(Z.obs, !nurAufnahme); }
  catch (e) {
    // nicht live: Mikros, Musik und Programmbild wie vor dem Versuch
    proto('start_fehlgeschlagen', e.message); $('liveHinweis').textContent = '';
    Z.live = liveZustandNeu(); clearTimeout(Z.live.bbTimer);
    for (const [n, an] of Object.entries(vorherStumm)) await stumm(Z.obs, n, an).catch(() => {});
    if (vorherSzene && vorherSzene !== Z.program) { await schalten(Z.obs, vorherSzene).catch(() => {}); setzeProgramm(vorherSzene); }
    for (const e2 of Z.bb?.liste || []) await quelleInSzenenZeigen(Z.obs, alleSzenen(), bauchbindeSzene(e2.kamera), false).catch(() => {});
    if (Z.fake) Z.roh.gespraech = false;
    throw e;
  }
  Z.setupEnde = Z.setupEnde || performance.now(); Z.liveStart = performance.now(); Z.schnitte = 0;
  if (Z.fake) { Z.roh.gespraech = true; Z.roh.gespraechStart = (performance.now() - Z.roh.t0) / 1000; }
  liveAnzeigeAn(nurAufnahme, nurAufnahme ? 'Aufnahme läuft' : `→ ${$('plattform').selectedOptions[0].text}`);
  proto('live_start', { ziel: nurAufnahme ? 'aufnahme' : $('plattform').selectedOptions[0].text, ablauf: Z.ablauf.length, auto: Z.autoWeiter });
  zeige(8);
});

// ---------- 8 Live ----------
const liveZustandNeu = () => ({ idx: -1, start: 0, planStart: 0, pauseSeit: 0, pauseSumme: 0, endeTimer: null, eingriffIdx: -1, clipEnde: false, bbTimer: null, alleStumm: false, faders: {}, warn: {}, letzteRegel: {}, stummSet: new Set(), regieAn: false, regieLetzt: '', technik: { vorher: null, gemeldet: {}, stufe: 'gruen' } });
function liveAnzeigeAn(nurAufnahme, zielText) {
  $('hZeit').textContent = fmtZeit(Z.setupEnde - Z.start);
  $('brand').classList.add('live'); $('monitor').classList.add('live'); $('pgmLbl').classList.add('live'); $('pgmLbl').textContent = nurAufnahme ? '● REC' : 'ON AIR';
  document.querySelector('.onair .lamp').textContent = nurAufnahme ? '● REC' : 'ON AIR';
  $('liveZiel').textContent = zielText; $('technik').innerHTML = ''; $('technik').className = 'technik';
}
// Live-Zustand sichern (nur echtes OBS): Lädt der Browser neu, geht es an derselben Stelle weiter
const LIVE_SPEICHER = 'sende-assistent.live.v3';
function liveGespeichert() { try { return JSON.parse(localStorage.getItem(LIVE_SPEICHER) || 'null'); } catch (e) { return null; } }
function liveSpeichern() {
  if (Z.fake || !Z.liveStart) return;
  const e = Date.now(), pn = performance.now(), ep = (t) => (t ? e - (pn - t) : 0);
  try { localStorage.setItem(LIVE_SPEICHER, JSON.stringify({ start: ep(Z.liveStart), planStart: ep(Z.live.planStart), punktStart: ep(Z.live.start), idx: Z.live.idx, schnitte: Z.schnitte, autoWeiter: Z.autoWeiter, regieAn: !!Z.live.regieAn, alleStumm: Z.live.alleStumm, faders: Z.live.faders, ziel: $('liveZiel').textContent, setupDauer: Z.setupEnde - Z.start,
    // Nutzungsprotokoll mitsichern, damit ein Neuladen im Nutzungstest keine Daten kostet
    protoStart: ep(Z.protoStart), proto: Z.proto.slice(-3000), dauer: Z.dauer, befehle: Z.befehle, teilnehmer: Z.teilnehmer })); } catch (x) { /* egal */ }
}
async function laufendeUebernehmen(K, L, stream) {
  logGruppe('Laufende Sendung übernehmen');
  Z.qualitaet = K.qualitaet; $('qualitaet').value = K.qualitaet; $('hZiel').textContent = K.qualitaet;
  Z.zielKey = K.zielKey; stufeSetzen(K.stufe, { still: true }); zielAnzeigen();
  if (L.proto) { Z.proto = [...L.proto, ...Z.proto.map((x) => ({ ...x, t: x.t }))]; Z.protoStart = performance.now() - (Date.now() - L.protoStart); Z.proto = Z.proto.map((x, i) => (i >= L.proto.length ? { ...x, t: Math.round(performance.now() - Z.protoStart) } : x)); Z.dauer = L.dauer || {}; Z.teilnehmer = L.teilnehmer || Z.teilnehmer; }
  if (L.befehle) { Z.befehle += L.befehle; $('nBefehle').textContent = Z.befehle; $('hBefehle').textContent = Z.befehle; }
  zustandLaden(K, { ohneAbgleich: true });
  Z.angewendet = new Set(K.angewendet);
  const plan = szenenPlan(); Z.szenen = plan.map((p) => p.name); Z.szenenInfo = Object.fromEntries(plan.map((p) => [p.name, p]));
  Z.clipSzenen = Z.angewendet.has(5) ? Z.zuspieler.filter((z) => z.aktiv && z.art === 'clip').map((z) => clipSzene(z.name)) : [];
  const { scenes, currentProgramSceneName } = await Z.obs.call('GetSceneList');
  const da = (s) => scenes.some((x) => x.sceneName === s);
  const fehlt = alleSzenen().filter((s) => !da(s));
  Z.szenen = Z.szenen.filter(da); Z.clipSzenen = Z.clipSzenen.filter(da);
  const { inputs } = await Z.obs.call('GetInputList');
  Z.grafik = Z.logo && inputs.some((i) => i.inputName === LOGO_NAME) ? LOGO_NAME : null;
  Z.ablauf = K.ablauf || [];
  geraeteFormular(); tonFormular(); vorlagenFormular(); bbFormular(); zsRendern(); szenenKachelnRendern();
  for (const b of ['weiter1', 'weiter3', 'weiter5']) { $(b).disabled = false; $(b).className = 'zweit'; }
  Z.weitester = 7;
  const pn = performance.now(), e = Date.now();
  Z.live = { ...liveZustandNeu(), idx: L.idx, start: pn - (e - L.punktStart), planStart: L.planStart ? pn - (e - L.planStart) : 0, alleStumm: L.alleStumm, faders: L.faders || {} };
  Z.autoWeiter = L.autoWeiter; $('autoWeiter').checked = Z.autoWeiter; $('autoWeiterLive').checked = Z.autoWeiter;
  $('nurAufnahme').checked = !stream;
  Z.setupEnde = pn - 1; Z.start = Z.setupEnde - (L.setupDauer || 0);
  Z.liveStart = pn - (e - L.start); Z.schnitte = L.schnitte || 0; $('schnitte').textContent = Z.schnitte;
  liveAufbauen();
  for (const [n, db] of Object.entries(Z.live.faders)) faderAnzeigen(n, db);
  for (const n of [...Z.mikros.map((m) => m.rolle), musikQuelle()].filter(Boolean)) { const { inputMuted } = await Z.obs.call('GetInputMute', { inputName: n }).catch(() => ({ inputMuted: false })); stummAnzeigen(n, inputMuted); }
  $('alleStumm').classList.toggle('rotknopf', Z.live.alleStumm); $('alleStumm').textContent = Z.live.alleStumm ? 'Mikros wieder an (M)' : 'Alle Mikros stumm (M)';
  setzeProgramm(currentProgramSceneName);
  if (L.regieAn) regieSetzen(true, 'wiederaufnahme');
  liveAnzeigeAn(!stream, L.ziel || (stream ? 'Sendung läuft' : 'Aufnahme läuft'));
  proto('wiederaufgenommen', { punkt: L.idx + 1, fehlendeSzenen: fehlt.length });
  zeige(8);
  meldung(`Laufende ${stream ? 'Sendung' : 'Aufnahme'} übernommen: ${fehlt.length ? `${fehlt.length} Szene(n) fehlen in OBS.` : 'Ablaufplan, Tonpult und Automatik sind wiederhergestellt.'}`, fehlt.length ? 'warn' : 'info');
}
function liveAufbauen() {
  const mv = $('multiview'); mv.innerHTML = '';
  alleSzenen().forEach((s, i) => mv.append(szenenKachel(s, i, 'mv')));
  // Tonpult: Sprache, dann Zuspieler mit Ton
  const kanaele = [...Z.mikros.map((m) => ({ name: m.rolle, sub: m.geraet, gruppe: 'Sprache' })),
    ...Z.zuspieler.filter((z) => z.aktiv && Z.angewendet.has(5) && z.art !== 'effekt').map((z) => ({ name: z.name, sub: ART_TEXT[z.art], gruppe: 'Zuspieler' }))];
  $('pult').innerHTML = '';
  let gruppe = '';
  for (const k of kanaele) {
    if (k.gruppe !== gruppe) { gruppe = k.gruppe; $('pult').append(el('div', { class: 'pultgruppe' }, gruppe)); }
    const d = el('div', { class: 'kanal', 'data-kanal': k.name, 'data-pegelbox': '1' });
    d.innerHTML = `<div class="kname"><b>${esc(k.name)}</b><small>${esc(k.sub.split(' (')[0])}</small></div>
      <div class="kmeter">${meterHtml(k.name)}<div class="dbwert mono hinweis"></div></div>
      <div class="kfader"><input type="range" min="-30" max="10" step="0.5" value="0"><span class="fwert mono">0 dB</span><button class="mini zurueck" title="auf eingemessen zurück">0</button></div>
      <button class="stummk klein zweit">Stumm</button>
      <div class="kwarn"></div>`;
    const r = d.querySelector('input'); let t = null;
    r.oninput = () => { d.querySelector('.fwert').textContent = fmtDbRel(+r.value); clearTimeout(t); t = setTimeout(() => faderSetzen(k.name, +r.value, 'hand'), 60); };
    d.querySelector('.zurueck').onclick = () => { r.value = 0; d.querySelector('.fwert').textContent = fmtDbRel(0); faderSetzen(k.name, 0, 'hand'); };
    d.querySelector('.stummk').onclick = () => stummUmschalten(k.name, 'hand');
    $('pult').append(d);
  }
  // Effekte
  $('soundboard').innerHTML = '';
  const belegt = new Set(['M', 'K', 'A', 'P']);
  for (const e of effekte()) {
    let taste = /richtig/i.test(e.name) ? 'R' : /falsch/i.test(e.name) ? 'F' : [...e.name.toUpperCase().replace(/^EFFEKT /, '')].find((c) => /[A-Z]/.test(c) && !belegt.has(c) && !/[0-9]/.test(c));
    belegt.add(taste); e.taste = taste;
    const b = el('button', { class: 'effekt ' + (/richtig/i.test(e.name) ? 'gut' : /falsch/i.test(e.name) ? 'schlecht' : '') }, `${esc(e.name.replace(/^Effekt /, ''))} <kbd>${taste}</kbd>`);
    b.onclick = () => effektAbspielen(e, 'klick');
    $('soundboard').append(b);
  }
  if (!effekte().length) $('soundboard').innerHTML = '<span class="hinweis">Keine Effekte angelegt.</span>';
  // Grafik live
  $('grafikLive').innerHTML = '';
  if (Z.grafik) { const b = el('button', { class: 'zweit klein an' }, 'Logo'); b.onclick = () => sicher(b, async () => { const an = !b.classList.contains('an'); await quelleInSzenenZeigen(Z.obs, an ? logoSzenen() : Z.szenen, LOGO_NAME, an); b.classList.toggle('an', an); proto('logo_live', an ? 'ein' : 'aus'); }); $('grafikLive').append(b); }
  for (const e of Z.bb?.liste || []) {
    const b = el('button', { class: 'zweit klein', 'data-bb': e.kamera }, `Bauchbinde ${esc(e.name)}`);
    b.onclick = () => sicher(b, async () => bauchbindeLive(e.kamera, !b.classList.contains('an'), 'hand'));
    $('grafikLive').append(b);
  }
  if (Z.fake) {
    const d = el('div', { class: 'demofehler', style: 'margin-top:12px' }, '<span>Vorführung:</span>');
    const b = el('button', { class: 'zweit klein' }, 'Mikrofon 2 lehnt sich zurück (−9 dB)');
    b.onclick = () => { Z.roh.rohOffset = Z.roh.rohOffset ? 0 : -9; b.classList.toggle('an', !!Z.roh.rohOffset); proto('demo_leiser', Z.roh.rohOffset ? 'an' : 'aus'); meldung(Z.roh.rohOffset ? 'Vorführung: Mikrofon 2 ist jetzt 9 dB leiser.' : 'Vorführung beendet.', 'info'); };
    if (Z.mikros.length > 1) d.append(b);
    const n = el('button', { class: 'zweit klein' }, 'Netz wird langsam');
    n.onclick = () => { Z.roh.netzProblem = !Z.roh.netzProblem; n.classList.toggle('an', Z.roh.netzProblem); proto('demo_netz', Z.roh.netzProblem ? 'an' : 'aus'); };
    if (!$('nurAufnahme').checked) d.append(n);
    const w = el('button', { class: 'zweit klein' }, 'Plattform-Verbindung reißt ab');
    w.onclick = () => { Z.roh.plattformWeg(6000); proto('demo_plattform_weg'); };
    if (!$('nurAufnahme').checked) d.append(w);
    document.querySelectorAll('section[data-s="8"] .demofehler').forEach((x) => x.remove());
    $('liveMeldungen').before(d);
  }
  $('liveMeldungen').innerHTML = '';
  regieEinrichten();
  sendeplanRendern();
}
function faderAnzeigen(name, db) {
  const r = document.querySelector(`.kanal[data-kanal="${CSS.escape(name)}"] input`); if (!r) return;
  r.value = db; r.parentElement.querySelector('.fwert').textContent = fmtDbRel(db);
}
// ---------- Autopilot: Kamera folgt Sprecher ----------
function regieEinrichten() {
  const zu = {}; for (const m of Z.mikros) if (m.kamera && Z.szenen.includes('Vollbild ' + m.kamera)) zu[m.rolle] = 'Vollbild ' + m.kamera;
  const kams = [...new Set(Object.values(zu))].map((s) => s.replace('Vollbild ', ''));
  const totale = totaleFinden(Z.szenenInfo, kams);
  $('regieTotale').innerHTML = '<option value="">– keine: Bild bleibt –</option>' + Z.szenen.map((s) => `<option ${s === totale ? 'selected' : ''}>${esc(s)}</option>`).join('');
  const vorsprung = Z.uebersprechen && !Z.uebersprechen.fehlt.length ? Z.uebersprechen.vorsprung : REGIE.vorsprungDb;
  Z.regie = new Set(Object.values(zu)).size >= 2 ? new SprecherRegie({ zuordnung: zu, totale, werte: { ...REGIE, vorsprungDb: vorsprung } }) : null;
  $('regieKnopf').disabled = !Z.regie;
  regieAnzeigen();
}
$('regieTotale').onchange = () => { if (Z.regie) Z.regie.totale = $('regieTotale').value || null; proto('regie_totale', $('regieTotale').value); };
function regieSetzen(an, art) {
  an = !!an && !!Z.regie;
  if (!!Z.live.regieAn === an) return;
  Z.live.regieAn = an; Z.live.regieLetzt = ''; Z.regie?.geschnitten(performance.now());
  proto('regie', { an, art }); regieAnzeigen();
  if (art === 'handschnitt') meldung('Kamera-Automatik aus – du hast selbst geschnitten. <b>K</b> schaltet sie wieder ein.', 'warn');
  else if (art === 'hand') meldung(an ? 'Kamera folgt jetzt dem Sprecher.' : 'Kamera-Automatik aus.');
}
function regieAnzeigen() {
  $('regieKnopf').classList.toggle('an', !!Z.live.regieAn);
  $('regieInfo').textContent = !Z.regie ? 'Braucht zwei Mikros, die je einer eigenen Kamera zugeordnet sind (Schritt 2).'
    : (Z.live.regieAn ? (Z.live.regieLetzt || 'schneidet auf die Person, die spricht – mindestens 4 s pro Einstellung') : 'aus – du schneidest selbst')
      + (Z.uebersprechen?.stufe === 'rot' ? ' · Achtung: starkes Übersprechen, kann falsch schneiden' : Z.uebersprechen && !Z.uebersprechen.fehlt.length ? ` · Vorsprung ${Z.regie.w.vorsprungDb} dB (gemessen)` : ' · Übersprechen nicht geprüft');
}
$('regieKnopf').onclick = () => regieSetzen(!Z.live.regieAn, 'hand');
function regieTakt() {
  if (!Z.live.regieAn || !Z.regie || clipVonSzene(Z.program)) return;
  const pg = {}; for (const m of Z.mikros) pg[m.rolle] = Z.live.stummSet.has(m.rolle) ? -100 : lautheitVon(m.rolle, 20, false);
  const r = Z.regie.schritt(pg, Z.program, performance.now());
  if (!r) return;
  setzeProgramm(r.szene); Z.schnitte++; $('schnitte').textContent = Z.schnitte;
  Z.live.regieLetzt = `${r.grund} → ${r.szene}`; regieAnzeigen();
  proto('regie_schnitt', r);
  schalten(Z.obs, r.szene).catch(alertInline);
}
async function faderSetzen(name, db, art) {
  Z.live.faders[name] = db;
  try { await lautstaerke(Z.obs, name, db); } catch (e) { alertInline(e); }
  const r = document.querySelector(`.kanal[data-kanal="${CSS.escape(name)}"] input`); if (r && art !== 'hand') { r.value = db; r.parentElement.querySelector('.fwert').textContent = fmtDbRel(db); }
  if (art === 'hand') proto('fader', { kanal: name, db });
}
async function stummUmschalten(name, art, an) {
  const { inputMuted } = await Z.obs.call('GetInputMute', { inputName: name });
  const neu = an ?? !inputMuted;
  await stumm(Z.obs, name, neu); stummAnzeigen(name, neu);
  if (art === 'hand') proto('stumm', { kanal: name, an: neu });
}
function stummAnzeigen(name, an) {
  Z.live.stummSet?.[an ? 'add' : 'delete'](name);
  const b = document.querySelector(`.kanal[data-kanal="${CSS.escape(name)}"] .stummk`); if (!b) return;
  b.classList.toggle('stumm', an); b.textContent = an ? 'Stumm ✕' : 'Stumm';
}
$('alleStumm').onclick = () => alleMikrosStumm();
async function alleMikrosStumm() {
  Z.live.alleStumm = !Z.live.alleStumm;
  for (const m of Z.mikros) await stummUmschalten(m.rolle, 'auto', Z.live.alleStumm);
  $('alleStumm').classList.toggle('rotknopf', Z.live.alleStumm); $('alleStumm').textContent = Z.live.alleStumm ? 'Mikros wieder an (M)' : 'Alle Mikros stumm (M)';
  proto('alle_stumm', Z.live.alleStumm ? 'an' : 'aus'); meldung(Z.live.alleStumm ? 'Alle Mikros stumm.' : 'Mikros wieder an.', Z.live.alleStumm ? 'warn' : 'info');
}
async function effektAbspielen(e, art) {
  try { await medienAktion(Z.obs, e.name, 'start'); } catch (x) { alertInline(x); }
  proto('effekt', { name: e.name, art });
  const b = [...$('soundboard').children].find((x) => x.textContent.includes(e.name.replace(/^Effekt /, ''))); b?.classList.add('blitz'); setTimeout(() => b?.classList.remove('blitz'), 400);
}
async function bauchbindeLive(kamera, an, art) {
  // eingeblendet nur dort, wo diese Person das Hauptbild (A) ist – sonst stünde der falsche Name im Bild
  await quelleInSzenenZeigen(Z.obs, an ? Z.szenen.filter((s) => Z.szenenInfo[s]?.zu.A === kamera) : alleSzenen(), bauchbindeSzene(kamera), an);
  document.querySelector(`[data-bb="${CSS.escape(kamera)}"]`)?.classList.toggle('an', an);
  if (art !== 'stillAus') proto('bauchbinde_live', { kamera, an, art });
}
async function schalteAuf(s, art = 'taste') {
  if (s === Z.program) return;
  if (Z.live.regieAn) regieSetzen(false, 'handschnitt');
  if (Z.autoWeiter && Z.liveStart && Z.ablauf[Z.live.idx] && Z.live.eingriffIdx !== Z.live.idx) {
    Z.live.eingriffIdx = Z.live.idx; proto('autopilot_eingriff', { punkt: Z.live.idx + 1, szene: s });
    meldung('Du hast selbst geschnitten. Der Autopilot bleibt an und macht beim nächsten Punkt im Plan weiter.', 'info');
  }
  setzeProgramm(s); Z.schnitte++; $('schnitte').textContent = Z.schnitte;
  proto('schnitt', { szene: s, art });
  try { await schalten(Z.obs, s); } catch (e) { alertInline(e); }
}
// Sendeplan / Autopilot
function sendeplanRendern() {
  $('sendeplan').style.display = Z.ablauf.length ? '' : 'none';
  if (!Z.ablauf.length) return;
  $('spListe').innerHTML = Z.ablauf.map((p, i) => `<li data-i="${i}" class="${i < Z.live.idx ? 'erledigt' : i === Z.live.idx ? 'jetzt' : ''}"><span class="mono">${fmtDauer(p.dauer)}</span><b>${esc(p.titel)}</b><small>${esc(p.szene)}${p.mikros === 'stumm' ? ' · Mikros stumm' : ''}${p.musik !== 'aus' ? ` · Musik ${p.musik}` : ''}</small></li>`).join('') + `<li data-i="${Z.ablauf.length}" class="${Z.live.idx >= Z.ablauf.length ? 'jetzt' : ''}"><span class="mono">–</span><b>Ende</b><small>Sendung beenden</small></li>`;
  $('spListe').querySelectorAll('li').forEach((li) => li.onclick = () => { const i = +li.dataset.i; if (i !== Z.live.idx) weiterZu(i, 'sprung'); });
  const p = Z.ablauf[Z.live.idx], n = Z.ablauf[Z.live.idx + 1];
  $('spNr').textContent = p ? `· ${Z.live.idx + 1} von ${Z.ablauf.length}` : '';
  $('spTitel').textContent = p ? p.titel : 'Ende des Ablaufplans';
  $('spInfo').textContent = p ? [p.szene, p.mikros === 'stumm' ? 'Mikros stumm' : 'Mikros an', p.musik !== 'aus' ? `Musik ${p.musik}` : '', p.notiz].filter(Boolean).join(' · ') : 'Alles gesendet. Jetzt „Sendung beenden“.';
  $('spNext').textContent = n ? n.titel : p ? 'Ende' : '–';
  $('spNextInfo').textContent = n ? `${n.szene} · ${fmtDauer(n.dauer)} min` : '';
  $('weiterLive').disabled = !p;
  if (!p) { $('spRest').textContent = '–'; $('spRest').className = ''; $('spBalken').style.width = '0'; }
  $('apVorschau').innerHTML = n ? '<span class="lbl">Dann</span>' + punktAktionen(n).map(([t, w]) => `<span class="${w ? 'wichtig' : ''}">${esc(t)}</span>`).join('') : p ? '<span class="lbl">Dann</span><span>Plan zu Ende</span>' : '';
}
// Was der Autopilot bei einem Punkt in OBS tut – als kurze Liste für die Vorschau
function punktAktionen(n) {
  const a = [[`Bild: ${n.szene.replace(/^Zuspieler: /, 'Clip ')}`, true]];
  a.push([n.mikros === 'stumm' ? 'Mikros stumm' : 'Mikros an', n.mikros === 'stumm']);
  if (musikQuelle()) a.push([n.musik === 'aus' ? 'Musik aus' : `Musik ${n.musik}`, n.musik === 'laut']);
  if (n.bauchbinde && Z.bb?.liste.some((x) => x.kamera === n.bauchbinde)) a.push([`Bauchbinde ${Z.bb.liste.find((x) => x.kamera === n.bauchbinde).name || n.bauchbinde}`, false]);
  if (n.regie === 'sprecher') a.push(['Kamera folgt Sprecher', true]);
  if (clipVonSzene(n.szene)) a.push(['weiter, wenn der Clip endet', false]);
  return a;
}
// „Weiter“: Anzeige und Programmbild sofort, OBS-Befehle der Reihe nach (auch bei schnellem Drücken)
function weiterZu(i, art) {
  if (i > Z.ablauf.length || i < 0) return Promise.resolve();
  clearTimeout(Z.live.bbTimer);
  Z.live.idx = i; Z.live.start = performance.now(); Z.live.clipEnde = false; Z.live.pauseSumme = 0; if (Z.live.pauseSeit) Z.live.pauseSeit = Z.live.start;
  if (!Z.live.planStart) Z.live.planStart = Z.live.start;
  const p = Z.ablauf[i];
  proto('weiter', { art, punkt: i + 1, titel: p?.titel || 'Ende' });
  if (p && p.szene !== Z.program) { Z.schnitte++; $('schnitte').textContent = Z.schnitte; setzeProgramm(p.szene); }
  // Bei zu starkem Übersprechen schaltet der Plan die Automatik nicht selbst ein (von Hand mit K weiter möglich)
  if (p?.regie === 'sprecher' && Z.uebersprechen?.stufe === 'rot') { if (Z.live.regieAn) regieSetzen(false, 'plan'); meldung('Kamera-Automatik bleibt aus: Das Übersprechen zwischen den Mikros ist zu stark.', 'warn'); proto('regie_gesperrt', 'uebersprechen'); }
  else regieSetzen(p?.regie === 'sprecher', 'plan');
  sendeplanRendern(); apAnzeigen();
  if (!p && Z.liveStart) planEnde(art);
  Z.live.kette = (Z.live.kette || Promise.resolve()).then(() => punktAnwenden(p)).catch(alertInline);
  return Z.live.kette;
}
async function punktAnwenden(p) {
  if (!p || !Z.liveStart && Z.schritt !== 7) return;
  const musik = musikQuelle();
  await ablaufPunktAnwenden(Z.obs, p, { mikros: Z.live.alleStumm ? [] : Z.mikros.map((m) => m.rolle), musik });
  for (const m of Z.mikros) stummAnzeigen(m.rolle, Z.live.alleStumm || p.mikros === 'stumm');
  if (musik) { stummAnzeigen(musik, p.musik === 'aus'); if (p.musik !== 'aus') faderSetzen(musik, MUSIK_PEGEL[p.musik], 'plan'); }
  for (const e of Z.bb?.liste || []) if (e.kamera !== p.bauchbinde && document.querySelector(`[data-bb="${CSS.escape(e.kamera)}"]`)?.classList.contains('an')) await bauchbindeLive(e.kamera, false, 'stillAus');
  if (p.bauchbinde && Z.bb?.liste.some((x) => x.kamera === p.bauchbinde)) {
    await bauchbindeLive(p.bauchbinde, true, 'plan');
    const id = Z.live.idx;
    Z.live.bbTimer = setTimeout(() => { if (Z.live.idx === id) bauchbindeLive(p.bauchbinde, false, 'plan').catch(() => {}); }, BB_DAUER_MS);
  }
}
$('weiterLive').onclick = () => weiterZu(Z.live.idx + 1, 'hand');
$('autoWeiterLive').onchange = () => autopilotSetzen($('autoWeiterLive').checked, 'haken');
$('apModus').onclick = (e) => { const m = e.target.closest('button')?.dataset.m; if (m) autopilotSetzen(m === 'auto', 'knopf'); };
$('apPause').onclick = () => autopilotPause();
$('apEndeAbbrechen').onclick = () => { clearInterval(Z.live.endeTimer); Z.live.endeTimer = null; $('apEnde').style.display = 'none'; proto('autopilot_ende_abgebrochen'); meldung('Die Sendung läuft weiter. Beende sie mit „Sendung beenden“, wenn ihr fertig seid.'); };
// ---------- Show-Autopilot ----------
function autopilotSetzen(an, art) {
  if (Z.autoWeiter === an && art !== 'start') return apAnzeigen();
  Z.autoWeiter = an; $('autoWeiterLive').checked = an; $('autoWeiter').checked = an;
  if (!an && Z.live.pauseSeit) { Z.live.pauseSumme += performance.now() - Z.live.pauseSeit; Z.live.pauseSeit = 0; }
  proto('auto_weiter', an ? 'an' : 'aus'); proto('autopilot', { an, art, punkt: Z.live.idx + 1 });
  meldung(an ? 'Der Show-Autopilot fährt die Sendung nach dem Plan. Eingreifen kannst du jederzeit.' : 'Autopilot aus – du drückst „Weiter“, der Plan sagt dir, was kommt.');
  apAnzeigen(); speichern();
}
function autopilotPause() {
  if (!Z.autoWeiter || !Z.ablauf[Z.live.idx]) return;
  if (Z.live.pauseSeit) { Z.live.pauseSumme += performance.now() - Z.live.pauseSeit; Z.live.pauseSeit = 0; proto('autopilot_fortsetzen', Z.live.idx + 1); meldung('Autopilot fährt weiter.'); }
  else { Z.live.pauseSeit = performance.now(); proto('autopilot_pause', Z.live.idx + 1); meldung('Autopilot angehalten: Der aktuelle Punkt bleibt, bis du fortsetzt oder „Weiter“ drückst.', 'warn'); }
  apAnzeigen();
}
// Sekunden, die der aktuelle Punkt schon läuft (ohne angehaltene Zeit)
function punktVergangen() {
  const jetzt = performance.now();
  return (jetzt - Z.live.start - Z.live.pauseSumme - (Z.live.pauseSeit ? jetzt - Z.live.pauseSeit : 0)) / 1000;
}
function apAnzeigen() {
  const sp = $('sendeplan'); if (!sp) return;
  const p = Z.ablauf[Z.live.idx], n = Z.ablauf[Z.live.idx + 1];
  sp.classList.toggle('auto', !!Z.autoWeiter); sp.classList.toggle('pause', !!Z.live.pauseSeit);
  [...$('apModus').children].forEach((b) => b.classList.toggle('an', (b.dataset.m === 'auto') === !!Z.autoWeiter));
  $('apPause').style.display = Z.autoWeiter && p ? '' : 'none';
  $('apPause').innerHTML = Z.live.pauseSeit ? 'Fortsetzen <kbd>P</kbd>' : 'Anhalten <kbd>P</kbd>';
  let t;
  if (!p) t = Z.live.idx >= Z.ablauf.length ? 'Plan ist durch.' : '';
  else if (!Z.autoWeiter) t = 'Du drückst „Weiter“, wenn es passt. Was als Nächstes kommt, steht rechts.';
  else if (Z.live.pauseSeit) t = '<b>Angehalten.</b> „Fortsetzen“ oder P – oder selbst „Weiter“ drücken.';
  else if (clipVonSzene(p.szene)) t = `<b>Fährt.</b> Wechsel zu „${esc(n ? n.titel : 'Ende')}“, wenn der Clip zu Ende ist.`;
  else { const rest = Math.max(0, Math.ceil(p.dauer - punktVergangen())); t = `<b>Fährt.</b> Wechsel zu „${esc(n ? n.titel : 'Ende')}“ in <span class="mono">${fmtDauer(rest)}</span>.`; }
  $('apStatus').innerHTML = t;
}
// Plan zu Ende: auf Wunsch selbst beenden, mit Vorwarnung
function planEnde(art) {
  proto('plan_ende', art);
  if (!Z.autoEnde || art !== 'auto') { meldung('Der Ablaufplan ist durch. Beende die Sendung mit „Sendung beenden“, wenn ihr fertig seid.', 'info'); return; }
  let rest = 10; $('apEnde').style.display = ''; $('apEndeText').textContent = `Plan ist durch – die Sendung endet in ${rest} s.`;
  clearInterval(Z.live.endeTimer);
  Z.live.endeTimer = setInterval(() => {
    rest--; $('apEndeText').textContent = `Plan ist durch – die Sendung endet in ${rest} s.`;
    if (rest <= 0) { clearInterval(Z.live.endeTimer); Z.live.endeTimer = null; $('apEnde').style.display = 'none'; if (Z.liveStart) { proto('autopilot_beendet'); $('beenden').click(); } }
  }, 1000);
}
function clipZuEnde(name) {
  const p = Z.ablauf[Z.live.idx]; if (!Z.liveStart || !p) return;
  const c = clipVonSzene(p.szene); if (!c || c.name !== name) return;
  Z.live.clipEnde = true; proto('clip_ende', name);
  if (Z.autoWeiter && !Z.live.pauseSeit) weiterZu(Z.live.idx + 1, 'auto');
  else meldung(`Clip „${esc(name)}“ ist zu Ende – jetzt „Weiter“ drücken.`, 'warn');
}
let letzteAuswertung = 0;
function liveTakt() {
  const p = Z.ablauf[Z.live.idx];
  if (p) {
    const vergangen = punktVergangen(), rest = p.dauer - vergangen;
    $('spRest').textContent = (rest < 0 ? '+' : '') + fmtDauer(Math.abs(rest));
    $('spRest').className = rest < 0 ? 'ueber' : rest < 10 ? 'knapp' : '';
    $('spBalken').style.width = Math.min(100, (vergangen / p.dauer) * 100) + '%';
    $('spBalken').className = rest < 0 ? 'ueber' : '';
    const faehrt = Z.autoWeiter && !Z.live.pauseSeit;
    if (faehrt && rest <= 0 && !clipVonSzene(p.szene)) weiterZu(Z.live.idx + 1, 'auto');
    else if (faehrt && clipVonSzene(p.szene) && rest < -3) weiterZu(Z.live.idx + 1, 'auto'); // Sicherheitsnetz, falls das Ende-Ereignis fehlt
    apAnzeigen();
  }
  if (Z.ablauf.length && Z.live.planStart) {
    const jetzt = performance.now();
    const k = zeitkonto(Z.ablauf, Z.live.idx, (jetzt - Z.live.planStart) / 1000, p ? (jetzt - Z.live.start) / 1000 : 0);
    const ende = new Date(Date.now() + k.restGeplant * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    $('spKonto').textContent = (Math.abs(k.konto) < 10 ? 'im Plan' : k.konto > 0 ? `${fmtDauer(k.konto)} hinter Plan` : `${fmtDauer(-k.konto)} vor Plan`) + (p ? ` · Ende ≈ ${ende} Uhr` : '');
    $('spKonto').className = 'konto mono ' + (k.konto > 60 ? 'hinter' : k.konto < -60 ? 'vor' : '');
    Z.live.konto = k.konto;
  }
  regieTakt();
  if (performance.now() - letzteAuswertung > 1000) {
    letzteAuswertung = performance.now(); pegelUeberwachen(); liveSpeichern();
    if ((Z.live.technikZaehler = (Z.live.technikZaehler || 0) + 1) % 2 === 0) technikPruefen();
  }
}
// Sendeüberwachung: verworfene Bilder, Netz-Engpass, CPU – ohne Einträge im Befehlsprotokoll
let technikLaeuft = false;
async function technikPruefen() {
  if (technikLaeuft || !Z.roh || neuVerbinden) return; technikLaeuft = true;
  try {
    const stream = !$('nurAufnahme').checked, T = Z.live.technik;
    const jetzt = await technikMessen(Z.roh, stream);
    const b = technikBewerten(T.vorher, jetzt, { zielFps: QUALITAET[Z.qualitaet].fps, stream });
    const erste = !T.vorher; T.vorher = jetzt;
    if (erste) return; // erste Messung: noch keine Differenz
    const pz = (v) => v.toFixed(1).replace('.', ',');
    if (Z.live.wegSeit) { $('technik').className = 'technik rot'; $('technik').innerHTML = `<i class="dot"></i>Plattform weg seit ${Math.round((performance.now() - Z.live.wegSeit) / 1000)} s`; T.stufe = 'rot'; return; }
    $('technik').className = 'technik ' + b.stufe;
    $('technik').innerHTML = `<i class="dot"></i>${stream && b.kbit != null ? `${pz(b.kbit / 1000)} Mbit/s · ` : ''}${pz(stream ? b.netz : b.kodier)} % verworfen · CPU ${Math.round(b.cpu ?? 0)} %`;
    for (const x of b.probleme.filter((x) => !(x.was === 'netz' && Z.live.wegSeit))) { // Abriss meldet schon das OBS-Ereignis
      const key = x.was + x.stufe;
      if (performance.now() - (T.gemeldet[key] || 0) > 30000) { T.gemeldet[key] = performance.now(); meldung(esc(x.text), x.stufe === 'rot' ? 'rot' : 'warn'); proto('technik', { was: x.was, stufe: x.stufe, netz: +b.netz.toFixed(1), cpu: Math.round(b.cpu ?? 0) }); }
    }
    if (b.stufe === 'gruen' && T.stufe !== 'gruen') { meldung('Technik wieder in Ordnung.'); proto('technik', { stufe: 'gruen' }); }
    T.stufe = b.stufe;
  } catch (e) { /* Messung später erneut */ } finally { technikLaeuft = false; }
}
// Tonpult-Assistenz: liegt ein Mikro beim Sprechen dauerhaft neben dem Ziel, warnen (B/C)
// oder selbst nachregeln (A). Nur Mikros, nur wenn genug gesprochen wird.
function pegelUeberwachen() {
  const z = ziel().lufs;
  for (const m of Z.mikros) {
    const box = document.querySelector(`.kanal[data-kanal="${CSS.escape(m.rolle)}"] .kwarn`); if (!box) continue;
    const l = lautheitVon(m.rolle, 160), sprich = sprechanteil(m.rolle, 160);
    const fader = Z.live.faders[m.rolle] ?? 0;
    if (sprich < 0.3 || l < -60) { Z.live.warn[m.rolle] = 0; if (!box.dataset.fest) box.innerHTML = ''; continue; }
    const diff = +(z - l).toFixed(1);
    if (Math.abs(diff) <= TOLERANZ_LU + 1) { Z.live.warn[m.rolle] = 0; if (!box.dataset.fest) box.innerHTML = ''; continue; }
    Z.live.warn[m.rolle] = (Z.live.warn[m.rolle] || 0) + 1;
    if (Z.live.warn[m.rolle] < 3) continue;
    const vorschlag = +clamp(fader + diff, -30, 10).toFixed(1);
    if (stufe().autoPegel) {
      if (performance.now() - (Z.live.letzteRegel[m.rolle] || 0) < 6000) continue;
      const schritt = +clamp(diff * 0.7, -4, 4).toFixed(1), neu = +clamp(fader + schritt, -8, 8).toFixed(1);
      if (neu === fader) { box.innerHTML = `<span class="warn">${diff > 0 ? 'zu leise' : 'zu laut'} – Grenze der Automatik erreicht</span>`; continue; }
      Z.live.letzteRegel[m.rolle] = performance.now(); Z.live.warn[m.rolle] = 0;
      faderSetzen(m.rolle, neu, 'auto'); proto('auto_nachregeln', { kanal: m.rolle, von: fader, nach: neu, lufs: +l.toFixed(1) });
      box.innerHTML = `<span class="ok">automatisch ${fmtDbRel(schritt)}</span>`; meldung(`${esc(m.rolle)} war ${diff > 0 ? 'zu leise' : 'zu laut'} (${fmtL(l)}) – automatisch ${fmtDbRel(schritt)} nachgeregelt.`, 'info');
    } else {
      box.innerHTML = `<span class="warn">${diff > 0 ? 'zu leise' : 'zu laut'} (${fmtL(l)})</span>${stufe() === STUFEN.B ? '' : ` <button class="mini anpassen">${fmtDbRel(vorschlag - fader)}</button>`}`;
      box.querySelector('.anpassen')?.addEventListener('click', () => { faderSetzen(m.rolle, vorschlag, 'vorschlag'); proto('pegel_vorschlag', { kanal: m.rolle, nach: vorschlag }); Z.live.warn[m.rolle] = 0; box.innerHTML = '<span class="ok">angepasst</span>'; });
      if (Z.live.warn[m.rolle] === 3) proto('pegel_warnung', { kanal: m.rolle, lufs: +l.toFixed(1) });
    }
  }
}
document.addEventListener('keydown', (e) => {
  if (Z.schritt !== 8 || e.target.matches('input[type=text],input[type=password],input[type=number],select,textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.matches('input[type=range]') && /^Arrow/.test(e.key)) return;
  const liste = alleSzenen();
  if (/^[0-9]$/.test(e.key)) { const i = e.key === '0' ? 9 : +e.key - 1; if (liste[i]) schalteAuf(liste[i], 'taste'); return; }
  if (e.key === ' ' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (Z.ablauf.length) { if (Z.live.idx < Z.ablauf.length) weiterZu(Z.live.idx + 1, 'hand'); }
    else { const i = liste.indexOf(Z.program); schalteAuf(liste[(i + 1) % liste.length], 'taste'); }
    return;
  }
  const k = e.key.toUpperCase();
  if (k === 'M') { alleMikrosStumm(); return; }
  if (k === 'K') { regieSetzen(!Z.live.regieAn, 'hand'); return; }
  if (k === 'P') { autopilotPause(); return; }
  if (k === 'A' && Z.ablauf.length) { autopilotSetzen(!Z.autoWeiter, 'taste'); return; }
  const fx = effekte().find((x) => x.taste === k); if (fx) effektAbspielen(fx, 'taste');
});
$('uebergang').onclick = (e) => {
  const u = e.target.dataset.u; if (!u) return;
  [...$('uebergang').children].forEach((b) => b.classList.toggle('an', b === e.target));
  uebergangWaehlen(Z.obs, u).catch(alertInline); proto('uebergang', u);
};
$('beenden').onclick = () => sicher($('beenden'), async () => {
  logGruppe('Sendung beenden');
  const nurAufnahme = $('nurAufnahme').checked;
  Z.beendet = true; $('ausfallBand').style.display = 'none'; clearInterval(Z.live.endeTimer); $('apEnde').style.display = 'none';
  await Z.obs.call(nurAufnahme ? 'StopRecord' : 'StopStream').catch((e) => { if (!/not active|nicht aktiv|501/i.test(e.message + e.code)) throw e; }); // nach Abbruch läuft nichts mehr
  clearTimeout(Z.live.bbTimer);
  const musik = musikQuelle(); if (musik) await stumm(Z.obs, musik, true).catch(() => {});
  if (Z.fake) { Z.roh.rohOffset = 0; Z.roh.gespraech = false; Z.roh.netzProblem = false; }
  Z.live.regieAn = false;
  try { localStorage.removeItem(LIVE_SPEICHER); } catch (x) { /* egal */ }
  const dauer = performance.now() - Z.liveStart; Z.liveStart = 0;
  if (!Z.fake && !Z.gefunden.kamera.geraete.length && !Z.gefunden.mikro.geraete.length) geraeteSuchen().catch(() => {}); // nach Wiederaufnahme: Geräte für spätere Änderungen
  proto('live_ende', { dauer_s: Math.round(dauer / 1000), punkt: Z.live.idx + 1 });
  $('brand').classList.remove('live'); $('monitor').classList.remove('live'); $('pgmLbl').classList.remove('live'); $('pgmLbl').textContent = 'PROGRAMM';
  const zaehl = (a, f = () => true) => Z.proto.filter((x) => x.aktion === a && f(x)).length;
  const zahlen = [
    [fmtZeit(Z.setupEnde - Z.start), 'Minuten von „Verbinden“ bis live'],
    [Z.befehle, 'Befehle an OBS geschickt'],
    ['0', 'Klicks direkt in OBS'],
    [alleSzenen().length, 'Szenen automatisch angelegt'],
    [Z.kameras.length + Z.mikros.length + Z.zuspieler.filter((z) => z.aktiv && Z.angewendet.has(5)).length, 'Quellen eingerichtet'],
    [Z.mikros.reduce((a, m) => a + (m.ton?.kette.length || 0), 0) + Z.zuspieler.filter((z) => z.aktiv && Z.angewendet.has(5)).length * 2, 'Audiofilter gesetzt'],
    [fmtHms(dauer), 'Sendedauer'],
    [`${zaehl('weiter', (x) => /"hand"/.test(x.detail))} / ${zaehl('weiter', (x) => /"auto"/.test(x.detail))}`, '„Weiter“ von Hand / automatisch'],
    [zaehl('regie_schnitt'), 'Schnitte durch die Kamera-Automatik'],
    ...(Z.ablauf.length ? [[`${zaehl('autopilot_eingriff')} / ${zaehl('autopilot_pause')}`, 'Eingriffe / Pausen beim Autopiloten']] : []),
    ...(Z.ablauf.length && Z.live.konto !== undefined ? [[(Math.abs(Z.live.konto) < 10 ? '±0:00' : (Z.live.konto > 0 ? '+' : '−') + fmtDauer(Math.abs(Z.live.konto))), 'Abweichung vom Zeitplan']] : []),
  ];
  $('zahlen').innerHTML = zahlen.map(([w, t]) => `<div class="zahl"><b>${esc(w)}</b><span>${esc(t)}</span></div>`).join('');
  speichern(); zeige(9); protoAuswerten();
  if ($('susAn').checked) susZeigen(); else if (Z.teilnehmer || A.set) studieEintragen();
});

// ---------- 9 Ergebnis: Protokoll ----------
function protoZusammenfassung() {
  const zaehl = (a, f = () => true) => Z.proto.filter((x) => x.aktion === a && f(x)).length;
  const dauer = Object.fromEntries(SCHRITTE.map((s, i) => [s, Math.round((Z.dauer[i] || 0) / 1000)]));
  return {
    teilnehmer: Z.teilnehmer || '–', stufe: Z.stufe, modus: Z.fake ? 'demo' : 'echt', dauer_s: dauer,
    sus: Z.sus || null, aufgaben: A.set ? { set: A.set, ergebnisse: A.ergebnisse } : null, uebersprechen: Z.uebersprechen || null,
    zurueck: zaehl('zurueck'), aendern: zaehl('aendern'), fehler: zaehl('fehler'),
    korrekturen: zaehl('neu_einmessen') + zaehl('filter_hand') + zaehl('kollision_behoben', (x) => /hand/.test(x.detail)) + zaehl('kamera_getauscht') + zaehl('bauchbinde_verschoben', (x) => /hand/.test(x.detail)),
    automatisch: zaehl('kollision_behoben', (x) => /auto/.test(x.detail)) + zaehl('bauchbinde_verschoben', (x) => /auto/.test(x.detail)) + zaehl('auto_nachregeln') + zaehl('weiter', (x) => /"auto"/.test(x.detail)),
    live: { schnitte_hand: zaehl('schnitt'), weiter_hand: zaehl('weiter', (x) => /"hand"/.test(x.detail)), weiter_auto: zaehl('weiter', (x) => /"auto"/.test(x.detail)), stumm: zaehl('stumm') + zaehl('alle_stumm'), fader: zaehl('fader'), effekte: zaehl('effekt'), warnungen: zaehl('pegel_warnung'), vorschlaege: zaehl('pegel_vorschlag'), auto_nachregeln: zaehl('auto_nachregeln'), regie_schnitte: zaehl('regie_schnitt'), regie_aus_durch_handschnitt: zaehl('regie', (x) => /handschnitt/.test(x.detail)), technik_warnungen: zaehl('technik', (x) => !/gruen/.test(x.detail)), verbindung_weg: zaehl('verbindung_weg'), wiederaufnahmen: zaehl('wiederaufgenommen'), plattform_weg: zaehl('plattform_weg'), ausgabe_abgebrochen: zaehl('ausgabe_abgebrochen') },
  };
}
function protoAuswerten() {
  const s = protoZusammenfassung();
  $('protoInfo').textContent = `Teilnehmer ${s.teilnehmer} · Stufe ${s.stufe} · ${Z.proto.length} Ereignisse`;
  const reihen = SCHRITTE.slice(1, 9).map((n) => [n, `${s.dauer_s[n]} s`]);
  reihen.push(['Zurück / Ändern', `${s.zurueck} / ${s.aendern}`], ['Korrekturen von Hand', s.korrekturen], ['Automatisch erledigt', s.automatisch], ['Fehlermeldungen', s.fehler],
    ['Live: Schnitte per Taste / Klick', s.live.schnitte_hand], ['Live: Stumm, Fader, Effekte', `${s.live.stumm} · ${s.live.fader} · ${s.live.effekte}`], ['Live: Pegelwarnungen / Vorschläge / Automatik', `${s.live.warnungen} / ${s.live.vorschlaege} / ${s.live.auto_nachregeln}`],
    ['Live: Kamera-Automatik Schnitte / von Hand übersteuert', `${s.live.regie_schnitte} / ${s.live.regie_aus_durch_handschnitt}`], ['Live: Technikwarnungen · Verbindungsabbrüche', `${s.live.technik_warnungen} · ${s.live.verbindung_weg}`],
    ['Live: Plattform abgerissen · Ausgabe abgebrochen', `${s.live.plattform_weg} · ${s.live.ausgabe_abgebrochen}`]);
  if (A.set) reihen.push(['Aufgaben erledigt (davon automatisch erkannt)', `${A.ergebnisse.filter((e) => e.status !== 'übersprungen').length} von ${AUFGABEN[A.set].liste.length} (${A.ergebnisse.filter((e) => e.status === 'auto').length})`],
    ...A.ergebnisse.map((e) => [`  Aufgabe ${e.nr}: ${e.aufgabe}`, `${e.dauer_s} s · ${e.status}`]));
  if (Z.sus) reihen.push(['SUS-Wert (0–100)', fmtLu(Z.sus.score)]);
  $('protoTabelle').innerHTML = '<thead><tr><th>Messgröße</th><th>Wert</th></tr></thead><tbody>' + reihen.map(([a, b]) => `<tr><td>${esc(a)}</td><td class="mono">${esc(b)}</td></tr>`).join('') + '</tbody>';
}
const dateiName = (endung) => `sende-assistent_${Z.teilnehmer || 'demo'}_stufe-${Z.stufe}_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.${endung}`;
$('protoCsv').onclick = () => {
  const kopf = 'teilnehmer;stufe;modus;t_ms;uhrzeit;schritt;aktion;detail';
  const z = Z.proto.map((p) => [Z.teilnehmer || '', Z.stufe, Z.fake ? 'demo' : 'echt', p.t, p.uhr, p.schritt, p.aktion, p.detail].map(csvZelle).join(';'));
  herunterladen(dateiName('csv'), '\ufeff' + [kopf, ...z].join('\r\n'), 'text/csv;charset=utf-8');
};
$('protoJson').onclick = () => herunterladen(dateiName('json'), JSON.stringify({ zusammenfassung: protoZusammenfassung(), ereignisse: Z.proto }, null, 2), 'application/json');
$('nochmalGleich').onclick = () => { proto('nochmal_gleich'); Z.setupEnde = 0; Z.start = performance.now(); zeige(7); };
$('nochmal').onclick = () => { location.search = '?neu'; };

// ---------- Nutzungstest: Aufgaben (Testleiter-Modus) ----------
// Eine Karte unten links zeigt die aktuelle Aufgabe. Erledigt erkennt der Assistent selbst;
// die Testleitung kann auch „erledigt“ oder „übersprungen“ setzen. Alles landet im Protokoll.
const A = { set: null, i: 0, seit: 0, seitT: 0, ergebnisse: [] };
function aufgabenStarten(name) {
  const s = AUFGABEN[name]; if (!s) return;
  Object.assign(A, { set: name, i: 0, ergebnisse: [] }); aufgabeZeigen(); proto('aufgaben_start', name);
}
function aufgabeZeigen() {
  const s = AUFGABEN[A.set], box = $('aufgabe');
  if (!s) { box.style.display = 'none'; return; }
  A.seit = performance.now(); A.seitT = Math.round(performance.now() - Z.protoStart);
  box.style.display = '';
  if (A.i >= s.liste.length) {
    const ok = A.ergebnisse.filter((e) => e.status !== 'übersprungen').length;
    box.innerHTML = `<div class="klein-lbl">${esc(s.titel)}</div><b>Alle Aufgaben geschafft – danke!</b><div class="hinweis">${ok} von ${s.liste.length} erledigt</div><button class="link" id="aufgabeZu">ausblenden</button>`;
    $('aufgabeZu').onclick = () => (box.style.display = 'none'); return;
  }
  box.innerHTML = `<div class="klein-lbl">Aufgabe ${A.i + 1} von ${s.liste.length} · ${esc(s.titel)}</div><b>${esc(s.liste[A.i][0])}</b>
    <div class="zeile" style="margin:8px 0 0"><button class="zweit klein" id="aufgabeOk">erledigt</button><button class="link" id="aufgabeSkip">überspringen</button><span class="mono hinweis" id="aufgabeUhr">0:00</span></div>`;
  $('aufgabeOk').onclick = () => aufgabeFertig('hand');
  $('aufgabeSkip').onclick = () => aufgabeFertig('übersprungen');
}
function aufgabeFertig(status) {
  const s = AUFGABEN[A.set]; if (!s || A.i >= s.liste.length) return;
  const e = { nr: A.i + 1, aufgabe: s.liste[A.i][0], status, dauer_s: Math.round((performance.now() - A.seit) / 1000) };
  A.ergebnisse.push(e); proto('aufgabe', e);
  A.i++; aufgabeZeigen();
}
setInterval(() => {
  const s = AUFGABEN[A.set]; if (!s || A.i >= s.liste.length || $('aufgabe').style.display === 'none') return;
  const u = $('aufgabeUhr'); if (u) u.textContent = fmtZeit(performance.now() - A.seit);
  try { if (s.liste[A.i][1](Z, A.seitT)) aufgabeFertig('auto'); } catch (e) { /* Zustand noch nicht da */ }
}, 400);

// ---------- Nutzungstest: Fragebogen (SUS) ----------
function susZeigen() {
  if (!$('susAn').checked) return;
  $('susKarte').style.display = '';
  $('susFragen').innerHTML = SUS_ITEMS.map((t, i) => `<div class="susitem"><div class="sustext"><span class="mono">${i + 1}</span> ${esc(t)}</div>
    <div class="susskala">${SUS_SKALA.map((l, w) => `<label title="${esc(l)}"><input type="radio" name="sus${i}" value="${w + 1}"><span>${w + 1}</span></label>`).join('')}</div></div>`).join('')
    + `<div class="susbeschr"><span>${SUS_SKALA[0]}</span><span>${SUS_SKALA[4]}</span></div>`;
  $('susFragen').onchange = () => { $('susAbsenden').disabled = susAntworten().some((a) => !a); };
  $('susKarte').scrollIntoView({ behavior: 'smooth' });
}
const susAntworten = () => SUS_ITEMS.map((_, i) => +(document.querySelector(`input[name=sus${i}]:checked`)?.value || 0));
$('susAbsenden').onclick = () => {
  const a = susAntworten(), score = susAuswerten(a); if (score === null) return;
  Z.sus = { antworten: a, score }; proto('sus', Z.sus);
  $('susKarte').querySelectorAll('input').forEach((x) => (x.disabled = true)); $('susAbsenden').disabled = true;
  $('susStatus').textContent = `Danke! SUS-Wert ${fmtLu(score)} von 100 (Mittel vieler Studien: etwa 68).`;
  studieEintragen(); protoAuswerten();
};

// ---------- Nutzungstest: eine Ergebniszeile je Teilnehmer ----------
const STUDIE = 'sende-assistent.studie.v5';
function ergebnisZeile() {
  const s = protoZusammenfassung(); const z = {
    teilnehmer: s.teilnehmer, stufe: s.stufe, modus: s.modus, datum: new Date().toISOString().slice(0, 16).replace('T', ' '),
    einrichtung_s: Z.setupEnde ? Math.round((Z.setupEnde - Z.start) / 1000) : '',
    ...Object.fromEntries(Object.entries(s.dauer_s).slice(1, 9).map(([k, v]) => ['dauer_' + k.toLowerCase().replace(/[^a-zäöü]+/g, '_'), v])),
    aufgaben: A.set || '', aufgaben_erledigt: A.ergebnisse.filter((e) => e.status !== 'übersprungen').length, aufgaben_auto: A.ergebnisse.filter((e) => e.status === 'auto').length, aufgaben_gesamt: A.set ? AUFGABEN[A.set].liste.length : '',
    ...Object.fromEntries((A.set ? AUFGABEN[A.set].liste : []).flatMap((_, i) => { const e = A.ergebnisse[i]; return [[`a${i + 1}_s`, e ? e.dauer_s : ''], [`a${i + 1}_status`, e ? e.status : 'offen']]; })),
    zurueck: s.zurueck, aendern: s.aendern, korrekturen: s.korrekturen, automatisch: s.automatisch, fehler: s.fehler,
    schnitte_hand: s.live.schnitte_hand, schnitte_automatik: s.live.regie_schnitte, weiter_hand: s.live.weiter_hand, weiter_auto: s.live.weiter_auto,
    sus: Z.sus ? Z.sus.score : '', ...Object.fromEntries(SUS_ITEMS.map((_, i) => [`sus${i + 1}`, Z.sus ? Z.sus.antworten[i] : ''])),
  };
  return z;
}
const studieListe = () => { try { return JSON.parse(localStorage.getItem(STUDIE) || '[]'); } catch (e) { return []; } };
function studieEintragen() {
  const l = studieListe(); const z = ergebnisZeile();
  const i = l.findIndex((x) => x.teilnehmer === z.teilnehmer && x.datum.slice(0, 13) === z.datum.slice(0, 13) && z.teilnehmer !== '–');
  if (i >= 0) l[i] = z; else l.push(z);
  try { localStorage.setItem(STUDIE, JSON.stringify(l)); } catch (e) { /* voll */ }
  $('studieAnzahl').textContent = l.length;
}
function alsCsv(zeilen) {
  const spalten = [...new Set(zeilen.flatMap((z) => Object.keys(z)))];
  return '\ufeff' + [spalten.join(';'), ...zeilen.map((z) => spalten.map((k) => csvZelle(z[k] ?? '')).join(';'))].join('\r\n');
}
$('ergebnisCsv').onclick = () => herunterladen(dateiName('ergebnis.csv'), alsCsv([ergebnisZeile()]), 'text/csv;charset=utf-8');
$('studieCsv').onclick = () => herunterladen(`sende-assistent_studie_${studieListe().length}-teilnehmende.csv`, alsCsv(studieListe()), 'text/csv;charset=utf-8');
$('studieLeeren').onclick = () => { if (TEST.has('test') || window.confirm('Alle gesammelten Ergebniszeilen löschen?')) { localStorage.removeItem(STUDIE); $('studieAnzahl').textContent = 0; } };
$('aufgabenSet').onchange = () => { if (Z.obs || $('aufgabenSet').value) aufgabenStarten($('aufgabenSet').value); if (!$('aufgabenSet').value) $('aufgabe').style.display = 'none'; };

// ---------- Start ----------
if (TEST.get('stufe') && STUFEN[TEST.get('stufe').toUpperCase()]) stufeSetzen(TEST.get('stufe').toUpperCase(), { still: true }); else stufeSetzen('C', { still: true });
if (TEST.get('teilnehmer')) $('teilnehmer').value = TEST.get('teilnehmer');
if (TEST.has('sus')) $('susAn').checked = true;
if (TEST.get('aufgaben') && AUFGABEN[TEST.get('aufgaben')]) { $('aufgabenSet').value = TEST.get('aufgaben'); aufgabenStarten(TEST.get('aufgaben')); }
if (TEST.has('sus') || TEST.get('aufgaben') || TEST.get('teilnehmer')) document.querySelector('details.studie').open = true;
$('studieAnzahl').textContent = studieListe().length;
zielAnzeigen(); merkKarteZeigen();
requestAnimationFrame(zeichneFake); requestAnimationFrame(zeichnePegel); screenshotSchleife();
