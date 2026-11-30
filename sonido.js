// Sound on the phone: audio.py's design in Web Audio.
//   loops in layers (@ambiente)  - decoded buffers, looping without a gap
//   one-shots (@sonido)          - decoded buffers
//   one music track (@musica)    - an <audio> element through a gain (streams: songs are long)
//   Teo's radio (@radio)         - the boleros already filtered by `panqueque movil`, on shuffle
// Files come from movil/ (manifest.json maps contenido names to them). Nothing plays until
// desbloquear() runs inside a tap: iOS only allows sound after one.

const RADIO_NIVELES = { bajo: 0.16, alto: 0.5 };

function nivelRadio(arg) {
  if (arg in RADIO_NIVELES) return RADIO_NIVELES[arg];
  const v = Number(arg);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

// a tenth of a second of silence, to "bless" each <audio> element during the first tap (iOS)
function silencioWav() {
  const n = 2205, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf);
  const txt = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  txt(0, "RIFF"); d.setUint32(4, 36 + n * 2, true); txt(8, "WAVEfmt "); d.setUint32(16, 16, true);
  d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, 22050, true); d.setUint32(28, 44100, true);
  d.setUint16(32, 2, true); d.setUint16(34, 16, true); txt(36, "data"); d.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

export class Sonido {
  /** cargar(ruta, version) -> ArrayBuffer of a file in movil/ */
  constructor(cargar) {
    this.cargar = cargar;
    this.manifiesto = { archivos: {} };
    this.defs = {};
    this.ctx = null;
    this.silenciado = false;
    this.buffers = new Map();         // ruta -> Promise<AudioBuffer>
    this.capas = new Map();           // name -> {fuente, gain}
    this.queridas = [];               // the loops the story wants now (also before the first tap)
    this.sueltos = new Set();         // one-shots playing
    this.musicaActual = null;
    this.musicaQuerida = null;        // [archivo, volumen]
    this.radioNivel = null;
    this.radioOrden = [];
    this.radioActual = "";
    this.blobs = new Map();
    this.avisos = [];
  }

  configurar(manifiesto, defs) {
    this.manifiesto = manifiesto || { archivos: {} };
    this.defs = defs || {};
  }

  /** Inside a tap. Safe to call more than once. */
  desbloquear() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { this.avisos.push("este navegador no tiene Web Audio: sin sonido"); return; }
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* old iOS */ }
      this.ctx = new AC();
      this.maestro = this.ctx.createGain();
      this.maestro.gain.value = this.silenciado ? 0 : 1;
      this.maestro.connect(this.ctx.destination);
      this.musicaEl = this._elemento();
      this.musicaGain = this._conectar(this.musicaEl);
      this.radioEl = this._elemento();
      this.radioGain = this._conectar(this.radioEl);
      this.radioEl.addEventListener("ended", () => this._siguienteCancion());
      const sil = silencioWav();
      for (const el of [this.musicaEl, this.radioEl]) {
        el.src = sil;
        el.play().then(() => el.pause()).catch(() => {});
      }
      // what the story asked for before the tap
      this.ambiente(JSON.stringify(this.queridas), 1.5);
      if (this.musicaQuerida) this.musica(this.musicaQuerida[0], this.musicaQuerida[1], 1.5);
      if (this.radioNivel !== null) { const n = this.radioNivel; this.radioNivel = null; this._radioA(n, false, 1.5); }
    }
    if (this.ctx.state !== "running") this.ctx.resume().catch(() => {});
  }

  _elemento() {
    const el = new Audio();
    el.preload = "auto";
    el.setAttribute("playsinline", "");
    return el;
  }

  _conectar(el) {
    const g = this.ctx.createGain();
    g.gain.value = 0;
    this.ctx.createMediaElementSource(el).connect(g);
    g.connect(this.maestro);
    return g;
  }

  _rampa(gain, valor, segundos) {
    const t = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    if (segundos > 0) gain.gain.linearRampToValueAtTime(valor, t + segundos);
    else gain.gain.setValueAtTime(valor, t);
  }

  _entrada(clave) {
    return this.manifiesto.archivos[clave];
  }

  async _buffer(clave) {
    const e = this._entrada(clave);
    if (!e) { this.avisos.push(`sin archivo en movil/: ${clave}`); return null; }
    if (!this.buffers.has(clave)) {
      this.buffers.set(clave, (async () => {
        const datos = await this.cargar(`movil/${e.salida}`, e.version);
        return await this.ctx.decodeAudioData(datos);
      })().catch((err) => { this.avisos.push(`${clave}: ${err.message}`); this.buffers.delete(clave); return null; }));
    }
    return await this.buffers.get(clave);
  }

  async _blob(clave) {
    const e = this._entrada(clave);
    if (!e) { this.avisos.push(`sin archivo en movil/: ${clave}`); return null; }
    if (!this.blobs.has(clave)) {
      const datos = await this.cargar(`movil/${e.salida}`, e.version);
      this.blobs.set(clave, URL.createObjectURL(new Blob([datos], { type: "audio/mp4" })));
    }
    return this.blobs.get(clave);
  }

  _archivos(nombre) {
    const d = this.defs[nombre];
    if (!d) return [];
    return Array.isArray(d.archivo) ? d.archivo : d.archivo ? [d.archivo] : [];
  }

  /** load every loop and one-shot ahead (in the background, after the first tap) */
  precargar() {
    if (!this.ctx) return;
    for (const n of Object.keys(this.defs)) for (const a of this._archivos(n)) this._buffer(`sonidos/${a}`);
  }

  // ---------------------------------------------------------------- ambience
  ambiente(json, fundido = 2.0) {
    const nombres = JSON.parse(json);
    this.queridas = nombres;
    if (!this.ctx) return;
    for (const [n, capa] of [...this.capas]) {
      if (!nombres.includes(n)) {
        this._rampa(capa.gain, 0, fundido);
        capa.fuente.stop(this.ctx.currentTime + fundido + 0.05);
        this.capas.delete(n);
      }
    }
    for (const n of nombres) {
      if (this.capas.has(n)) continue;
      const archivos = this._archivos(n);
      if (!archivos.length) { this.avisos.push(`sonido desconocido: ${n}`); continue; }
      const capa = { fuente: null, gain: this.ctx.createGain() };
      this.capas.set(n, capa);
      this._buffer(`sonidos/${archivos[0]}`).then((buf) => {
        if (!buf || this.capas.get(n) !== capa) return;
        const f = this.ctx.createBufferSource();
        f.buffer = buf;
        f.loop = true;
        capa.gain.gain.value = 0;
        f.connect(capa.gain).connect(this.maestro);
        f.start();
        capa.fuente = f;
        this._rampa(capa.gain, Number(this.defs[n].volumen ?? 0.6), Math.max(0.05, fundido));
      });
      capa.fuente = { stop: () => {} };     // until it has loaded
    }
  }

  sonido(nombre) {
    if (!this.ctx) return;
    const archivos = this._archivos(nombre);
    if (!archivos.length) { this.avisos.push(`sonido desconocido: ${nombre}`); return; }
    const a = archivos[Math.floor(Math.random() * archivos.length)];
    this._buffer(`sonidos/${a}`).then((buf) => {
      if (!buf) return;
      const f = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      g.gain.value = Number(this.defs[nombre].volumen ?? 0.6);
      f.buffer = buf;
      f.connect(g).connect(this.maestro);
      const s = { fuente: f, gain: g };
      this.sueltos.add(s);
      f.onended = () => this.sueltos.delete(s);
      f.start();
    });
  }

  // ---------------------------------------------------------------- music
  musica(archivo, volumen = 0.5, fundido = 2.0) {
    if (!archivo || archivo === "nada") {
      this.musicaQuerida = null;
      if (!this.ctx) return;
      this.musicaActual = null;
      this._rampa(this.musicaGain, 0, fundido);
      const el = this.musicaEl;
      setTimeout(() => { if (!this.musicaActual) el.pause(); }, fundido * 1000 + 100);
      return;
    }
    this.musicaQuerida = [archivo, volumen];
    if (!this.ctx) return;
    if (archivo === this.musicaActual && !this.musicaEl.paused) {
      this._rampa(this.musicaGain, volumen, 1.0);       // dawn → review: carry on, only the volume
      return;
    }
    this.musicaActual = archivo;
    this._blob(`musica/${archivo}`).then((url) => {
      if (!url || this.musicaActual !== archivo) return;
      this.musicaEl.src = url;
      this.musicaEl.loop = true;
      this.musicaGain.gain.value = 0;
      this.musicaEl.play().catch((e) => this.avisos.push(`música: ${e.message}`));
      this._rampa(this.musicaGain, volumen, fundido);
    }).catch((e) => this.avisos.push(`no se pudo poner la música ${archivo}: ${e.message}`));
  }

  // ---------------------------------------------------------------- the radio
  radio(json, otra = false, fundido = 1.5) {
    const arg = JSON.parse(json);
    const nivel = arg === null ? null : typeof arg === "number" ? arg : nivelRadio(arg);
    this._radioA(nivel, otra, fundido);
  }

  _radioA(nivel, otra, fundido) {
    const antes = this.radioNivel;
    this.radioNivel = nivel;
    if (!this.ctx) return;
    if (nivel === null) {
      this._rampa(this.radioGain, 0, fundido);
      const el = this.radioEl;
      setTimeout(() => { if (this.radioNivel === null) el.pause(); }, fundido * 1000 + 100);
      return;
    }
    if (otra || antes === null || this.radioEl.paused) {
      if (otra && !this.radioEl.paused) this._rampa(this.radioGain, nivel * 0.6, 0);
      this._siguienteCancion(otra ? nivel * 0.6 : 0);
    }
    this._rampa(this.radioGain, nivel, fundido);
  }

  _canciones() {
    return Object.keys(this.manifiesto.archivos).filter((k) => k.startsWith("radio/"));
  }

  async _siguienteCancion(desde = null) {
    if (this.radioNivel === null) return;
    const todas = this._canciones();
    if (!todas.length) { this.avisos.push("la radio no tiene canciones en movil/"); return; }
    if (!this.radioOrden.length) {
      this.radioOrden = [...todas].sort(() => Math.random() - 0.5);
      if (this.radioOrden.length > 1 && this.radioOrden[0] === this.radioActual) this.radioOrden.push(this.radioOrden.shift());
    }
    const c = this.radioOrden.shift();
    this.radioActual = c;
    try {
      const url = await this._blob(c);
      if (this.radioNivel === null || this.radioActual !== c) return;
      if (desde !== null) this.radioGain.gain.value = desde;
      this.radioEl.src = url;
      this.radioEl.loop = false;
      await this.radioEl.play();
      // don't keep every bolero in memory: only the one playing and the next
      for (const [k, u] of this.blobs) if (k.startsWith("radio/") && k !== c) { URL.revokeObjectURL(u); this.blobs.delete(k); }
    } catch (e) {
      this.avisos.push(`radio: ${e.message}`);
    }
  }

  // ---------------------------------------------------------------- everything
  silencio(fundido = 0) {
    this.queridas = [];
    this.musicaQuerida = null;
    if (!this.ctx) { this.radioNivel = null; return; }
    this._radioA(null, false, fundido);
    this.ambiente("[]", fundido);
    this.musica("nada", 0, fundido);
    for (const s of this.sueltos) {
      this._rampa(s.gain, 0, fundido);
      s.fuente.stop(this.ctx.currentTime + fundido + 0.05);
    }
    this.sueltos.clear();
  }

  alternar() {
    this.silenciado = !this.silenciado;
    if (this.ctx) this._rampa(this.maestro, this.silenciado ? 0 : 1, 0.3);
    return this.silenciado;
  }

  /** the app went to the background / came back */
  pausar(si) {
    if (!this.ctx) return;
    const els = [this.musicaEl, this.radioEl];
    if (si) {
      this.sonando = els.filter((el) => !el.paused);
      for (const el of this.sonando) el.pause();
      this.ctx.suspend().catch(() => {});
    } else {
      this.ctx.resume().catch(() => {});
      for (const el of this.sonando || []) el.play().catch(() => {});
      this.sonando = [];
    }
  }
}
