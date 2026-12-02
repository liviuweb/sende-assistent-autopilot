// =====================================================================
// Simuliertes OBS Studio für die Demo.
// Versteht dieselben obs-websocket-v5-Befehle, die der Assistent auch an
// ein echtes OBS schickt, hält einen Zustand (Szenen, Quellen, Filter,
// Lautstärke, Medienwiedergabe, Stream) und zeichnet Programmbild und Quellen selbst.
// =====================================================================
class FakeOBS {
  constructor() {
    this.isFake = true;
    this.listeners = {};
    this.nextId = 1;
    this.t0 = performance.now();
    this.s = {
      video: { baseWidth: 1280, baseHeight: 720, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 },
      scenes: new Map([['Szene', { items: [] }]]),
      inputs: new Map(),
      program: 'Szene',
      transitions: [
        { transitionName: 'Schnitt', transitionKind: 'cut_transition', transitionFixed: true },
        { transitionName: 'Überblenden', transitionKind: 'fade_transition', transitionFixed: false },
      ],
      transition: 'Überblenden',
      transitionMs: 300,
      fade: null, // { from, start }
      stream: { streamServiceType: 'rtmp_common', streamServiceSettings: {} },
      streaming: false, recording: false, streamStart: 0,
    };
    this.images = new Map(); // Dateipfad -> Image (für Logos)
    this.media = new Map(); // Dateipfad -> { dauer, kurve (LUFS je 100 ms), look, titel }
    this.feedCanvas = new Map();
    this.env = new Map(); // Hüllkurven für Ducking
    this.devices = {
      video: [
        ['Logitech HD Pro Webcam C920', 'c920'],
        ['Integrierte Kamera', 'integrated'],
        ['Elgato Cam Link 4K (Camcorder per HDMI)', 'camlink'],
        ['OBS Virtual Camera', 'virtualcam'],
      ],
      audio: [
        ['Standard', 'default'],
        ['Mikrofon (RØDE NT-USB Mini)', 'ntusb'],
        ['Mikrofon (Realtek(R) Audio)', 'realtek'],
        ['Line In (Sennheiser EW-D Empfänger)', 'ewd'],
      ],
    };
    this.meterTimer = null;
    this.tLetzt = performance.now();
  }

  // ---------- Ereignisse ----------
  on(ev, fn) { (this.listeners[ev] ||= new Set()).add(fn); }
  off(ev, fn) { this.listeners[ev]?.delete(fn); }
  emit(ev, data) { this.listeners[ev]?.forEach((fn) => fn(data)); }

  async connect() {
    await sleep(350);
    this.meterTimer = setInterval(() => this.tick(), 50);
    return { obsWebSocketVersion: '5.5.2', negotiatedRpcVersion: 1 };
  }
  async disconnect() { clearInterval(this.meterTimer); this.emit('ConnectionClosed', {}); }

  err(code, message) { const e = new Error(message); e.code = code; throw e; }
  need(cond, code, msg) { if (!cond) this.err(code, msg); }
  inp(name) { const i = this.s.inputs.get(name); this.need(i, 600, `Quelle "${name}" nicht gefunden`); return i; }

  // ---------- Befehle ----------
  async call(type, d = {}) {
    await sleep(8 + Math.random() * 18); // Netzwerk-/Verarbeitungszeit wie lokal
    const s = this.s;
    switch (type) {
      case 'GetVersion':
        return { obsVersion: '30.2.3', obsWebSocketVersion: '5.5.2', rpcVersion: 1, platform: 'windows', platformDescription: 'Windows 11 (Simulation)', availableRequests: [] };
      case 'GetVideoSettings': return { ...s.video };
      case 'SetVideoSettings':
        this.need(!s.streaming && !s.recording, 503, 'Ausgabe aktiv');
        Object.assign(s.video, d); return {};
      case 'GetInputKindList':
        return { inputKinds: ['dshow_input', 'wasapi_input_capture', 'wasapi_output_capture', 'monitor_capture', 'image_source', 'color_source_v3', 'browser_source', 'ffmpeg_source', 'text_gdiplus_v3'] };
      case 'GetSceneList':
        return { currentProgramSceneName: s.program, currentPreviewSceneName: null, scenes: [...s.scenes.keys()].reverse().map((n, i) => ({ sceneName: n, sceneIndex: i })) };
      case 'CreateScene':
        this.need(!s.scenes.has(d.sceneName) && !s.inputs.has(d.sceneName), 601, `Quelle "${d.sceneName}" existiert bereits`);
        s.scenes.set(d.sceneName, { items: [] }); return { sceneUuid: uuid() };
      case 'RemoveScene':
        this.need(s.scenes.has(d.sceneName), 600, 'Szene nicht gefunden');
        s.scenes.delete(d.sceneName);
        for (const sc of s.scenes.values()) sc.items = sc.items.filter((it) => it.sourceName !== d.sceneName);
        if (s.program === d.sceneName) s.program = [...s.scenes.keys()][0]; return {};
      case 'GetInputList':
        return { inputs: [...s.inputs.entries()].map(([n, i]) => ({ inputName: n, inputKind: i.kind, unversionedInputKind: i.kind })) };
      case 'CreateInput': {
        this.need(s.scenes.has(d.sceneName), 600, 'Szene nicht gefunden');
        this.need(!s.inputs.has(d.inputName) && !s.scenes.has(d.inputName), 601, `Quelle "${d.inputName}" existiert bereits`);
        const i = { kind: d.inputKind, settings: { ...(d.inputSettings || {}) }, filters: [], muted: false, volDb: 0, born: performance.now() };
        if (d.inputKind === 'ffmpeg_source') { i.cursor = 0; i.state = this.media.has(i.settings.local_file) ? 'OBS_MEDIA_STATE_PLAYING' : 'OBS_MEDIA_STATE_ERROR'; }
        s.inputs.set(d.inputName, i);
        const id = this.nextId++;
        s.scenes.get(d.sceneName).items.push({ sceneItemId: id, sourceName: d.inputName, enabled: d.sceneItemEnabled !== false, t: this.defaultTransform(d.inputName) });
        return { inputUuid: uuid(), sceneItemId: id };
      }
      case 'RemoveInput':
        this.inp(d.inputName);
        s.inputs.delete(d.inputName);
        for (const sc of s.scenes.values()) sc.items = sc.items.filter((it) => it.sourceName !== d.inputName);
        return {};
      case 'SetInputName': {
        const i = this.inp(d.inputName);
        this.need(!s.inputs.has(d.newInputName), 601, 'Name belegt');
        s.inputs.delete(d.inputName); s.inputs.set(d.newInputName, i);
        for (const sc of s.scenes.values()) sc.items.forEach((it) => { if (it.sourceName === d.inputName) it.sourceName = d.newInputName; });
        return {};
      }
      case 'GetInputSettings': { const i = this.inp(d.inputName); return { inputKind: i.kind, inputSettings: { ...i.settings } }; }
      case 'SetInputSettings': { const i = this.inp(d.inputName); Object.assign(i.settings, d.inputSettings); return {}; }
      case 'GetInputPropertiesListPropertyItems': {
        const i = this.inp(d.inputName);
        const list = i.kind === 'dshow_input' ? this.devices.video : this.devices.audio;
        return { propertyItems: list.map(([n, v]) => ({ itemName: n, itemValue: v, itemEnabled: true })) };
      }
      case 'GetInputMute': return { inputMuted: this.inp(d.inputName).muted };
      case 'SetInputMute': { const i = this.inp(d.inputName); i.muted = !!d.inputMuted; this.emit('InputMuteStateChanged', { inputName: d.inputName, inputMuted: i.muted }); return {}; }
      case 'GetInputVolume': { const i = this.inp(d.inputName); return { inputVolumeDb: i.volDb, inputVolumeMul: Math.pow(10, i.volDb / 20) }; }
      case 'SetInputVolume': {
        const i = this.inp(d.inputName);
        i.volDb = d.inputVolumeDb !== undefined ? d.inputVolumeDb : (d.inputVolumeMul > 0 ? 20 * Math.log10(d.inputVolumeMul) : -100);
        this.need(i.volDb <= 26, 402, 'Lautstärke über 26 dB'); return {};
      }
      case 'CreateSourceFilter': {
        const i = this.inp(d.sourceName);
        this.need(!i.filters.some((f) => f.filterName === d.filterName), 601, 'Filter existiert bereits');
        i.filters.push({ filterName: d.filterName, filterKind: d.filterKind, filterSettings: { ...(d.filterSettings || {}) }, filterEnabled: true }); return {};
      }
      case 'GetSourceFilterList': return { filters: this.inp(d.sourceName).filters.map((f, k) => ({ ...f, filterIndex: k })) };
      case 'SetSourceFilterSettings': {
        const f = this.inp(d.sourceName).filters.find((x) => x.filterName === d.filterName); this.need(f, 600, 'Filter nicht gefunden');
        f.filterSettings = d.overlay === false ? { ...d.filterSettings } : { ...f.filterSettings, ...d.filterSettings }; return {};
      }
      case 'RemoveSourceFilter': { const i = this.inp(d.sourceName); i.filters = i.filters.filter((f) => f.filterName !== d.filterName); return {}; }
      case 'TriggerMediaInputAction': {
        const i = this.inp(d.inputName); this.need(i.kind === 'ffmpeg_source', 604, 'Keine Medienquelle');
        if (i.state === 'OBS_MEDIA_STATE_ERROR') return {};
        const a = d.mediaAction.replace('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_', '');
        if (a === 'RESTART') { i.cursor = 0; i.state = 'OBS_MEDIA_STATE_PLAYING'; this.emit('MediaInputPlaybackStarted', { inputName: d.inputName }); }
        if (a === 'PLAY') i.state = 'OBS_MEDIA_STATE_PLAYING';
        if (a === 'PAUSE') i.state = 'OBS_MEDIA_STATE_PAUSED';
        if (a === 'STOP') { i.state = 'OBS_MEDIA_STATE_STOPPED'; i.cursor = 0; }
        return {};
      }
      case 'GetMediaInputStatus': {
        const i = this.inp(d.inputName); const m = this.media.get(i.settings.local_file);
        return { mediaState: i.state, mediaDuration: m ? m.dauer * 1000 : null, mediaCursor: m ? Math.round(i.cursor * 1000) : null };
      }
      case 'CreateSceneItem': {
        const sc = s.scenes.get(d.sceneName); this.need(sc, 600, 'Szene nicht gefunden');
        this.need(s.inputs.has(d.sourceName) || s.scenes.has(d.sourceName), 600, 'Quelle nicht gefunden');
        const id = this.nextId++;
        sc.items.push({ sceneItemId: id, sourceName: d.sourceName, enabled: d.sceneItemEnabled !== false, t: this.defaultTransform(d.sourceName) });
        return { sceneItemId: id };
      }
      case 'RemoveSceneItem': { const sc = s.scenes.get(d.sceneName); sc.items = sc.items.filter((it) => it.sceneItemId !== d.sceneItemId); return {}; }
      case 'GetSceneItemList': {
        const sc = s.scenes.get(d.sceneName); this.need(sc, 600, 'Szene nicht gefunden');
        return { sceneItems: sc.items.map((it, k) => ({ sceneItemId: it.sceneItemId, sourceName: it.sourceName, sceneItemEnabled: it.enabled, sceneItemIndex: k, isGroup: false, inputKind: s.inputs.get(it.sourceName)?.kind ?? null, sceneItemTransform: { ...it.t } })) };
      }
      case 'GetSceneItemTransform': { const it = this.item(d); return { sceneItemTransform: { ...it.t } }; }
      case 'SetSceneItemTransform': { const it = this.item(d); Object.assign(it.t, d.sceneItemTransform); return {}; }
      case 'SetSceneItemEnabled': { const it = this.item(d); it.enabled = d.sceneItemEnabled; return {}; }
      case 'SetSceneItemIndex': {
        const sc = s.scenes.get(d.sceneName); const it = this.item(d);
        sc.items = sc.items.filter((x) => x !== it); sc.items.splice(d.sceneItemIndex, 0, it); return {};
      }
      case 'GetCurrentProgramScene': return { currentProgramSceneName: s.program, sceneName: s.program };
      case 'SetCurrentProgramScene':
        this.need(s.scenes.has(d.sceneName), 600, 'Szene nicht gefunden');
        if (d.sceneName !== s.program) {
          const tr = s.transitions.find((t) => t.transitionName === s.transition);
          s.fade = tr?.transitionKind === 'fade_transition' ? { from: s.program, start: performance.now() } : null;
          const alt = s.program; s.program = d.sceneName;
          this.aktivierung(alt, d.sceneName);
          this.emit('CurrentProgramSceneChanged', { sceneName: d.sceneName });
        }
        return {};
      case 'GetSceneTransitionList': return { currentSceneTransitionName: s.transition, currentSceneTransitionKind: s.transitions.find((t) => t.transitionName === s.transition).transitionKind, transitions: s.transitions.map((t) => ({ ...t })) };
      case 'SetCurrentSceneTransition':
        this.need(s.transitions.some((t) => t.transitionName === d.transitionName), 600, 'Übergang nicht gefunden');
        s.transition = d.transitionName; return {};
      case 'SetCurrentSceneTransitionDuration': s.transitionMs = d.transitionDuration; return {};
      case 'GetStreamServiceSettings': return JSON.parse(JSON.stringify(s.stream));
      case 'SetStreamServiceSettings': s.stream = { streamServiceType: d.streamServiceType, streamServiceSettings: { ...d.streamServiceSettings } }; return {};
      case 'GetStreamStatus': return { outputActive: s.streaming, outputReconnecting: !!s.reconnecting, outputDuration: s.streaming ? performance.now() - s.streamStart : 0, ...this.ausgabeZaehler(s.streaming) };
      case 'GetStats': {
        // Für die Vorführung „Netz wird langsam“: Stream verwirft Bilder, Engpass steigt
        const t = this.ausgabeZaehler(s.streaming || s.recording, false);
        return { cpuUsage: 18 + Math.random() * 8 + (this.netzProblem ? 6 : 0), memoryUsage: 512, activeFps: s.video.fpsNumerator - (Math.random() < 0.1 ? 0.2 : 0), averageFrameRenderTime: 2.1, renderSkippedFrames: 0, renderTotalFrames: t.outputTotalFrames, outputSkippedFrames: 0, outputTotalFrames: t.outputTotalFrames };
      }
      case 'StartStream': {
        // wie echtes OBS: Der Befehl gelingt sofort, ob die Verbindung steht, sagt erst das Ereignis.
        // Ein Key mit „falsch“ simuliert einen Server, der ablehnt.
        this.need(!s.streaming, 500, 'Stream läuft bereits');
        const ev = (st, aktiv) => this.emit('StreamStateChanged', { outputActive: aktiv, outputState: 'OBS_WEBSOCKET_OUTPUT_' + st });
        ev('STARTING', false);
        setTimeout(() => {
          if (!s.stream.streamServiceSettings.key || /falsch/i.test(s.stream.streamServiceSettings.key)) { ev('STOPPED', false); return; }
          s.streaming = true; s.streamStart = performance.now(); this._z = null; ev('STARTED', true);
        }, 300);
        return {};
      }
      case 'StopStream':
        this.emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPING' });
        s.streaming = false; s.reconnecting = false;
        setTimeout(() => this.emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' }), 200);
        return {};
      case 'StartRecord':
        this.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
        setTimeout(() => { s.recording = true; s.streamStart = performance.now(); this.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }); }, 200);
        return {};
      case 'StopRecord':
        s.recording = false;
        setTimeout(() => this.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: 'C:\\Users\\Studio\\Videos\\2026-11-20 14-02-11.mkv' }), 200);
        return { outputPath: 'C:\\Users\\Studio\\Videos\\2026-11-20 14-02-11.mkv' };
      case 'GetRecordStatus': return { outputActive: s.recording, outputDuration: s.recording ? performance.now() - s.streamStart : 0, ...this.ausgabeZaehler(s.recording, false), outputBytes: s.recording ? Math.round((performance.now() - s.streamStart) * 1000) : 0 };
      case 'GetSourceScreenshot': {
        const c = document.createElement('canvas');
        const w = d.imageWidth || 320; c.width = w; c.height = Math.round(w * 9 / 16);
        const ctx = c.getContext('2d');
        if (s.scenes.has(d.sourceName)) this.renderScene(ctx, d.sourceName, c.width, c.height);
        else { this.inp(d.sourceName); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); this.drawSource(ctx, d.sourceName, 0, 0, c.width, c.height); }
        return { imageData: c.toDataURL('image/' + (d.imageFormat || 'png')) };
      }
      default:
        this.err(204, `Simulation kennt den Befehl ${type} nicht`);
    }
  }

  // Bildzähler einer Ausgabe; bei Netzproblem gehen im Stream rund 4 % der Bilder verloren
  ausgabeZaehler(aktiv, netz = true) {
    if (!aktiv) return { outputSkippedFrames: 0, outputTotalFrames: 0, outputBytes: 0, outputCongestion: 0 };
    const jetzt = performance.now(), dt = (jetzt - (this._zLetzt || jetzt)) / 1000; this._zLetzt = jetzt;
    const z = (this._z ||= { total: 0, skip: 0, bytes: 0 });
    const bilder = dt * this.s.video.fpsNumerator; z.total += bilder; if (!this.s.reconnecting) z.bytes += dt * (this.netzProblem ? 2.4e6 : 6e6) / 8;
    if (this.netzProblem) z.skip += bilder * (0.03 + Math.random() * 0.03);
    return netz ? { outputSkippedFrames: Math.round(z.skip), outputTotalFrames: Math.round(z.total), outputBytes: Math.round(z.bytes), outputCongestion: this.netzProblem ? 0.55 + Math.random() * 0.2 : Math.random() * 0.05 } : { outputSkippedFrames: 0, outputTotalFrames: Math.round(z.total) };
  }
  // Vorführung: Verbindung zur Plattform reißt ab, OBS verbindet nach ms neu
  plattformWeg(ms = 6000) {
    if (!this.s.streaming) return;
    this.s.reconnecting = true;
    const ev = (st, aktiv) => this.emit('StreamStateChanged', { outputActive: aktiv, outputState: 'OBS_WEBSOCKET_OUTPUT_' + st });
    ev('RECONNECTING', false);
    setTimeout(() => { if (!this.s.streaming) return; this.s.reconnecting = false; ev('RECONNECTED', true); }, ms);
  }
  item(d) {
    const sc = this.s.scenes.get(d.sceneName); this.need(sc, 600, 'Szene nicht gefunden');
    const it = sc.items.find((x) => x.sceneItemId === d.sceneItemId); this.need(it, 600, 'Szenenelement nicht gefunden');
    return it;
  }
  // Medienquellen wie in OBS: „beim Aktivieren neu starten“ und „beim Deaktivieren schließen“
  aktivierung(alt, neu) {
    const namen = (sc) => new Set((this.s.scenes.get(sc)?.items || []).filter((i) => i.enabled).map((i) => i.sourceName));
    const vorher = namen(alt), nachher = namen(neu);
    for (const [n, i] of this.s.inputs) {
      if (i.kind !== 'ffmpeg_source' || i.state === 'OBS_MEDIA_STATE_ERROR') continue;
      if (nachher.has(n) && !vorher.has(n) && i.settings.restart_on_activate) { i.cursor = 0; i.state = 'OBS_MEDIA_STATE_PLAYING'; this.emit('MediaInputPlaybackStarted', { inputName: n }); }
      if (vorher.has(n) && !nachher.has(n) && i.settings.close_when_inactive) { i.state = 'OBS_MEDIA_STATE_STOPPED'; i.cursor = 0; }
    }
  }
  srcSize(name) {
    if (this.s.scenes.has(name)) return [this.s.video.baseWidth, this.s.video.baseHeight];
    const i = this.s.inputs.get(name);
    if (!i) return [0, 0];
    if (i.kind === 'image_source') { const img = this.images.get(i.settings.file); return img ? [img.naturalWidth, img.naturalHeight] : [400, 160]; }
    if (i.kind === 'color_source_v3') return [i.settings.width || 1920, i.settings.height || 1080];
    if (/^text_/.test(i.kind)) { const sz = i.settings.font?.size || 32; return [Math.max(1, Math.round(String(i.settings.text || ' ').length * sz * 0.56)), Math.round(sz * 1.2)]; }
    if (i.kind === 'ffmpeg_source') { const m = this.media.get(i.settings.local_file); return m?.look ? [1920, 1080] : [0, 0]; }
    if (isVideoKind(i.kind)) return [1920, 1080];
    return [0, 0];
  }
  defaultTransform(name) {
    const [w, h] = this.srcSize(name);
    return { positionX: 0, positionY: 0, alignment: 5, rotation: 0, scaleX: 1, scaleY: 1, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, boundsType: 'OBS_BOUNDS_NONE', boundsAlignment: 0, boundsWidth: 0, boundsHeight: 0, sourceWidth: w, sourceHeight: h, width: w, height: h };
  }

  // ---------- Ton ----------
  // Sprachähnlicher Pegel: Silben, Pausen. Ohne Filter liegen die Spitzen bei etwa −25 dBFS.
  rawLevelDb(name, t, ohneGespraech = false) {
    const seed = [...name].reduce((a, c) => a + c.charCodeAt(0), 0);
    const syl = Math.sin(t * 7.3 + seed) * Math.sin(t * 2.1 + seed * 0.3);
    // Gesprächsmodus: Die Mikros wechseln sich ab (je slot s), ab und zu reden alle.
    // Wer nicht spricht, hört den Sprecher trotzdem leise mit (Übersprechen, Standard 14 dB darunter).
    if (this.gespraech && !ohneGespraech && /^Mikrofon \d/.test(name)) {
      const mikros = [...this.s.inputs.keys()].filter((n) => /^Mikrofon \d/.test(n)).sort();
      const slot = Math.floor((t - (this.gespraechStart || 0)) / (this.gespraechSlot || 7)) % (mikros.length + 1);
      if (slot < mikros.length && mikros[slot] !== name) return Math.max(-58 + Math.random() * 4, this.rawLevelDb(mikros[slot], t, true) - (this.uebersprechen ?? 14));
    }
    const pause = Math.sin(t * 0.55 + seed) > 0.82;
    if (pause) return -58 + Math.random() * 4;
    return -31 + Math.abs(syl) * 6 + Math.random() * 2.2 + (seed % 3) * 1.5;
  }
  // Filterkette auf einen Pegel anwenden (Spitze in dBFS). Ducking über Sidechain.
  processedDb(inp, db, name) {
    for (const f of inp.filters) {
      if (!f.filterEnabled) continue;
      const fs = f.filterSettings;
      if (f.filterKind.startsWith('noise_suppress') && db < -50) db -= 22;
      if (f.filterKind === 'compressor_filter') {
        if (fs.sidechain_source) {
          const env = this.env.get(`${name}|${fs.sidechain_source}`) ?? 0;
          db -= env;
        } else if (db > fs.threshold) db = fs.threshold + (db - fs.threshold) / fs.ratio + (fs.output_gain || 0);
      }
      if (f.filterKind === 'gain_filter') db += fs.db;
      if (f.filterKind === 'limiter_filter') db = Math.min(db, fs.threshold);
    }
    return db;
  }
  tick() {
    const jetzt = performance.now(), dt = (jetzt - this.tLetzt) / 1000; this.tLetzt = jetzt;
    // Medien weiterlaufen lassen
    for (const [n, i] of this.s.inputs) {
      if (i.kind !== 'ffmpeg_source' || i.state !== 'OBS_MEDIA_STATE_PLAYING') continue;
      const m = this.media.get(i.settings.local_file); if (!m) continue;
      i.cursor += dt;
      if (i.cursor >= m.dauer) {
        if (i.settings.looping) i.cursor %= m.dauer;
        else { i.cursor = m.dauer; i.state = 'OBS_MEDIA_STATE_ENDED'; this.emit('MediaInputPlaybackEnded', { inputName: n }); }
      }
    }
    this.emitMeters();
  }
  // Rohpegel (Spitze, dBFS) und RMS-Abstand einer Tonquelle zum Zeitpunkt t
  rohpegel(name, inp, t) {
    if (inp.kind === 'ffmpeg_source') {
      const m = this.media.get(inp.settings.local_file);
      if (!m || inp.state !== 'OBS_MEDIA_STATE_PLAYING') return null;
      const l = m.kurve[Math.min(m.kurve.length - 1, Math.floor(inp.cursor * 10))] ?? -100;
      if (l < -69) return null;
      return { peak: l + 9 + Math.random() * 1.5, crest: 9 };
    }
    return { peak: this.rawLevelDb(name, t) + (name === 'Mikrofon 2' ? this.rohOffset || 0 : 0), crest: 10 };
  }
  emitMeters() {
    const t = (performance.now() - this.t0) / 1000;
    const inputs = [];
    const aktiv = new Set((this.s.scenes.get(this.s.program)?.items || []).filter((it) => it.enabled).map((it) => it.sourceName));
    const ausgang = new Map();
    // zuerst Mikros (Sidechain-Quellen), dann der Rest
    const liste = [...this.s.inputs].filter(([n, i]) => isAudioKind(i.kind) && aktiv.has(n)).sort(([, a], [, b]) => (a.kind === 'ffmpeg_source') - (b.kind === 'ffmpeg_source'));
    for (const [name, inp] of liste) {
      // Hüllkurven für Ducking nachführen
      for (const f of inp.filters.filter((x) => x.filterKind === 'compressor_filter' && x.filterSettings.sidechain_source)) {
        const sc = ausgang.get(f.filterSettings.sidechain_source) ?? -100, fs = f.filterSettings;
        const ziel = sc > fs.threshold ? (sc - fs.threshold) * (1 - 1 / fs.ratio) : 0;
        const k = `${name}|${fs.sidechain_source}`, alt = this.env.get(k) ?? 0;
        this.env.set(k, ziel > alt ? alt + (ziel - alt) * 0.5 : alt + (ziel - alt) * 0.08);
      }
      const r = this.rohpegel(name, inp, t);
      if (!r || inp.muted) { inputs.push({ inputName: name, inputLevelsMul: [[0, 0, 0], [0, 0, 0]] }); ausgang.set(name, -100); continue; }
      const out = Math.min(0, this.processedDb(inp, r.peak, name) + inp.volDb);
      ausgang.set(name, out);
      const m = Math.pow(10, out / 20), rms = Math.pow(10, (out - r.crest) / 20), roh = Math.pow(10, r.peak / 20);
      inputs.push({ inputName: name, inputLevelsMul: [[rms, m, roh], [rms * 0.97, m * 0.97, roh]] });
    }
    this.emit('InputVolumeMeters', { inputs });
  }

  // ---------- Bild ----------
  feed(name) {
    // jede Videoquelle bekommt ein eigenes, animiertes Bild (640x360)
    let c = this.feedCanvas.get(name);
    if (!c) { c = document.createElement('canvas'); c.width = 640; c.height = 360; this.feedCanvas.set(name, c); }
    const inp = this.s.inputs.get(name); const t = (performance.now() - this.t0) / 1000;
    const ctx = c.getContext('2d');
    if (inp.kind === 'monitor_capture') drawSlides(ctx, 640, 360, t);
    else if (inp.kind === 'ffmpeg_source') drawClip(ctx, 640, 360, inp, this.media.get(inp.settings.local_file));
    else drawCameraFeed(ctx, 640, 360, t, inp, name);
    return c;
  }
  drawSource(ctx, name, x, y, w, h, crop = {}) {
    if (this.s.scenes.has(name)) { // verschachtelte Szene (z. B. Bauchbinde): ohne schwarzen Hintergrund
      const tmp = document.createElement('canvas'); tmp.width = Math.max(1, Math.round(w)); tmp.height = Math.max(1, Math.round(h));
      this.renderScene(tmp.getContext('2d'), name, tmp.width, tmp.height, 1, true); ctx.drawImage(tmp, x, y, w, h); return;
    }
    const inp = this.s.inputs.get(name); if (!inp) return;
    if (inp.kind === 'dshow_input' && !inp.settings.video_device_id) return; // Kamera abgezogen: schwarz
    if (inp.kind === 'color_source_v3') { ctx.fillStyle = abgr(inp.settings.color ?? 0xffffffff); ctx.fillRect(x, y, w, h); return; }
    if (/^text_/.test(inp.kind)) {
      const col = inp.settings.color ?? inp.settings.color1 ?? 0xffffffff;
      ctx.fillStyle = abgr(col); ctx.textBaseline = 'top';
      ctx.font = `${inp.settings.font?.style === 'Bold' ? 700 : 400} ${h / 1.2}px "IBM Plex Sans", Arial, sans-serif`;
      ctx.fillText(inp.settings.text || '', x, y + h * 0.05, w); return;
    }
    if (inp.kind === 'ffmpeg_source') { const m = this.media.get(inp.settings.local_file); if (!m?.look || inp.state === 'OBS_MEDIA_STATE_STOPPED') return; }
    if (isVideoKind(inp.kind) || inp.kind === 'ffmpeg_source') {
      const f = this.feed(name); const sx = (crop.l || 0) / 1920 * 640, sr = (crop.r || 0) / 1920 * 640;
      const sy = (crop.t || 0) / 1080 * 360, sb = (crop.b || 0) / 1080 * 360;
      ctx.drawImage(f, sx, sy, 640 - sx - sr, 360 - sy - sb, x, y, w, h);
    } else if (inp.kind === 'image_source') {
      const img = this.images.get(inp.settings.file);
      if (img && img.complete) ctx.drawImage(img, x, y, w, h);
      else { ctx.fillStyle = '#c33'; ctx.fillRect(x, y, w, h); }
    }
  }
  itemRect(it) {
    // Rechteck in Leinwand-Pixeln (Basisauflösung), Ausrichtung links oben
    const t = it.t; const [sw0, sh0] = this.srcSize(it.sourceName);
    const sw = sw0 - (t.cropLeft || 0) - (t.cropRight || 0), sh = sh0 - (t.cropTop || 0) - (t.cropBottom || 0);
    if (t.boundsType && t.boundsType !== 'OBS_BOUNDS_NONE') {
      const bw = t.boundsWidth, bh = t.boundsHeight;
      let w = bw, h = bh;
      if (t.boundsType === 'OBS_BOUNDS_SCALE_INNER') { const k = Math.min(bw / sw, bh / sh); w = sw * k; h = sh * k; }
      if (t.boundsType === 'OBS_BOUNDS_SCALE_OUTER') { const k = Math.max(bw / sw, bh / sh); w = sw * k; h = sh * k; }
      const ba = t.boundsAlignment || 0; // 0 = Mitte, 1 links, 2 rechts, 4 oben, 8 unten
      const ox = ba & 1 ? 0 : ba & 2 ? bw - w : (bw - w) / 2, oy = ba & 4 ? 0 : ba & 8 ? bh - h : (bh - h) / 2;
      return { x: t.positionX + ox, y: t.positionY + oy, w, h };
    }
    return { x: t.positionX, y: t.positionY, w: sw * (t.scaleX || 1), h: sh * (t.scaleY || 1) };
  }
  renderScene(ctx, sceneName, W, H, depth = 0, transparent = false) {
    const s = this.s; const sc = s.scenes.get(sceneName);
    if (!transparent) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
    if (!sc || depth > 3) return;
    const k = W / s.video.baseWidth;
    for (const it of sc.items) {
      if (!it.enabled) continue;
      const r = this.itemRect(it);
      if (!r.w || !r.h) continue;
      const t = it.t;
      ctx.save();
      ctx.beginPath(); ctx.rect(r.x * k, r.y * k, r.w * k, r.h * k); ctx.clip();
      this.drawSource(ctx, it.sourceName, r.x * k, r.y * k, r.w * k, r.h * k, { l: t.cropLeft, r: t.cropRight, t: t.cropTop, b: t.cropBottom });
      ctx.restore();
    }
  }
  renderProgram(ctx, W, H) {
    const s = this.s;
    if (s.fade) {
      const p = (performance.now() - s.fade.start) / s.transitionMs;
      if (p >= 1) s.fade = null;
      else {
        this.renderScene(ctx, s.fade.from, W, H);
        const tmp = this._tmp ||= document.createElement('canvas'); tmp.width = W; tmp.height = H;
        this.renderScene(tmp.getContext('2d'), s.program, W, H);
        ctx.globalAlpha = p; ctx.drawImage(tmp, 0, 0); ctx.globalAlpha = 1; return;
      }
    }
    this.renderScene(ctx, s.program, W, H);
  }
}

function isVideoKind(k) { return /dshow_input|av_capture|v4l2|browser_source|color_source|monitor_capture|decklink/.test(k); }
function isAudioKind(k) { return /wasapi_input|coreaudio_input|pulse_input|alsa_input|ffmpeg_source/.test(k); }
function uuid() { return Math.random().toString(16).slice(2) + Date.now().toString(16); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
// OBS speichert Farben als ABGR-Ganzzahl
function abgr(v) { v >>>= 0; return `rgba(${v & 255},${(v >>> 8) & 255},${(v >>> 16) & 255},${((v >>> 24) & 255) / 255})`; }

// Gezeichnetes Studiobild: Hintergrund, Tisch, abstrakte Person
const FEED_LOOKS = {
  c920: { wall: ['#2b3a55', '#16213a'], shirt: '#d8a24a', skin: '#c99273', hair: '#3b2a20', x: 0.5, accent: '#5aa0ff' },
  integrated: { wall: ['#3d2f45', '#1d1626'], shirt: '#4f8a72', skin: '#e0b48f', hair: '#6b4a2e', x: 0.42, accent: '#c58bff' },
  camlink: { wall: ['#26403b', '#0f1f1c'], shirt: '#2f5fa8', skin: '#a8714f', hair: '#1a1210', x: 0.56, accent: '#4fd1b0' },
  virtualcam: { wall: ['#4a3a24', '#211808'], shirt: '#a8443c', skin: '#d9a07c', hair: '#8a5a2c', x: 0.5, accent: '#ffb347' },
  phone: { wall: ['#3a2a2a', '#1c1010'], shirt: '#6a6fb8', skin: '#b88466', hair: '#2a1c14', x: 0.48, accent: '#ff7a7a' },
};
function drawCameraFeed(ctx, W, H, t, inp, name) {
  const dev = inp?.settings?.video_device_id || (inp?.kind === 'browser_source' ? 'phone' : 'c920');
  const L = FEED_LOOKS[dev] || FEED_LOOKS.c920;
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, L.wall[0]); g.addColorStop(1, L.wall[1]);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.18; ctx.fillStyle = L.accent;
  for (let i = 0; i < 6; i++) { const bx = ((i * 113 + 40) % W); ctx.beginPath(); ctx.arc(bx, 60 + (i % 3) * 38, 16 + (i % 2) * 10, 0, 7); ctx.fill(); }
  ctx.globalAlpha = 0.25; ctx.fillStyle = '#000'; ctx.fillRect(W * 0.08, H * 0.38, W * 0.22, 8); ctx.fillRect(W * 0.72, H * 0.3, W * 0.2, 8);
  ctx.globalAlpha = 1;
  const px = W * L.x + Math.sin(t * 0.7 + dev.length) * 6, py = H * 0.34 + Math.sin(t * 1.3) * 2;
  ctx.fillStyle = L.shirt;
  ctx.beginPath(); ctx.moveTo(px - 120, H); ctx.quadraticCurveTo(px - 115, py + 95, px, py + 88); ctx.quadraticCurveTo(px + 115, py + 95, px + 120, H); ctx.fill();
  ctx.fillStyle = L.skin; ctx.fillRect(px - 16, py + 50, 32, 42);
  ctx.beginPath(); ctx.ellipse(px, py + 18, 46, 56, 0, 0, 7); ctx.fill();
  ctx.fillStyle = L.hair; ctx.beginPath(); ctx.ellipse(px, py - 12, 49, 32, 0, Math.PI, 0); ctx.fill();
  const talk = Math.max(0, Math.sin(t * 9 + dev.length) * Math.sin(t * 2.2));
  ctx.fillStyle = 'rgba(60,20,20,.75)'; ctx.beginPath(); ctx.ellipse(px, py + 44, 11, 2 + talk * 6, 0, 0, 7); ctx.fill();
  ctx.fillStyle = 'rgba(15,15,18,.92)'; ctx.fillRect(0, H * 0.84, W, H * 0.16);
  ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(0, H * 0.84, W, 3);
}
// Bildschirmaufnahme mit Folien: wechselt alle 20 Sekunden die Seite
function drawSlides(ctx, W, H, t) {
  const seite = Math.floor(t / 20) % 6 + 1;
  ctx.fillStyle = '#f4f1ea'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1f3a5f'; ctx.fillRect(0, 0, W, 54);
  ctx.fillStyle = '#fff'; ctx.font = '600 24px "IBM Plex Sans", sans-serif'; ctx.textBaseline = 'middle';
  ctx.fillText(['Einführung', 'Lautheit nach BS.1770', 'Bildmischung', 'Signalwege', 'Fallbeispiel', 'Zusammenfassung'][seite - 1], 28, 27);
  ctx.fillStyle = '#2a2a2a';
  for (let i = 0; i < 4; i++) { ctx.fillStyle = '#c2462e'; ctx.fillRect(32, 92 + i * 52, 10, 10); ctx.fillStyle = '#8a8478'; ctx.fillRect(56, 90 + i * 52, 300 + ((i * 97 + seite * 41) % 200), 14); }
  ctx.fillStyle = '#d9d3c7'; ctx.fillRect(W - 200, 90, 168, 168);
  ctx.fillStyle = '#1f3a5f'; for (let i = 0; i < 5; i++) { const hh = 30 + ((i * 37 + seite * 23) % 100); ctx.fillRect(W - 188 + i * 32, 246 - hh, 20, hh); }
  ctx.fillStyle = '#8a8478'; ctx.font = '13px "IBM Plex Mono", monospace'; ctx.fillText(`${seite} / 6`, W - 60, H - 18);
}
// Zuspieler: animierte Fläche mit Titel und Fortschrittsbalken
function drawClip(ctx, W, H, inp, m) {
  if (!m?.look) return;
  const p = m.dauer ? inp.cursor / m.dauer : 0; const t = inp.cursor;
  const [a, b] = m.look;
  const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, a); g.addColorStop(1, b);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.15; ctx.fillStyle = '#fff';
  for (let i = 0; i < 7; i++) { ctx.beginPath(); ctx.arc((i * 131 + t * 40) % (W + 80) - 40, 70 + (i % 3) * 100, 30 + (i % 2) * 24, 0, 7); ctx.fill(); }
  ctx.globalAlpha = 1; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = '700 44px "IBM Plex Sans", sans-serif'; ctx.fillText(m.titel, W / 2, H / 2 - 14);
  ctx.font = '500 18px "IBM Plex Mono", monospace'; ctx.fillText(m.unter || '', W / 2, H / 2 + 30);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, H - 6, W, 6); ctx.fillStyle = '#fff'; ctx.fillRect(0, H - 6, W * Math.min(1, p), 6);
}

// ---------- Beispiel-Zuspieler für die Demo ----------
// Echte Tonsignale (Rauschen mit Sprach-/Musikhüllkurve), die der Assistent mit derselben
// BS.1770-Messung analysiert wie hochgeladene Dateien.
function demoTon(art, dauer, fs = 16000) {
  const n = Math.round(dauer * fs), x = new Float32Array(n);
  let seed = 7; const zufall = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / fs; let amp;
    if (art === 'werbung') amp = 0.12 * (0.55 + 0.45 * Math.abs(Math.sin(t * 6.1) * Math.sin(t * 1.7)));
    else if (art === 'trailer') amp = t < dauer * 0.55 ? 0.025 * (0.6 + 0.4 * Math.abs(Math.sin(t * 5.3))) : 0.45 * (0.7 + 0.3 * Math.abs(Math.sin(t * 2.2)));
    else if (art === 'intro') amp = 0.2 * Math.min(1, t / 0.8) * (0.8 + 0.2 * Math.sin(t * 8));
    else if (art === 'musik') amp = 0.08 * (0.85 + 0.15 * Math.sin(t * 3.1));
    else if (art === 'richtig') amp = t < 0.9 ? 0.3 * (1 - t / 0.9) : 0;
    else amp = t < 0.7 ? 0.35 : 0; // falsch
    let v;
    if (art === 'richtig') v = Math.sin(2 * Math.PI * (660 + 440 * Math.min(1, t * 3)) * t);
    else if (art === 'falsch') v = Math.sign(Math.sin(2 * Math.PI * 140 * t)) * 0.8;
    else if (art === 'musik' || art === 'intro') v = 0.5 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 330 * t) + 0.2 * Math.sin(2 * Math.PI * 440 * t * (1 + 0.002 * Math.sin(t)));
    else { lp = lp * 0.6 + zufall() * 0.4; v = lp * 2.2; }
    x[i] = amp * v;
  }
  return { kanaele: [x], fs };
}
const DEMO_ZUSPIELER = [
  { id: 'intro', name: 'Intro', art: 'clip', pfad: 'C:\\Users\\Studio\\Videos\\intro.mp4', dauer: 8, look: ['#c2462e', '#3b1d5c'], titel: 'CAMPUS LIVE', unter: 'Intro · 8 s' },
  { id: 'werbung', name: 'Werbeclip Mensa', art: 'clip', pfad: 'C:\\Users\\Studio\\Videos\\werbeclip-mensa.mp4', dauer: 20, look: ['#1f7a5a', '#0f2c40'], titel: 'MENSA HEUTE', unter: 'Werbeclip · 20 s' },
  { id: 'trailer', name: 'Trailer Sommerfest', art: 'clip', pfad: 'C:\\Users\\Studio\\Videos\\trailer-sommerfest.mp4', dauer: 24, look: ['#d88a1c', '#5c1d2e'], titel: 'SOMMERFEST', unter: 'Trailer · 24 s · leise → sehr laut' },
  { id: 'musik', name: 'Musik', art: 'musik', pfad: 'C:\\Users\\Studio\\Musik\\hintergrund-loop.mp3', dauer: 30 },
  { id: 'richtig', name: 'Effekt Richtig', art: 'effekt', pfad: 'C:\\Users\\Studio\\Sounds\\richtig.wav', dauer: 1.2 },
  { id: 'falsch', name: 'Effekt Falsch', art: 'effekt', pfad: 'C:\\Users\\Studio\\Sounds\\falsch.wav', dauer: 1 },
];
