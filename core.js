// =====================================================================
// Kern des Sende-Assistenten: die gesamte OBS-Logik.
// Jede Funktion bekommt ein Objekt mit .call(requestType, data), also
// entweder obs-websocket-js (echtes OBS) oder die Simulation.
// =====================================================================
const HALTER = 'Quellen (Assistent)';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dbAus = (v) => (v > 0 ? 20 * Math.log10(v) : -100);
const fmtLu = (v) => (v <= -99 ? '−∞' : v.toFixed(1).replace('.', ',').replace('-', '−'));

const QUALITAET = {
  '1080p60': { w: 1920, h: 1080, fps: 60, label: '1080p · 60 fps (Standard)' },
  '1080p30': { w: 1920, h: 1080, fps: 30, label: '1080p · 30 fps (schwächerer Laptop)' },
  '720p30': { w: 1280, h: 720, fps: 30, label: '720p · 30 fps (langsames Netz)' },
};

// ---------- Zielpegel: Lautheit statt Spitzenpegel, mit Quelle ----------
// Gemessen wird in LUFS (ITU-R BS.1770). Bei Mikros schätzt der Assistent die Lautheit
// aus dem RMS-Pegel, den OBS liefert (nicht K-gewichtet, ca. ±2 LU). Bei Dateien
// (Clips, Musik, Effekte) misst er nach BS.1770 mit K-Filter und Gating.
const ZIELE = {
  aes: { lufs: -16, tp: -1, kurz: '−16 LUFS', label: '−16 LUFS · Streaming & Aufzeichnung (Standard)', quelle: 'AES TD1004.1.15-10: Streaming zwischen −20 und −16 LUFS, Spitzen höchstens −1 dBTP.' },
  youtube: { lufs: -14, tp: -1, kurz: '−14 LUFS', label: '−14 LUFS · so laut wie YouTube abspielt', quelle: 'YouTube regelt die Wiedergabe auf etwa −14 LUFS; lautere Inhalte werden leiser gedreht.' },
  ebu: { lufs: -23, tp: -1, kurz: '−23 LUFS', label: '−23 LUFS · Rundfunk (EBU R 128)', quelle: 'EBU R 128: Programmlautheit −23 LUFS, True Peak höchstens −1 dBTP.' },
};
const TOLERANZ_LU = 2; // eigene Festlegung: Schätzung aus OBS-Pegel ist auf etwa ±2 LU genau

async function qualitaetSetzen(obs, key) {
  const q = QUALITAET[key];
  await obs.call('SetVideoSettings', { baseWidth: q.w, baseHeight: q.h, outputWidth: q.w, outputHeight: q.h, fpsNumerator: q.fps, fpsDenominator: 1 });
  return q;
}
async function leinwand(obs) {
  const v = await obs.call('GetVideoSettings');
  return { w: v.baseWidth, h: v.baseHeight, outW: v.outputWidth, outH: v.outputHeight, fps: +(v.fpsNumerator / v.fpsDenominator).toFixed(2) };
}

// ---------- Geräteerkennung je Betriebssystem ----------
const GERAETE_ARTEN = {
  windows: { kamera: [['dshow_input', 'video_device_id']], mikro: [['wasapi_input_capture', 'device_id']] },
  macos: { kamera: [['macos-avcapture', 'device'], ['av_capture_input_v2', 'device'], ['av_capture_input', 'device']], mikro: [['coreaudio_input_capture', 'device_id']] },
  linux: { kamera: [['v4l2_input', 'device_id']], mikro: [['pulse_input_capture', 'device_id'], ['alsa_input_capture', 'device_id']] },
};
// Bildschirm / Folien: je Betriebssystem eine andere Quelle
const BILDSCHIRM_ARTEN = {
  windows: ['monitor_capture'],
  macos: ['screen_capture', 'display_capture'],
  linux: ['xshm_input_v2', 'xshm_input', 'pipewire-desktop-capture-source'],
};
async function bildschirmArt(obs, os) {
  const { inputKinds } = await obs.call('GetInputKindList', { unversioned: false });
  return (BILDSCHIRM_ARTEN[os] || []).find((k) => inputKinds.includes(k)) || null;
}

async function szeneSicherstellen(obs, name) {
  const { scenes } = await obs.call('GetSceneList');
  if (scenes.some((s) => s.sceneName === name)) {
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: name });
    for (const it of sceneItems) await obs.call('RemoveSceneItem', { sceneName: name, sceneItemId: it.sceneItemId });
  } else {
    await obs.call('CreateScene', { sceneName: name });
  }
}
async function quelleEntfernenFallsDa(obs, name) {
  const { inputs } = await obs.call('GetInputList');
  if (!inputs.some((i) => i.inputName === name)) return;
  // OBS zerstört Quellen verzögert und hält den Namen so lange belegt.
  // Darum erst umbenennen (gibt den Namen sofort frei), dann entfernen.
  const weg = `${name} (alt ${Date.now().toString(36)})`;
  await obs.call('SetInputName', { inputName: name, newInputName: weg });
  await obs.call('RemoveInput', { inputName: weg });
}

async function geraeteErkennen(obs, os, art) {
  const { inputKinds } = await obs.call('GetInputKindList', { unversioned: false });
  const kandidaten = (GERAETE_ARTEN[os] || GERAETE_ARTEN.windows)[art].filter(([k]) => inputKinds.includes(k));
  if (!kandidaten.length) return { kind: null, prop: null, geraete: [] };
  const [kind, prop] = kandidaten[0];
  const probe = '__assistent_suche';
  await quelleEntfernenFallsDa(obs, probe);
  await szeneSicherstellen(obs, HALTER);
  await obs.call('CreateInput', { sceneName: HALTER, inputName: probe, inputKind: kind, inputSettings: {}, sceneItemEnabled: false });
  try {
    const { propertyItems } = await obs.call('GetInputPropertiesListPropertyItems', { inputName: probe, propertyName: prop });
    return { kind, prop, geraete: propertyItems.filter((p) => p.itemEnabled !== false && p.itemValue !== '').map((p) => ({ name: p.itemName, wert: p.itemValue })) };
  } finally {
    await obs.call('RemoveInput', { inputName: probe });
  }
}

// q = { rolle:'Kamera 1', typ:'geraet'|'handy'|'testbild'|'datei'|'bildschirm', kind, prop, wert, url, pfad }
async function quelleAnlegen(obs, q) {
  await quelleEntfernenFallsDa(obs, q.rolle);
  let inputKind, inputSettings;
  if (q.typ === 'geraet') { inputKind = q.kind; inputSettings = { [q.prop]: q.wert }; }
  else if (q.typ === 'handy') { inputKind = 'browser_source'; inputSettings = { url: q.url, width: 1920, height: 1080, reroute_audio: false }; }
  else if (q.typ === 'testbild') { inputKind = 'color_source_v3'; inputSettings = { color: q.farbe ?? 0xff8a5a2b, width: 1920, height: 1080 }; }
  else if (q.typ === 'bildschirm') { inputKind = q.kind; inputSettings = {}; }
  else if (q.typ === 'datei') { inputKind = 'ffmpeg_source'; inputSettings = { local_file: q.pfad, looping: true, is_local_file: true, restart_on_activate: false, close_when_inactive: false }; }
  await obs.call('CreateInput', { sceneName: HALTER, inputName: q.rolle, inputKind, inputSettings });
}

// VDO.Ninja: Handy öffnet den Push-Link, OBS zeigt den View-Link als Browserquelle.
// Die ID bleibt gespeichert, damit dasselbe Handy nächste Woche wieder ohne neuen QR-Code geht.
function vdoNinjaLinks(id = 'sa' + Math.random().toString(36).slice(2, 9)) {
  return { id, push: `https://vdo.ninja/?push=${id}&quality=2&webcam`, view: `https://vdo.ninja/?view=${id}&scene&cleanoutput` };
}

// ---------- Ton messen ----------
// OBS schickt etwa 20-mal pro Sekunde je Kanal [Magnitude (RMS), Spitze, Spitze vor Fader].
// Lautheit: RMS-Leistung in 400-ms-Blöcken, Gating wie BS.1770 (absolut −70, relativ −10 LU).
function lautheitAusBloecken(leistungen) {
  const abs = leistungen.filter((p) => p > 1e-7); // −70 dB
  if (!abs.length) return -100;
  const m0 = abs.reduce((a, b) => a + b, 0) / abs.length;
  const rel = abs.filter((p) => p >= m0 / 10);
  return +(10 * Math.log10(rel.reduce((a, b) => a + b, 0) / rel.length)).toFixed(1);
}
function pegelMessen(obs, inputName, dauerMs, onWert, { frueherBeiSprache = false } = {}) {
  return new Promise((resolve) => {
    const spitzen = [], bloecke = []; let block = [], t0 = performance.now(), fertig = false;
    const ende = () => {
      if (fertig) return; fertig = true;
      obs.off('InputVolumeMeters', h); clearTimeout(timer);
      if (block.length) bloecke.push(block.reduce((a, b) => a + b, 0) / block.length);
      const st = [...spitzen].sort((a, b) => a - b);
      resolve({ messwerte: st.length, spitzeDb: +dbAus(st.at(-1) ?? 0).toFixed(1), p95Db: +dbAus(st[Math.floor(st.length * 0.95)] ?? 0).toFixed(1), lautheit: lautheitAusBloecken(bloecke) });
    };
    const h = ({ inputs }) => {
      const i = inputs.find((x) => x.inputName === inputName);
      if (!i) return;
      const k = i.inputLevelsMul;
      const peak = k.length ? Math.max(...k.map((c) => c[1])) : 0;
      const mag = k.length ? k.reduce((a, c) => a + c[0] * c[0], 0) / k.length : 0;
      spitzen.push(peak); block.push(mag); onWert?.(peak);
      if (block.length >= 8) { bloecke.push(block.reduce((a, b) => a + b, 0) / block.length); block = []; }
      if (frueherBeiSprache && performance.now() - t0 > 600 && dbAus(peak) > -40) ende();
    };
    obs.on('InputVolumeMeters', h);
    const timer = setTimeout(ende, dauerMs);
  });
}

// ---------- Sprachkette ----------
// Kompressor setzt 6 dB unter den gemessenen Spitzen an (3:1). Die Verstärkung hebt die
// Lautheit auf das Ziel, der Limiter hält die Spitzen unter −1 dBFS (≈ −1 dBTP).
function spracheKette(vorher, ziel) {
  const thr = Math.round(vorher.p95Db - 6), ratio = 3;
  const reduktion = ((vorher.p95Db - thr) * (1 - 1 / ratio)) / 2; // Lautheit sinkt etwa um die Hälfte der Spitzenreduktion
  const gain = +clamp(ziel.lufs - (vorher.lautheit - reduktion), -20, 30).toFixed(1);
  return [
    { name: 'Rauschunterdrückung', kind: 'noise_suppress_filter_v2', settings: { method: 'speex', suppress_level: -30 }, info: 'Rauschen −30 dB' },
    { name: 'Kompressor', kind: 'compressor_filter', settings: { ratio, threshold: thr, attack_time: 6, release_time: 60, output_gain: 0 }, info: `3:1 ab ${fmtLu(thr)} dB` },
    { name: 'Verstärkung (auto)', kind: 'gain_filter', settings: { db: gain }, info: `${gain > 0 ? '+' : ''}${fmtLu(gain)} dB` },
    { name: 'Limiter', kind: 'limiter_filter', settings: { threshold: ziel.tp, release_time: 60 }, info: `max. ${fmtLu(ziel.tp)} dBFS` },
  ];
}
function ketteInfo(k) {
  const s = k.settings;
  if (k.kind === 'compressor_filter') return `${s.ratio}:1 ab ${fmtLu(s.threshold)} dB`;
  if (k.kind === 'gain_filter') return `${s.db > 0 ? '+' : ''}${fmtLu(s.db)} dB`;
  if (k.kind === 'limiter_filter') return `max. ${fmtLu(s.threshold)} dBFS`;
  return k.info;
}
async function filterEntfernen(obs, inputName, nur = null) {
  const { filters } = await obs.call('GetSourceFilterList', { sourceName: inputName });
  for (const f of filters) if (!nur || nur.test(f.filterName)) await obs.call('RemoveSourceFilter', { sourceName: inputName, filterName: f.filterName });
}
// gespeicherte Kette erneut setzen, ohne zu messen (Einrichtung übernehmen)
async function ketteAnwenden(obs, inputName, kette) {
  await filterEntfernen(obs, inputName);
  for (const k of kette) await obs.call('CreateSourceFilter', { sourceName: inputName, filterName: k.name, filterKind: k.kind, filterSettings: k.settings });
}
async function filterEinstellen(obs, inputName, k) {
  await obs.call('SetSourceFilterSettings', { sourceName: inputName, filterName: k.name, filterSettings: k.settings });
  k.info = ketteInfo(k);
}
async function tonEinrichten(obs, inputName, { ziel = ZIELE.aes, messMs = 5000, nachMs = 3000, onPhase, onWert } = {}) {
  await filterEntfernen(obs, inputName);
  onPhase?.('messen');
  const vorher = await pegelMessen(obs, inputName, messMs, onWert);
  if (vorher.spitzeDb < -60 || vorher.lautheit < -65) return { vorher, fehler: 'Kein Signal – ist das Mikro eingesteckt und nicht stumm? Dann bitte lauter sprechen und neu einmessen.' };
  const kette = spracheKette(vorher, ziel);
  onPhase?.('filter');
  for (const k of kette) await obs.call('CreateSourceFilter', { sourceName: inputName, filterName: k.name, filterKind: k.kind, filterSettings: k.settings });
  onPhase?.('pruefen');
  let nachher = await pegelMessen(obs, inputName, nachMs, onWert);
  // Regelschleife: liegt die Kontrollmessung mehr als 1,5 LU daneben, einmal nachregeln
  let korrektur = 0;
  const diff = ziel.lufs - nachher.lautheit;
  if (Math.abs(diff) > 1.5 && nachher.lautheit > -65) {
    const g = kette.find((k) => k.kind === 'gain_filter');
    const neu = +clamp(g.settings.db + diff, -20, 30).toFixed(1); korrektur = +(neu - g.settings.db).toFixed(1);
    g.settings = { db: neu }; await filterEinstellen(obs, inputName, g);
    onPhase?.('nachregeln');
    nachher = await pegelMessen(obs, inputName, nachMs, onWert);
  }
  return { vorher, nachher, korrektur, kette };
}

// ---------- Lautheit von Dateien nach ITU-R BS.1770 / EBU Tech 3341 + 3342 ----------
// K-Filter-Koeffizienten für beliebige Abtastraten (Herleitung wie in libebur128)
function kFilter(fs) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const s1 = { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan((Math.PI * f0) / fs); a0 = 1 + K / Q + K * K;
  const s2 = { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  return [s1, s2];
}
function biquad(x, { b, a }) {
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let n = 0; n < x.length; n++) { const v = b[0] * x[n] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2; x2 = x1; x1 = x[n]; y2 = y1; y1 = v; y[n] = v; }
  return y;
}
// kanaele: Float32Array je Kanal (L, R, …), fs: Abtastrate
function lautheitAnalysieren(kanaele, fs) {
  const [s1, s2] = kFilter(fs);
  const gefiltert = kanaele.map((c) => biquad(biquad(c, s1), s2));
  const schritt = Math.round(fs / 10); // 100 ms
  const n = Math.floor(gefiltert[0].length / schritt);
  const z = new Float64Array(n); // mittlere Leistung je 100 ms, über Kanäle summiert
  let spitze = 0;
  for (const c of kanaele) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > spitze) spitze = v; }
  for (const c of gefiltert) for (let k = 0; k < n; k++) { let s = 0; for (let i = k * schritt; i < (k + 1) * schritt; i++) s += c[i] * c[i]; z[k] += s / schritt; }
  const lufs = (p) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -100);
  const fenster = (len) => { const out = []; for (let k = len - 1; k < n; k++) { let s = 0; for (let j = k - len + 1; j <= k; j++) s += z[j]; out.push(s / len); } return out; };
  const momentan = fenster(4), kurz = fenster(30); // 400 ms und 3 s
  // Integriert: 400-ms-Blöcke (75 % Überlappung), absolut −70 LUFS, relativ −10 LU
  const gate = (bl, relLu) => { const a = bl.filter((p) => lufs(p) > -70); if (!a.length) return []; const m = a.reduce((x, y) => x + y, 0) / a.length; return a.filter((p) => lufs(p) > lufs(m) + relLu); };
  const ig = gate(momentan, -10);
  const integriert = ig.length ? lufs(ig.reduce((x, y) => x + y, 0) / ig.length) : -100;
  // Loudness Range (EBU Tech 3342): Kurzzeitwerte, relativ −20 LU, P95 − P10
  const kg = gate(kurz, -20).map(lufs).sort((a, b) => a - b);
  const q = (p) => kg[Math.min(kg.length - 1, Math.floor(p * (kg.length - 1)))];
  const lra = kg.length > 2 ? q(0.95) - q(0.10) : 0;
  const kurzLufs = kurz.map(lufs);
  // Anteil hörbarer Passagen, die mehr als 15 LU unter der Gesamtlautheit liegen. Diese Stellen
  // blendet das EBU-Gating aus – nach dem Angleichen gehen sie aber unter (eigene Festlegung).
  const hoerbar = kurzLufs.filter((l) => l > -70);
  const leiseAnteil = hoerbar.length ? hoerbar.filter((l) => l < integriert - 15).length / hoerbar.length : 0;
  return {
    leiseAnteil: +leiseAnteil.toFixed(2),
    dauer: +(kanaele[0].length / fs).toFixed(1),
    integriert: +integriert.toFixed(1),
    maxKurz: +(kurzLufs.length ? Math.max(...kurzLufs) : integriert).toFixed(1),
    lra: +lra.toFixed(1),
    spitze: +dbAus(spitze).toFixed(1),
    kurve: momentan.map((p) => +lufs(p).toFixed(1)), // alle 100 ms, für Anzeige und Simulation
  };
}
// Urteil für Zuspieler. 5 LU: EBU R 128 s1 erlaubt bei kurzen Beiträgen (Werbung, Trailer)
// höchstens 5 LU Kurzzeitlautheit über dem Ziel. LRA- und Leise-Grenzen sind eigene Festlegung.
function zuspielerUrteil(a) {
  if (a.integriert < -69) return { stufe: 'gruen', text: 'ohne Ton – kein Pegel nötig' };
  const ueber = +(a.maxKurz - a.integriert).toFixed(1), leise = Math.round((a.leiseAnteil || 0) * 100);
  const gruende = (grenze) => [
    ueber > grenze.ueber && `lauteste Stelle +${fmtLu(ueber)} LU über dem Rest`,
    a.lra > grenze.lra && `Schwankung ${fmtLu(a.lra)} LU`,
    leise > grenze.leise && `${leise} % so leise, dass es nach dem Angleichen untergeht`,
  ].filter(Boolean);
  const rot = gruende({ ueber: 8, lra: 15, leise: 25 });
  if (rot.length) return { stufe: 'rot', ueber, text: `eignet sich nicht – die Lautstärke springt zu stark: ${rot.join(', ')}.` };
  const gelb = gruende({ ueber: 5, lra: 10, leise: 10 });
  if (gelb.length) return { stufe: 'gelb', ueber, text: `bitte einmal selbst anhören: ${gelb.join(', ')}.` };
  return { stufe: 'gruen', ueber, text: `geeignet: gleichmäßig laut (Schwankung ${fmtLu(a.lra)} LU).` };
}
async function dateiAnalysieren(arrayBuffer) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Ctx(1, 1, 48000);
  const buf = await ctx.decodeAudioData(arrayBuffer.slice(0));
  const kanaele = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) kanaele.push(buf.getChannelData(c));
  return lautheitAnalysieren(kanaele, buf.sampleRate);
}

// ---------- Bildvorlagen ----------
// Maße relativ zur Leinwand (0..1). crop: Überstand beschneiden statt Ränder lassen.
// kam: so viele Kameras braucht die Vorlage.
const VOLL = { slot: 'A', x: 0, y: 0, w: 1, h: 1 };
const VORLAGEN = {
  'Bild im Bild unten rechts': { kam: 2, felder: [VOLL, { slot: 'B', x: 0.70, y: 0.66, w: 0.27, h: 0.27 }] },
  'Bild im Bild unten links': { kam: 2, felder: [VOLL, { slot: 'B', x: 0.03, y: 0.66, w: 0.27, h: 0.27 }] },
  'Bild im Bild oben rechts': { kam: 2, felder: [VOLL, { slot: 'B', x: 0.70, y: 0.07, w: 0.27, h: 0.27 }] },
  'Halb / Halb': { kam: 2, felder: [{ slot: 'A', x: 0, y: 0.25, w: 0.5, h: 0.5 }, { slot: 'B', x: 0.5, y: 0.25, w: 0.5, h: 0.5 }] },
  'Zwei Drittel / Drittel': { kam: 2, felder: [{ slot: 'A', x: 0, y: 0, w: 0.667, h: 1, crop: true }, { slot: 'B', x: 0.667, y: 0, w: 0.333, h: 1, crop: true }] },
  'Nebeneinander, beschnitten': { kam: 2, felder: [{ slot: 'A', x: 0, y: 0, w: 0.5, h: 1, crop: true }, { slot: 'B', x: 0.5, y: 0, w: 0.5, h: 1, crop: true }] },
  'Bild im Bild, zwei klein': { kam: 3, felder: [VOLL, { slot: 'B', x: 0.70, y: 0.36, w: 0.27, h: 0.27 }, { slot: 'C', x: 0.70, y: 0.66, w: 0.27, h: 0.27 }] },
  'Eins groß, zwei klein': { kam: 3, felder: [{ slot: 'A', x: 0, y: 0, w: 0.667, h: 1, crop: true }, { slot: 'B', x: 0.667, y: 0, w: 0.333, h: 0.5, crop: true }, { slot: 'C', x: 0.667, y: 0.5, w: 0.333, h: 0.5, crop: true }] },
  'Drei nebeneinander': { kam: 3, felder: [{ slot: 'A', x: 0, y: 0, w: 0.333, h: 1, crop: true }, { slot: 'B', x: 0.333, y: 0, w: 0.334, h: 1, crop: true }, { slot: 'C', x: 0.667, y: 0, w: 0.333, h: 1, crop: true }] },
};
const vorlagenFuer = (anzahl) => Object.keys(VORLAGEN).filter((n) => VORLAGEN[n].kam <= anzahl);
const felderVon = (vorlage) => (vorlage ? VORLAGEN[vorlage].felder : [VOLL]);

async function feldSetzen(obs, szene, sceneItemId, feld, c) {
  const bw = Math.round(feld.w * c.w), bh = Math.round(feld.h * c.h);
  const tr = { alignment: 5, positionX: Math.round(feld.x * c.w), positionY: Math.round(feld.y * c.h), boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: bw, boundsHeight: bh, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 };
  if (feld.crop) {
    const { sceneItemTransform: t } = await obs.call('GetSceneItemTransform', { sceneName: szene, sceneItemId });
    const sw = t.sourceWidth || c.w, sh = t.sourceHeight || c.h;
    const ziel = bw / bh, quelle = sw / sh;
    if (quelle > ziel) { const weg = Math.round((sw - sh * ziel) / 2); tr.cropLeft = weg; tr.cropRight = weg; }
    else { const weg = Math.round((sh - sw / ziel) / 2); tr.cropTop = weg; tr.cropBottom = weg; }
  }
  await obs.call('SetSceneItemTransform', { sceneName: szene, sceneItemId, sceneItemTransform: tr });
}

// tonquellen: müssen in jeder Sendeszene liegen, sonst sind sie in OBS inaktiv –
// nicht im Stream und ohne Pegelanzeige (gilt für Mikros, Musik und Effekte).
async function szeneAusVorlage(obs, szene, vorlage, zuordnung, tonquellen = []) {
  const c = await leinwand(obs);
  await szeneSicherstellen(obs, szene);
  for (const feld of felderVon(vorlage)) {
    const { sceneItemId } = await obs.call('CreateSceneItem', { sceneName: szene, sourceName: zuordnung[feld.slot] });
    await feldSetzen(obs, szene, sceneItemId, feld, c);
  }
  for (const m of tonquellen) await obs.call('CreateSceneItem', { sceneName: szene, sourceName: m });
}

// Kamera in einer bestehenden Szene tauschen, ohne die Szene neu aufzubauen (geht auch live):
// neues Element an dieselbe Stelle im Stapel, Feld setzen, altes Element entfernen.
async function zuordnungAendern(obs, szene, vorlage, altZu, neuZu, bildquellen) {
  const c = await leinwand(obs);
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: szene });
  const bilder = sceneItems.filter((i) => bildquellen.includes(i.sourceName)).sort((a, b) => a.sceneItemIndex - b.sceneItemIndex);
  const felder = felderVon(vorlage);
  for (const [i, feld] of felder.entries()) {
    const alt = bilder[i]; if (!alt || altZu[feld.slot] === neuZu[feld.slot]) continue;
    const { sceneItemId } = await obs.call('CreateSceneItem', { sceneName: szene, sourceName: neuZu[feld.slot] });
    await feldSetzen(obs, szene, sceneItemId, feld, c);
    const { sceneItems: jetzt } = await obs.call('GetSceneItemList', { sceneName: szene });
    const idx = jetzt.find((x) => x.sceneItemId === alt.sceneItemId).sceneItemIndex;
    await obs.call('SetSceneItemIndex', { sceneName: szene, sceneItemId, sceneItemIndex: idx });
    await obs.call('RemoveSceneItem', { sceneName: szene, sceneItemId: alt.sceneItemId });
  }
}

// ---------- Grafik: Logo, Bauchbinden, Kollisionsprüfung ----------
const ECKEN = { ol: 'oben links', or: 'oben rechts', ul: 'unten links', ur: 'unten rechts' };
const LOGO_NAME = 'Grafik (Logo)';
function eckRect(ecke, c, gw = 0.22, gh = 0.14, rand = 0.03) {
  const w = gw * c.w, h = gh * c.h, mx = rand * c.w, my = rand * c.h * 1.5;
  return { x: ecke[1] === 'l' ? mx : c.w - mx - w, y: ecke[0] === 'o' ? my : c.h - my - h, w, h };
}
// Bauchbinde: unteres Drittel, links oder rechts. Der Platz ist reserviert,
// darum darf dort kein Logo hin (sonst wirkt es wie die Bauchbinde der Person).
function bauchbindeRect(seite, c) {
  const w = 0.42 * c.w, h = 0.13 * c.h, y = 0.74 * c.h;
  return { x: seite === 'r' ? c.w - 0.04 * c.w - w : 0.04 * c.w, y, w, h };
}
function schnitt(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}
function sichtbaresRect(t) {
  // Bounds-Box (wir setzen immer SCALE_INNER); reicht für die Prüfung
  return { x: t.positionX, y: t.positionY, w: t.boundsWidth || t.width, h: t.boundsHeight || t.height };
}
const istGrafik = (n) => /^Grafik|^Bauchbinde/.test(n);
async function kleineBilder(obs, szenen) {
  const c = await leinwand(obs); const out = [];
  for (const szene of szenen) {
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: szene });
    for (const it of sceneItems) {
      if (istGrafik(it.sourceName)) continue;
      const r = sichtbaresRect(it.sceneItemTransform);
      if (r.w && r.h && r.w * r.h <= 0.5 * c.w * c.h) out.push({ szene, quelle: it.sourceName, r });
    }
  }
  return { c, kleine: out };
}
// Prüft in allen Szenen, ob eine Grafikfläche über einem kleinen Kamerabild liegt.
// Vollbilder zählen nicht: Dort liegt Grafik gewollt darüber.
async function kollisionPruefen(obs, szenen, grafikName, { bauchbinde = null } = {}) {
  const { c, kleine } = await kleineBilder(obs, szenen);
  const treffer = [];
  for (const szene of szenen) {
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: szene });
    const g = sceneItems.find((i) => i.sourceName === grafikName);
    if (!g) continue;
    const gr = sichtbaresRect(g.sceneItemTransform);
    for (const k of kleine.filter((x) => x.szene === szene)) {
      const anteil = schnitt(gr, k.r) / (k.r.w * k.r.h);
      if (anteil > 0.01) treffer.push({ szene, quelle: k.quelle, anteil: Math.round(anteil * 100), grafik: gr, bild: k.r });
    }
    if (bauchbinde) {
      const b = bauchbindeRect(bauchbinde, c);
      const anteil = schnitt(gr, b) / (gr.w * gr.h);
      if (anteil > 0.01) { treffer.push({ szene, quelle: 'Bauchbinde', anteil: Math.round(anteil * 100), grafik: gr, bild: b }); }
    }
  }
  // Bauchbinden-Treffer nur einmal melden
  const gesehen = new Set();
  return { c, treffer: treffer.filter((t) => t.quelle !== 'Bauchbinde' || (!gesehen.has('bb') && gesehen.add('bb'))) };
}
// Ecke finden, in der das Logo in keiner Szene ein kleines Bild oder die Bauchbinde verdeckt
async function freieEcke(obs, szenen, bevorzugt, { bauchbinde = null } = {}) {
  const { c, kleine } = await kleineBilder(obs, szenen);
  const hindernisse = kleine.map((k) => k.r);
  if (bauchbinde) hindernisse.push(bauchbindeRect(bauchbinde, c));
  const reihenfolge = [bevorzugt, 'ol', 'or', 'ul', 'ur'].filter((v, i, a) => v && a.indexOf(v) === i);
  return reihenfolge.find((e) => hindernisse.every((r) => schnitt(eckRect(e, c), r) === 0)) || null;
}
// Bauchbinden-Seite finden, auf der in keiner Szene ein kleines Bild verdeckt wird
async function bauchbindePruefen(obs, szenen, seite) {
  const { c, kleine } = await kleineBilder(obs, szenen);
  const verdeckt = (s) => kleine.filter((k) => schnitt(bauchbindeRect(s, c), k.r) > 0.01 * k.r.w * k.r.h);
  const t = verdeckt(seite);
  const andere = seite === 'l' ? 'r' : 'l';
  return { treffer: t, frei: t.length && !verdeckt(andere).length ? andere : null };
}
async function grafikEinfuegen(obs, szenen, { name = LOGO_NAME, datei, ecke }) {
  await quelleEntfernenFallsDa(obs, name);
  await obs.call('CreateInput', { sceneName: HALTER, inputName: name, inputKind: 'image_source', inputSettings: { file: datei } });
  for (const s of szenen) await obs.call('CreateSceneItem', { sceneName: s, sourceName: name });
  await grafikVerschieben(obs, szenen, name, ecke);
}
async function grafikVerschieben(obs, szenen, name, ecke) {
  const c = await leinwand(obs); const r = eckRect(ecke, c);
  for (const s of szenen) {
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: s });
    const it = sceneItems.find((i) => i.sourceName === name); if (!it) continue;
    await obs.call('SetSceneItemTransform', { sceneName: s, sceneItemId: it.sceneItemId, sceneItemTransform: { alignment: 5, positionX: Math.round(r.x), positionY: Math.round(r.y), boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: Math.round(r.w), boundsHeight: Math.round(r.h) } });
  }
}
async function quelleInSzenenZeigen(obs, szenen, name, an) {
  for (const s of szenen) {
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: s });
    for (const it of sceneItems.filter((i) => i.sourceName === name)) await obs.call('SetSceneItemEnabled', { sceneName: s, sceneItemId: it.sceneItemId, sceneItemEnabled: an });
  }
}
async function textArt(obs) {
  const { inputKinds } = await obs.call('GetInputKindList', { unversioned: false });
  return inputKinds.filter((k) => /^text_gdiplus/.test(k)).sort().at(-1) || inputKinds.filter((k) => /^text_ft2_source/.test(k)).sort().at(-1) || null;
}
function textEinstellungen(art, text, groesse, farbe = 0xffffffff, fett = true) {
  if (/gdiplus/.test(art)) return { text, font: { face: 'Arial', size: groesse, style: fett ? 'Bold' : 'Regular', flags: fett ? 1 : 0 }, color: farbe, opacity: 100 };
  return { text, font: { face: 'Sans Serif', size: groesse, style: fett ? 'Bold' : 'Regular', flags: fett ? 1 : 0 }, color1: farbe, color2: farbe };
}
// Bauchbinde als eigene kleine Szene (Fläche, Farbstreifen, Name, Rolle), die in jede Sendeszene
// eingebettet und dort ein- und ausgeblendet wird.
const bauchbindeSzene = (kamera) => `Bauchbinde ${kamera}`;
async function bauchbindeAnlegen(obs, { kamera, name, rolle, seite = 'l' }) {
  const c = await leinwand(obs); const r = bauchbindeRect(seite, c); const szene = bauchbindeSzene(kamera);
  const art = await textArt(obs); if (!art) throw new Error('OBS hat keine Textquelle – Bauchbinden gehen hier nicht.');
  await szeneSicherstellen(obs, szene);
  const teile = [
    [`${szene} · Fläche`, 'color_source_v3', { color: 0xe6110e0c, width: Math.round(r.w), height: Math.round(r.h) }, { x: r.x, y: r.y }],
    [`${szene} · Streifen`, 'color_source_v3', { color: 0xff303bff, width: Math.round(c.w * 0.006), height: Math.round(r.h) }, { x: r.x, y: r.y }],
    [`${szene} · Name`, art, textEinstellungen(art, name || ' ', 96), { x: r.x + c.w * 0.02, y: r.y + r.h * 0.14, bw: r.w * 0.9, bh: r.h * 0.44 }],
    [`${szene} · Rolle`, art, textEinstellungen(art, rolle || ' ', 64, 0xffd2cbc4, false), { x: r.x + c.w * 0.02, y: r.y + r.h * 0.62, bw: r.w * 0.9, bh: r.h * 0.26 }],
  ];
  for (const [n, kind, settings, pos] of teile) {
    await quelleEntfernenFallsDa(obs, n);
    const { sceneItemId } = await obs.call('CreateInput', { sceneName: szene, inputName: n, inputKind: kind, inputSettings: settings });
    const tr = { alignment: 5, positionX: Math.round(pos.x), positionY: Math.round(pos.y) };
    if (pos.bw) Object.assign(tr, { boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 5, boundsWidth: Math.round(pos.bw), boundsHeight: Math.round(pos.bh) });
    await obs.call('SetSceneItemTransform', { sceneName: szene, sceneItemId, sceneItemTransform: tr });
  }
  return szene;
}
async function bauchbindeText(obs, kamera, name, rolle) {
  const art = await textArt(obs); const s = bauchbindeSzene(kamera);
  await obs.call('SetInputSettings', { inputName: `${s} · Name`, inputSettings: textEinstellungen(art, name || ' ', 96) });
  await obs.call('SetInputSettings', { inputName: `${s} · Rolle`, inputSettings: textEinstellungen(art, rolle || ' ', 64, 0xffd2cbc4, false) });
}
async function overlayInSzenen(obs, szenen, quelle, { an = true } = {}) {
  for (const s of szenen) {
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: s });
    if (sceneItems.some((i) => i.sourceName === quelle)) continue;
    await obs.call('CreateSceneItem', { sceneName: s, sourceName: quelle, sceneItemEnabled: an });
  }
}

// ---------- Zuspieler: Clips, Musik, Effekte ----------
// art: clip  = eigene Szene, startet beim Einschalten von vorn
//      musik = läuft in Schleife unter allen Szenen, Lautstärke je nach Ablaufplan
//      effekt = liegt in allen Szenen, wird per Taste von vorn abgespielt
const MEDIEN_AKTION = { start: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART', stop: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP', play: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY', pause: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE' };
const MUSIK_PEGEL = { laut: 0, leise: -15 }; // eigene Festlegung: Hintergrundmusik 15 dB unter Sprache
const clipSzene = (name) => `Zuspieler: ${name}`;
async function zuspielerAnlegen(obs, { name, pfad, art }, ziel = ZIELE.aes, analyse = null) {
  await quelleEntfernenFallsDa(obs, name);
  const basis = { local_file: pfad, is_local_file: true, hw_decode: false, clear_on_media_end: art !== 'clip' };
  const je = {
    clip: { looping: false, restart_on_activate: true, close_when_inactive: true },
    musik: { looping: true, restart_on_activate: false, close_when_inactive: false },
    effekt: { looping: false, restart_on_activate: false, close_when_inactive: false },
  }[art];
  await obs.call('CreateInput', { sceneName: HALTER, inputName: name, inputKind: 'ffmpeg_source', inputSettings: { ...basis, ...je }, sceneItemEnabled: false });
  if (analyse && analyse.integriert > -69) {
    // Lautheit angleichen: Effekte 3 LU unter Sprache, damit sie nicht erschrecken (eigene Festlegung)
    const zielLufs = ziel.lufs - (art === 'effekt' ? 3 : 0);
    const db = +clamp(zielLufs - analyse.integriert, -30, 20).toFixed(1);
    await obs.call('CreateSourceFilter', { sourceName: name, filterName: 'Pegel (auto)', filterKind: 'gain_filter', filterSettings: { db } });
    await obs.call('CreateSourceFilter', { sourceName: name, filterName: 'Limiter', filterKind: 'limiter_filter', filterSettings: { threshold: ziel.tp, release_time: 60 } });
  }
  if (art === 'effekt') await obs.call('TriggerMediaInputAction', { inputName: name, mediaAction: MEDIEN_AKTION.stop }).catch(() => {});
}
async function clipSzeneAnlegen(obs, name, mikros) {
  await szeneAusVorlage(obs, clipSzene(name), null, { A: name }, mikros);
  return clipSzene(name);
}
async function medienAktion(obs, name, aktion) { await obs.call('TriggerMediaInputAction', { inputName: name, mediaAction: MEDIEN_AKTION[aktion] }); }
async function lautstaerke(obs, name, db) { await obs.call('SetInputVolume', { inputName: name, inputVolumeDb: clamp(db, -100, 26) }); }
async function stumm(obs, name, an) { await obs.call('SetInputMute', { inputName: name, inputMuted: an }); }
// Ducking: Musik wird automatisch leiser, sobald jemand spricht (Kompressor mit Sidechain je Mikro)
async function duckingSetzen(obs, musik, mikros, an) {
  await filterEntfernen(obs, musik, /^Ducking/);
  if (!an) return;
  for (const m of mikros) await obs.call('CreateSourceFilter', { sourceName: musik, filterName: `Ducking (${m})`, filterKind: 'compressor_filter', filterSettings: { ratio: 4, threshold: -30, attack_time: 10, release_time: 500, output_gain: 0, sidechain_source: m } });
}

// ---------- Ablaufplan ----------
// Ein Punkt: { titel, szene, dauer (Sekunden), mikros: 'an'|'stumm', musik: 'aus'|'leise'|'laut',
//              bauchbinde: '' oder Kamera, effekt: '' , notiz }
const ABLAUF_SPALTEN = [['titel', 'Titel'], ['szene', 'Szene'], ['dauer', 'Dauer (m:ss)'], ['mikros', 'Mikros (an/stumm)'], ['musik', 'Musik (aus/leise/laut)'], ['bauchbinde', 'Bauchbinde (Kamera)'], ['regie', 'Kamera (fest/Sprecher)'], ['notiz', 'Notiz']];
const fmtDauer = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const dauerAus = (t) => { t = String(t || '').trim(); if (/^\d+:\d{1,2}$/.test(t)) { const [m, s] = t.split(':').map(Number); return m * 60 + s; } const n = parseFloat(t.replace(',', '.')); return Number.isFinite(n) ? Math.round(n) : 60; };
function csvZelle(v) { v = String(v ?? ''); return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }
// Semikolon und BOM, damit deutsches Excel die Datei direkt richtig öffnet
function ablaufAlsCsv(plan) {
  const kopf = ABLAUF_SPALTEN.map(([, t]) => t).join(';');
  const zeilen = plan.map((p) => ABLAUF_SPALTEN.map(([k]) => csvZelle(k === 'dauer' ? fmtDauer(p.dauer) : k === 'regie' ? (p.regie === 'sprecher' ? 'Sprecher' : 'fest') : p[k])).join(';'));
  return '﻿' + [kopf, ...zeilen].join('\r\n') + '\r\n';
}
function csvLesen(text) {
  text = text.replace(/^﻿/, ''); const trenner = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const zeilen = []; let zeile = [], feld = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"' && text[i + 1] === '"') { feld += '"'; i++; } else if (ch === '"') inQ = false; else feld += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === trenner) { zeile.push(feld); feld = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; zeile.push(feld); zeilen.push(zeile); zeile = []; feld = ''; }
    else feld += ch;
  }
  if (feld || zeile.length) { zeile.push(feld); zeilen.push(zeile); }
  return zeilen.filter((z) => z.some((x) => x.trim()));
}
// Liest eine ausgefüllte Vorlage. Unbekannte Szenen werden gemeldet, nicht still ersetzt.
function ablaufAusCsv(text, szenen) {
  const [kopf, ...rest] = csvLesen(text);
  const idx = ABLAUF_SPALTEN.map(([k, t]) => { const i = kopf.findIndex((h) => h.trim().toLowerCase().startsWith(t.split(' ')[0].toLowerCase())); return [k, i]; });
  const probleme = [];
  const plan = rest.map((z, n) => {
    const p = {}; for (const [k, i] of idx) p[k] = i >= 0 ? (z[i] || '').trim() : '';
    p.dauer = dauerAus(p.dauer);
    p.mikros = /stumm|aus/i.test(p.mikros) ? 'stumm' : 'an';
    p.musik = /laut/i.test(p.musik) ? 'laut' : /leise/i.test(p.musik) ? 'leise' : 'aus';
    p.regie = /sprech|auto/i.test(p.regie) ? 'sprecher' : 'fest';
    const treffer = szenen.find((s) => s.toLowerCase() === p.szene.toLowerCase()) || szenen.find((s) => p.szene && s.toLowerCase().includes(p.szene.toLowerCase()));
    if (!treffer) { probleme.push(`Zeile ${n + 2}: Szene „${p.szene || '(leer)'}“ gibt es nicht – bitte im Plan auswählen.`); p.szene = ''; } else p.szene = treffer;
    p.titel ||= `Punkt ${n + 1}`;
    return p;
  });
  return { plan, probleme };
}
// Vorlagen für typische Sendungen; nimmt nur Szenen, die es wirklich gibt
function ablaufVorlage(art, { szenen, clips = [], kameras = [] }) {
  const finde = (...namen) => namen.map((n) => szenen.find((s) => s === n || s.startsWith(n))).find(Boolean) || szenen[0];
  const k1 = kameras[0], k2 = kameras[1] || kameras[0];
  const intro = clips.find((c) => /intro/i.test(c)), werbung = clips.find((c) => !/intro|outro/i.test(c));
  const P = (titel, szene, dauer, extra = {}) => ({ titel, szene, dauer, mikros: 'an', musik: 'aus', bauchbinde: '', regie: 'fest', notiz: '', ...extra });
  const S = { regie: kameras.length > 1 ? 'sprecher' : 'fest' }; // Gesprächsteile: Kamera folgt Sprecher
  const folien = szenen.find((s) => /Folien/.test(s));
  if (art === 'vorlesung') return [
    P('Begrüßung', finde(`Vollbild ${k1}`), 60, { bauchbinde: k1, notiz: 'Thema und Ablauf nennen' }),
    P('Folien, Teil 1', folien ? finde('Bild im Bild unten rechts', folien) : finde('Zwei Drittel'), 900, { notiz: 'Folien groß, Kamera klein' }),
    P('Rückfragen', finde('Halb / Halb', `Vollbild ${k1}`), 300, S),
    P('Folien, Teil 2', folien ? finde('Bild im Bild unten rechts', folien) : finde('Zwei Drittel'), 900),
    P('Zusammenfassung und Abschied', finde(`Vollbild ${k1}`), 120),
  ];
  if (art === 'talk') return [
    ...(intro ? [P('Intro', clipSzene(intro), 10, { mikros: 'stumm' })] : [P('Intro', finde(`Vollbild ${k1}`), 15, { musik: 'laut' })]),
    P('Begrüßung', finde('Halb / Halb', 'Nebeneinander'), 60, { bauchbinde: k1, musik: 'leise' }),
    P('Gast stellt sich vor', finde(`Vollbild ${k2}`), 90, { bauchbinde: k2 }),
    P('Gespräch, Teil 1', finde('Zwei Drittel', 'Bild im Bild unten rechts'), 600, S),
    ...(werbung ? [P('Werbeclip', clipSzene(werbung), 30, { mikros: 'stumm' })] : []),
    P('Gespräch, Teil 2', finde('Bild im Bild unten rechts', 'Zwei Drittel'), 600, S),
    P('Abschied', finde('Halb / Halb', `Vollbild ${k1}`), 60, { musik: 'laut' }),
  ];
  // Quizshow wie bei SPL
  return [
    ...(intro ? [P('Intro', clipSzene(intro), 10, { mikros: 'stumm' })] : []),
    P('Moderation und Regeln', finde(`Vollbild ${k1}`), 90, { bauchbinde: k1, musik: 'leise' }),
    P('Runde 1', finde('Halb / Halb', 'Zwei Drittel'), 420, { musik: 'leise', notiz: 'Effekte: R = richtig, F = falsch', ...S }),
    ...(werbung ? [P('Werbepause', clipSzene(werbung), 30, { mikros: 'stumm' })] : []),
    P('Runde 2', finde('Bild im Bild, zwei klein', 'Zwei Drittel'), 420, { musik: 'leise', ...S }),
    P('Siegerehrung', finde(`Vollbild ${k2}`), 120, { musik: 'laut', bauchbinde: k2 }),
    P('Abspann', finde(`Vollbild ${k1}`), 30, { musik: 'laut' }),
  ];
}
// Einen Punkt des Ablaufplans in OBS umsetzen: Szene, Mikros, Musik
// Reihenfolge: was stumm werden soll vor dem Schnitt, was angeht danach – so ist nie
// ein offenes Mikro über einem Clip zu hören.
async function ablaufPunktAnwenden(obs, p, { mikros, musik }) {
  const zu = p.mikros === 'stumm';
  if (zu) for (const m of mikros) await stumm(obs, m, true);
  if (musik && p.musik === 'aus') await stumm(obs, musik, true);
  await schalten(obs, p.szene);
  if (!zu) for (const m of mikros) await stumm(obs, m, false);
  if (musik && p.musik !== 'aus') { await lautstaerke(obs, musik, MUSIK_PEGEL[p.musik]); await stumm(obs, musik, false); }
}

// ---------- Startcheck ----------
function bildHelligkeit(dataUrl) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = 32; c.height = 18; const x = c.getContext('2d');
      x.drawImage(img, 0, 0, 32, 18); const d = x.getImageData(0, 0, 32, 18).data;
      let sum = 0; for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
      res(sum / (d.length / 4));
    };
    img.onerror = () => res(0); img.src = dataUrl;
  });
}
async function startcheck(obs, { kameras, mikros, ziel, lautZiel = ZIELE.aes, grafik, szenen, nurAufnahme, zuspieler = [], ablauf = [], bauchbinde = null, vollbild = null }) {
  const e = [];
  const c = await leinwand(obs);
  e.push({ punkt: 'Auflösung', status: c.outW >= ziel.w && c.outH >= ziel.h ? 'gruen' : 'gelb', info: `${c.outW}×${c.outH}`, soll: `${ziel.w}×${ziel.h}` });
  e.push({ punkt: 'Bildrate', status: c.fps >= ziel.fps ? 'gruen' : 'gelb', info: `${c.fps} fps`, soll: `${ziel.fps} fps` });
  const helligkeit = async (k) => { const s = await obs.call('GetSourceScreenshot', { sourceName: k, imageFormat: 'jpg', imageWidth: 64 }).catch(() => null); return s ? bildHelligkeit(s.imageData) : 0; };
  for (const k of kameras) {
    let hell = await helligkeit(k);
    // Manche Quellen (Bildschirmaufnahme, Kameras mit „deaktivieren, wenn nicht sichtbar“) liefern nur
    // ein Bild, solange sie gezeigt werden. Vor dem Livegang sieht niemand zu: kurz zeigen, prüfen, zurück.
    if (hell <= 8 && vollbild && szenen.includes(vollbild(k))) {
      const { currentProgramSceneName: vorher } = await obs.call('GetCurrentProgramScene');
      await obs.call('SetCurrentProgramScene', { sceneName: vollbild(k) }); await sleep(600);
      hell = await helligkeit(k);
      await obs.call('SetCurrentProgramScene', { sceneName: vorher });
    }
    e.push({ punkt: k, art: 'kamera', status: hell > 8 ? 'gruen' : 'rot', info: hell > 8 ? 'Bild kommt an' : 'kein Bild (schwarz)' });
  }
  for (const m of mikros) {
    const { inputMuted } = await obs.call('GetInputMute', { inputName: m });
    // bis zu 3 s lauschen, früher fertig, sobald gesprochen wird (Sprechpausen sind kein Fehler)
    const p = inputMuted ? null : await pegelMessen(obs, m, 3000, null, { frueherBeiSprache: true });
    const { filters } = await obs.call('GetSourceFilterList', { sourceName: m });
    let st = 'gruen', info = `Spitze ${fmtLu(p?.spitzeDb ?? -100)} dBFS · ${filters.length} Filter`;
    if (inputMuted) { st = 'rot'; info = 'stumm geschaltet'; }
    // Stille sperrt nicht: Nach der Rauschunterdrückung ist ein stilles, intaktes Mikro kaum von einem
    // abgezogenen zu unterscheiden. Darum Gelb mit Hinweis statt Rot (beim echten Test fiel das auf).
    else if (p.spitzeDb < -45) { st = 'gelb'; info = p.spitzeDb <= -90 ? 'nichts gehört – sprich kurz zur Probe; sonst Kabel und Stummschalter am Gerät prüfen' : 'nichts gehört – sprich kurz zur Probe'; }
    else if (p.spitzeDb > -0.5) { st = 'gelb'; info = `übersteuert (${fmtLu(p.spitzeDb)} dBFS)`; }
    else if (!filters.length) { st = 'gelb'; info += ' – Ton nicht eingemessen'; }
    e.push({ punkt: m, art: 'mikro', status: st, info, fix: inputMuted ? 'unmute' : null });
  }
  if (grafik) {
    const k = await kollisionPruefen(obs, szenen, grafik, { bauchbinde });
    e.push({ punkt: 'Logo', art: 'grafik', status: k.treffer.length ? 'gelb' : 'gruen', info: k.treffer.length ? `verdeckt etwas in ${k.treffer.length} Szene(n)` : 'verdeckt nichts' });
  }
  if (bauchbinde) {
    const b = await bauchbindePruefen(obs, szenen, bauchbinde);
    e.push({ punkt: 'Bauchbinden', art: 'grafik', status: b.treffer.length ? 'gelb' : 'gruen', info: b.treffer.length ? `verdeckt ein kleines Bild in „${b.treffer[0].szene}“` : 'verdecken nichts' });
  }
  for (const z of zuspieler) {
    const st = await obs.call('GetMediaInputStatus', { inputName: z.name }).catch(() => null);
    if (st && st.mediaState === 'OBS_MEDIA_STATE_ERROR') { e.push({ punkt: z.name, art: 'zuspieler', status: 'rot', info: 'Datei lässt sich nicht abspielen – Pfad prüfen' }); continue; }
    const u = z.urteil;
    e.push({ punkt: z.name, art: 'zuspieler', status: u ? (u.stufe === 'rot' ? 'gelb' : u.stufe) : 'gelb', info: u ? u.text : 'Lautheit nicht geprüft' });
  }
  if (ablauf.length) {
    const fehlt = ablauf.filter((p) => !szenen.includes(p.szene) && !p.szene.startsWith('Zuspieler: '));
    const gesamt = ablauf.reduce((a, p) => a + p.dauer, 0);
    e.push({ punkt: 'Ablaufplan', art: 'ablauf', status: fehlt.length ? 'rot' : 'gruen', info: fehlt.length ? `${fehlt.length} Punkt(e) ohne gültige Szene` : `${ablauf.length} Punkte · ${fmtDauer(gesamt)} min` });
  }
  if (nurAufnahme) e.push({ punkt: 'Ziel', status: 'gruen', info: 'Aufnahme auf diesem Rechner' });
  else {
    const svc = await obs.call('GetStreamServiceSettings');
    const key = svc.streamServiceSettings?.key;
    e.push({ punkt: 'Stream-Ziel', status: key ? 'gruen' : 'rot', info: key ? (svc.streamServiceSettings.server || svc.streamServiceSettings.service) : 'kein Stream-Key' });
  }
  return e;
}

// ---------- Live: Bildmischer-Ersatz ----------
async function uebergangWaehlen(obs, art) {
  const { transitions } = await obs.call('GetSceneTransitionList');
  const t = transitions.find((x) => x.transitionKind === (art === 'auto' ? 'fade_transition' : 'cut_transition'));
  if (t) await obs.call('SetCurrentSceneTransition', { transitionName: t.transitionName });
  if (art === 'auto') await obs.call('SetCurrentSceneTransitionDuration', { transitionDuration: 300 }).catch(() => {});
}
async function schalten(obs, szene) { await obs.call('SetCurrentProgramScene', { sceneName: szene }); }

// ---------- Autopilot: Kamera folgt Sprecher ----------
// Wer spricht, kommt ins Bild. Entscheidet nur aus den Pegeln, die OBS ohnehin schickt,
// funktioniert also mit jedem Mikro. Werte sind eigene Festlegung, angelehnt an übliche
// Automatik-Mischer: Ein Wechsel braucht eine Bestätigungszeit, jede Einstellung eine Mindest-Standzeit.
const REGIE = {
  schwelleDb: -42,     // ab hier zählt ein Mikro als „spricht“ (RMS über 1 s, nach Filterkette)
  vorsprungDb: 6,      // so viel lauter als die anderen muss ein Sprecher sein
  bestaetigenMs: 1200, // so lange muss jemand allein sprechen, bevor geschnitten wird
  totaleMs: 2500,      // so lange müssen mehrere gleichzeitig sprechen für die Totale
  haltenMs: 4000,      // Mindest-Standzeit jeder Einstellung
};
class SprecherRegie {
  // zuordnung: { 'Mikrofon 1': 'Vollbild Kamera 1', … }, totale: Szene für „mehrere sprechen“ oder null
  constructor({ zuordnung, totale = null, werte = REGIE }) { Object.assign(this, { zuordnung, totale, w: werte }); this.kandidat = null; this.seit = 0; this.letzterSchnitt = 0; }
  // pegel: { mikro: dB }, programm: aktuelle Szene, jetzt: ms. Liefert { szene, grund } oder null.
  schritt(pegel, programm, jetzt) {
    const { w } = this;
    const aktiv = Object.entries(pegel).filter(([m, db]) => this.zuordnung[m] && db > w.schwelleDb).sort((a, b) => b[1] - a[1]);
    let ziel = null, grund = '';
    if (aktiv.length === 1 || (aktiv.length > 1 && aktiv[0][1] - aktiv[1][1] >= w.vorsprungDb)) { ziel = this.zuordnung[aktiv[0][0]]; grund = `${aktiv[0][0]} spricht`; }
    else if (aktiv.length > 1 && this.totale) { ziel = this.totale; grund = 'mehrere sprechen'; }
    if (!ziel || ziel === programm) { this.kandidat = null; return null; } // niemand spricht: Bild bleibt
    if (ziel !== this.kandidat) { this.kandidat = ziel; this.seit = jetzt; return null; }
    const noetig = ziel === this.totale ? w.totaleMs : w.bestaetigenMs;
    if (jetzt - this.seit < noetig || jetzt - this.letzterSchnitt < w.haltenMs) return null;
    this.letzterSchnitt = jetzt; this.kandidat = null;
    return { szene: ziel, grund };
  }
  geschnitten(jetzt) { this.letzterSchnitt = jetzt; this.kandidat = null; }
}
// Totale: eine Aufteilung, in der möglichst viele der Sprecher-Kameras zu sehen sind
function totaleFinden(szenenInfo, kameras) {
  const vorrang = ['Halb / Halb', 'Nebeneinander, beschnitten', 'Drei nebeneinander', 'Eins groß, zwei klein', 'Zwei Drittel / Drittel'];
  const kand = Object.values(szenenInfo).filter((i) => i.vorlage).map((i) => {
    const sichtbar = new Set(felderVon(i.vorlage).map((f) => i.zu[f.slot]).filter((k) => kameras.includes(k)));
    return { name: i.name, n: sichtbar.size, rang: vorrang.indexOf(i.vorlage) < 0 ? 99 : vorrang.indexOf(i.vorlage) };
  }).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n || a.rang - b.rang);
  return kand[0]?.name || null;
}

// ---------- Sendeüberwachung ----------
// Bewertet zwei aufeinanderfolgende Messungen (GetStats + GetStreamStatus/GetRecordStatus).
// Grenzen: eigene Festlegung; OBS selbst zeigt ab etwa 1 % verworfener Bilder Gelb.
function technikBewerten(vorher, jetzt, { zielFps, stream }) {
  const d = (a, b) => Math.max(0, (jetzt[a] ?? 0) - (vorher?.[a] ?? 0));
  const anteil = (skip, total) => { const t = d(total); return t > 0 ? (d(skip) / t) * 100 : 0; };
  const netz = stream ? anteil('outputSkippedFrames', 'outputTotalFrames') : 0;
  const render = anteil('renderSkippedFrames', 'renderTotalFrames');
  const kodier = anteil('encSkippedFrames', 'encTotalFrames');
  const sek = vorher ? (jetzt.zeit - vorher.zeit) / 1000 : 0;
  const kbit = stream && sek > 0 ? Math.round((d('outputBytes') * 8) / 1000 / sek) : null;
  const p = [];
  if (stream && jetzt.outputReconnecting) p.push({ stufe: 'rot', was: 'netz', text: 'Verbindung zur Plattform abgerissen – OBS verbindet neu. Die Zuschauer sehen gerade nichts.' });
  else if (stream && (netz > 5 || (jetzt.outputCongestion ?? 0) > 0.8)) p.push({ stufe: 'rot', was: 'netz', text: `Netz zu langsam: ${netz.toFixed(1).replace('.', ',')} % der Bilder kommen nicht an. Tipp: per Kabel statt WLAN, nächstes Mal 720p30.` });
  else if (stream && (netz > 1 || (jetzt.outputCongestion ?? 0) > 0.4)) p.push({ stufe: 'gelb', was: 'netz', text: `Netz wird knapp: ${netz.toFixed(1).replace('.', ',')} % verworfene Bilder.` });
  if (kodier > 1) p.push({ stufe: kodier > 5 ? 'rot' : 'gelb', was: 'kodierung', text: `Rechner kommt beim Kodieren nicht hinterher (${kodier.toFixed(1).replace('.', ',')} % verworfen). Andere Programme schließen.` });
  if (render > 1) p.push({ stufe: render > 5 ? 'rot' : 'gelb', was: 'render', text: `Grafik überlastet: ${render.toFixed(1).replace('.', ',')} % der Bilder ausgelassen.` });
  if ((jetzt.cpuUsage ?? 0) > 85) p.push({ stufe: 'gelb', was: 'cpu', text: `Prozessor zu ${Math.round(jetzt.cpuUsage)} % ausgelastet.` });
  if (jetzt.activeFps && zielFps && jetzt.activeFps < zielFps * 0.95) p.push({ stufe: 'gelb', was: 'fps', text: `Nur ${jetzt.activeFps.toFixed(0)} statt ${zielFps} Bilder pro Sekunde.` });
  return { netz, render, kodier, kbit, cpu: jetzt.cpuUsage ?? null, fps: jetzt.activeFps ?? null, probleme: p, stufe: p.some((x) => x.stufe === 'rot') ? 'rot' : p.length ? 'gelb' : 'gruen' };
}
async function technikMessen(obs, stream) {
  const [s, o] = await Promise.all([obs.call('GetStats'), obs.call(stream ? 'GetStreamStatus' : 'GetRecordStatus')]);
  return {
    zeit: performance.now(), cpuUsage: s.cpuUsage, activeFps: s.activeFps,
    renderSkippedFrames: s.renderSkippedFrames, renderTotalFrames: s.renderTotalFrames,
    encSkippedFrames: s.outputSkippedFrames, encTotalFrames: s.outputTotalFrames,
    outputSkippedFrames: o.outputSkippedFrames, outputTotalFrames: o.outputTotalFrames, outputBytes: o.outputBytes,
    outputCongestion: o.outputCongestion, outputReconnecting: o.outputReconnecting,
  };
}

// ---------- Zeitkonto im Ablaufplan ----------
// Positiv = hinter dem Plan. Grundlage: Summe der geplanten Dauern bis zum aktuellen Punkt.
function zeitkonto(plan, idx, seitPlanStart, imPunkt) {
  const geplantDavor = plan.slice(0, Math.max(0, idx)).reduce((a, p) => a + p.dauer, 0);
  const p = plan[idx];
  const soll = geplantDavor + (p ? Math.min(imPunkt, p.dauer) : 0);
  const restGeplant = (p ? Math.max(0, p.dauer - imPunkt) : 0) + plan.slice(idx + 1).reduce((a, x) => a + x.dauer, 0);
  return { konto: Math.round(seitPlanStart - soll), restGeplant: Math.round(restGeplant) };
}

// ---------- Ausgabe starten: erst „live“, wenn OBS es bestätigt ----------
// StartStream gelingt in OBS sofort, auch wenn der Server gar nicht erreichbar ist – der Stream
// stoppt dann 0,3 s später wieder (so im Test mit OBS 30 beobachtet). Darum auf das Ereignis warten.
function ausgabeStarten(obs, stream, { timeoutMs = 15000 } = {}) {
  const ereignis = stream ? 'StreamStateChanged' : 'RecordStateChanged';
  return new Promise((resolve, reject) => {
    let fertig = false;
    const ende = (fehler) => { if (fertig) return; fertig = true; obs.off(ereignis, h); clearTimeout(t); fehler ? reject(new Error(fehler)) : resolve(); };
    const h = ({ outputState }) => {
      if (outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED') ende();
      if (outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED') ende(stream
        ? 'OBS konnte keine Verbindung zum Server aufbauen. Bitte Server-Adresse und Stream-Key prüfen – und ob die Plattform Livestreams für den Kanal schon freigeschaltet hat.'
        : 'Die Aufnahme ließ sich nicht starten. Ist auf dem Rechner genug Speicherplatz und der Aufnahmeordner beschreibbar?');
    };
    obs.on(ereignis, h);
    const t = setTimeout(() => ende(stream ? 'Der Server hat nach 15 Sekunden nicht geantwortet. Netzverbindung prüfen.' : 'Die Aufnahme hat nach 15 Sekunden nicht begonnen.'), timeoutMs);
    obs.call(stream ? 'StartStream' : 'StartRecord').catch((e) => ende(e.message || String(e)));
  });
}

// ---------- Übersprechen: Wie laut kommt jede Person in den anderen Mikros an? ----------
// Gesprächsprobe: Die Leute reden einfach abwechselnd. Für jeden 400-ms-Block zählt der lauteste
// Sprecher; die anderen Mikros werden relativ zu ihm gemessen. Blöcke, in denen zwei gleichzeitig reden,
// liegen nahe 0 dB und zählen nicht (Abstand unter 3 dB); von den übrigen gilt der Median. Gibt es kaum
// solche Blöcke, sind die Mikros nicht trennbar → Median aller Blöcke (klein → Rot).
// Gemessen wird nach der Filterkette – so, wie die Kamera-Automatik es sieht (Rauschunterdrückung inklusive).
function gespraechsprobe(obs, mikros, dauerMs, onBlock) {
  return new Promise((resolve) => {
    const bloecke = []; let akt = {}, n = 0;
    const h = ({ inputs }) => {
      for (const i of inputs) if (mikros.includes(i.inputName)) { const k = i.inputLevelsMul; (akt[i.inputName] ||= []).push(k.length ? k.reduce((a, c) => a + c[0] * c[0], 0) / k.length : 0); }
      if (++n % 8 === 0) {
        const b = Object.fromEntries(mikros.map((m) => { const f = akt[m] || []; const p = f.length ? f.reduce((a, x) => a + x, 0) / f.length : 0; return [m, p > 0 ? 10 * Math.log10(p) : -100]; }));
        bloecke.push(b); akt = {}; onBlock?.(b);
      }
    };
    obs.on('InputVolumeMeters', h);
    setTimeout(() => { obs.off('InputVolumeMeters', h); resolve(bloecke); }, dauerMs);
  });
}
function uebersprechenAuswerten(bloecke, mikros, schwelle = REGIE.schwelleDb) {
  const werte = {}, gesprochen = Object.fromEntries(mikros.map((m) => [m, 0]));
  for (const b of bloecke) {
    const s = mikros.map((m) => [m, b[m] ?? -100]).sort((x, y) => y[1] - x[1]);
    if (s[0][1] < schwelle) continue;
    gesprochen[s[0][0]]++;
    for (const [m, v] of s.slice(1)) (werte[`${s[0][0]}→${m}`] ||= []).push(Math.max(v, -60) - s[0][1]);
  }
  const median = (a) => { const x = [...a].sort((p, q) => p - q); return x[Math.floor((x.length - 1) / 2)]; };
  const schaetzen = (v) => { const solo = v.filter((d) => d <= -3); return solo.length >= Math.max(3, v.length * 0.2) ? median(solo) : median(v); };
  const paare = Object.fromEntries(Object.entries(werte).filter(([, v]) => v.length >= 3).map(([k, v]) => [k, +schaetzen(v).toFixed(1)]));
  const fehlt = mikros.filter((m) => gesprochen[m] < 3);
  const abstand = Object.keys(paare).length ? +Math.min(...Object.values(paare).map((v) => -v)).toFixed(1) : null;
  // Vorsprung der Automatik: 3 dB Reserve unter dem gemessenen Abstand, höchstens 6 dB (Standard), mindestens 2 dB.
  // Unter 5 dB Abstand ist die Unterscheidung unsicher (eigene Festlegung).
  const vorsprung = abstand === null ? REGIE.vorsprungDb : clamp(Math.floor(abstand - 3), 2, REGIE.vorsprungDb);
  const stufe = fehlt.length || abstand === null ? 'gelb' : abstand < 5 ? 'rot' : abstand < 9 ? 'gelb' : 'gruen';
  return { paare, abstand, vorsprung, fehlt, gesprochen, stufe, datum: new Date().toISOString() };
}

// ---------- System Usability Scale (Brooke 1996), deutsche Fassung nach Rummel et al. (SAP, gemeinfrei) ----------
// Wortlaut vor dem Test mit der verwendeten Vorlage abgleichen. Auswertung: ungerade Items (Antwort − 1),
// gerade Items (5 − Antwort), Summe × 2,5 → 0 … 100. Mittelwert vieler Studien liegt bei etwa 68.
const SUS_ITEMS = [
  'Ich denke, dass ich das System gerne häufig benutzen würde.',
  'Ich fand das System unnötig komplex.',
  'Ich fand das System einfach zu benutzen.',
  'Ich glaube, ich würde die Hilfe einer technisch versierten Person benötigen, um das System benutzen zu können.',
  'Ich fand, die verschiedenen Funktionen in diesem System waren gut integriert.',
  'Ich denke, das System enthielt zu viele Inkonsistenzen.',
  'Ich kann mir vorstellen, dass die meisten Menschen den Umgang mit diesem System sehr schnell lernen.',
  'Ich fand das System sehr umständlich zu nutzen.',
  'Ich fühlte mich bei der Benutzung des Systems sehr sicher.',
  'Ich musste eine Menge lernen, bevor ich anfangen konnte, das System zu verwenden.',
];
const SUS_SKALA = ['Stimme überhaupt nicht zu', 'Stimme nicht zu', 'Weder noch', 'Stimme zu', 'Stimme voll zu'];
function susAuswerten(antworten) {
  if (antworten.length !== 10 || antworten.some((a) => !(a >= 1 && a <= 5))) return null;
  return antworten.reduce((s, a, i) => s + (i % 2 === 0 ? a - 1 : 5 - a), 0) * 2.5;
}

// ---------- Aufgaben für den Nutzungstest (Testleiter-Modus) ----------
// pruefe(Z) erkennt automatisch, ob die Aufgabe erledigt ist; Testleitung kann auch von Hand weiterschalten.
const AUFGABEN = {
  vorlesung: {
    titel: 'Vorlesung aufzeichnen',
    liste: [
      ['Verbinde den Assistenten mit OBS.', (Z) => !!Z.obs],
      ['Richte deine Kamera, den Bildschirm mit deinen Folien und dein Mikrofon ein.', (Z) => Z.angewendet.has(1) && Z.kameras.some((k) => k.typ === 'bildschirm')],
      ['Miss deinen Ton ein.', (Z) => Z.mikros.some((m) => m.ton)],
      ['Lege eine Bildaufteilung an, in der deine Folien groß und du klein zu sehen bist.', (Z) => Object.values(Z.szenenInfo).some((i) => i.vorlage && felderVon(i.vorlage)[0].w === 1 && Z.kameras.some((k) => k.typ === 'bildschirm' && k.rolle === i.zu.A))],
      ['Füge ein Logo ein.', (Z) => !!Z.grafik],
      ['Lege einen Ablaufplan für eine Vorlesung an.', (Z) => Z.angewendet.has(6) && Z.ablauf.length > 0],
      ['Starte die Aufnahme (nur aufnehmen, nicht streamen).', (Z) => !!Z.liveStart],
      ['Gehe im Ablaufplan zum nächsten Punkt.', (Z) => Z.live.idx >= 1],
      ['Schalte kurz alle Mikrofone stumm und dann wieder an.', (Z, seit) => Z.proto.filter((x) => x.aktion === 'alle_stumm' && x.t >= seit).length >= 2],
      ['Beende die Aufnahme.', (Z) => Z.schritt === 9],
    ],
  },
  talk: {
    titel: 'Talk mit Gast streamen',
    liste: [
      ['Verbinde den Assistenten mit OBS.', (Z) => !!Z.obs],
      ['Richte zwei Kameras und zwei Mikrofone ein – jedes Mikro gehört zu einer Kamera.', (Z) => Z.angewendet.has(1) && Z.mikros.filter((m) => m.kamera).length >= 2],
      ['Miss beide Mikrofone ein.', (Z) => Z.mikros.length >= 2 && Z.mikros.every((m) => m.ton)],
      ['Lege Bildaufteilungen an und füge Bauchbinden mit euren Namen ein.', (Z) => Z.szenen.length > 2 && !!Z.bb],
      ['Lege einen Ablaufplan für einen Talk an.', (Z) => Z.angewendet.has(6) && Z.ablauf.length > 0],
      ['Geh live.', (Z) => !!Z.liveStart],
      ['Lass die Kamera dem Sprecher folgen.', (Z) => !!Z.live.regieAn],
      ['Spiel den Werbeclip ab.', (Z) => !!Z.program?.startsWith('Zuspieler: ')],
      ['Beende die Sendung.', (Z) => Z.schritt === 9],
    ],
  },
};
