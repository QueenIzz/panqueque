// El Último Desayuno on the iPhone.
//
// This page holds no story and no engine. It signs in to OneDrive, copies the project's
// panqueque/*.py, contenido/ and partidas/ into Python-in-the-browser (Pyodide), and runs the
// same engine as the PC (panqueque/motor.py) through panqueque/telefono.py. Everything below
// is drawing and listening: `ui` is what telefono.VistaWeb calls.
//
// Saves: Python writes partidas/*.json in its own memory; `nube` copies them to OneDrive every
// few seconds (only if the file there is still the one we read: If-Match), and brings back what
// the PC saved. The merge and the «otro dispositivo» question are progreso.py's, as on the PC.

import { AlmacenLocal, AlmacenOneDrive, conCache } from "./almacen.js";
import { Sonido } from "./sonido.js";

const conf = window.PANQUEQUE || {};
const RAIZ = "/proyecto";
const DESVANECER = [0, 22, 40, 55, 68];
const CLAVES = ["fondo", "texto", "viejo", "habla", "tu", "acento", "error", "bien", "ui", "panel", "borde"];
const RE_PARTIDA = /^partidas\/(ranura-[123]|libreta(-3)?)\.json$/;

const $ = (id) => document.getElementById(id);
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const texto = (buf) => new TextDecoder().decode(buf);

let almacen = null;
let py = null;
let tel = null;
let luces = {};
let paleta = {};
let manifiesto = { archivos: {} };
const sonido = new Sonido((ruta, version) => conCache(ruta, version, () => almacen.leer(ruta)));

// ====================================================================== start-up
function estado(t, detalle = "") {
  $("arranque-estado").textContent = t;
  $("arranque-detalle").textContent = detalle;
}

function mostrar(id) {
  for (const s of document.querySelectorAll(".pantalla")) s.classList.toggle("activa", s.id === id);
}

async function elegirAlmacen() {
  const casa = ["localhost", "127.0.0.1"].includes(location.hostname) || /^192\.168\.|^10\./.test(location.hostname);
  if (casa) {
    try {
      const r = await fetch("/almacen/hola");
      if (r.ok) return new AlmacenLocal();
    } catch { /* not dev.py */ }
  }
  return new AlmacenOneDrive(conf);
}

async function enParalelo(lista, n, fn) {
  const cola = [...lista];
  await Promise.all(Array.from({ length: n }, async () => {
    while (cola.length) await fn(cola.shift());
  }));
}

function escribirFS(ruta, datos) {
  const f = `${RAIZ}/${ruta}`;
  py.FS.mkdirTree(f.slice(0, f.lastIndexOf("/")));
  py.FS.writeFile(f, typeof datos === "string" ? datos : new Uint8Array(datos));
}

function leerFS(ruta) {
  const f = `${RAIZ}/${ruta}`;
  return py.FS.analyzePath(f).exists ? py.FS.readFile(f, { encoding: "utf8" }) : null;
}

async function arrancar() {
  try {
    almacen = await elegirAlmacen();
    if (almacen instanceof AlmacenOneDrive) {
      if (!conf.clientId) {
        estado("Falta un paso de configuración.", "Ver web/LEEME.md: el «Application (client) ID» va en web/config.js.");
        return;
      }
      estado("entrando a OneDrive…");
      if (!(await almacen.entrar())) {
        estado("Tus partidas están en tu OneDrive.");
        $("entrar").hidden = false;
        $("entrar").onclick = () => almacen.irAMicrosoft();
        return;
      }
    }
    estado("despertando a Python…", "la primera vez tarda un poco");
    const pyListo = cargarPython();
    estado("trayendo la historia…", almacen.nombre);
    const [motor, contenido, partidas, movil] = await Promise.all(
      ["panqueque", "contenido", "partidas", "movil"].map((c) => almacen.listar(c)));
    const textos = [
      ...motor.filter((a) => /^panqueque\/[^/]+\.py$/.test(a.ruta)),
      ...contenido.filter((a) => !/^contenido\/(sonidos|musica)\//.test(a.ruta)),
      ...movil.filter((a) => a.ruta === "movil/manifest.json"),
    ];
    const bajados = new Map();
    let n = 0;
    await enParalelo(textos, 8, async (a) => {
      bajados.set(a.ruta, await conCache(a.ruta, a.version, () => almacen.leer(a.ruta, a.url)));
      estado("trayendo la historia…", `${++n} de ${textos.length}`);
    });
    const saves = partidas.filter((a) => RE_PARTIDA.test(a.ruta));
    const traidos = await Promise.all(saves.map(async (a) => [a, texto(await almacen.leer(a.ruta, a.url))]));
    py = await pyListo;
    estado("abriendo el diner…");
    for (const [ruta, datos] of bajados) escribirFS(ruta, datos);
    for (const [a, t] of traidos) {
      escribirFS(a.ruta, t);
      nube.conocidos.set(a.ruta, { etag: a.etag, texto: t });
    }
    py.FS.mkdirTree(`${RAIZ}/partidas`);
    if (!bajados.has("movil/manifest.json")) {
      estado("Falta movil/ en la carpeta del juego.", "En la PC: python -m panqueque movil");
      return;
    }
    manifiesto = JSON.parse(texto(bajados.get("movil/manifest.json")));
    py.runPython(`import sys\nif "${RAIZ}" not in sys.path: sys.path.insert(0, "${RAIZ}")`);
    revisarHora();
    tel = py.pyimport("panqueque.telefono").Telefono(ui, sonido);
    const datos = JSON.parse(tel.datos_juego());
    luces = datos.luces;
    ponerPaleta(luces[datos.luz_inicial] || Object.values(luces)[0]);
    sonido.configurar(manifiesto, datos.sonidos);
    traerDiccionario(movil.find((a) => a.ruta === "movil/diccionario.sqlite"));
    nube.empezar();
    pintarInicio();
    mostrar("inicio");
  } catch (e) {
    console.error(e);
    estado("Algo salió mal al arrancar.", String(e.message || e));
  }
}

async function cargarPython() {
  if (!window.loadPyodide) {
    await new Promise((ok, mal) => {
      const s = document.createElement("script");
      s.src = `${conf.pyodide}pyodide.js`;
      s.onload = ok;
      s.onerror = () => mal(new Error("no se pudo cargar Pyodide (¿sin internet?)"));
      document.head.appendChild(s);
    });
  }
  const p = await window.loadPyodide({ indexURL: conf.pyodide });
  await p.loadPackage("sqlite3");
  return p;
}

/** Saves compare times across devices: Python's clock must be the phone's local time. */
function revisarHora() {
  const pyAhora = py.runPython("from datetime import datetime; datetime.now().isoformat(timespec='seconds')");
  const d = new Date();
  const jsAhora = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  if (Math.abs(new Date(pyAhora) - new Date(jsAhora)) > 120000) {
    // Pyodide without the time zone: give it the offset by hand (POSIX TZ: west is positive)
    const min = d.getTimezoneOffset();
    const tz = `LOCAL${min >= 0 ? "+" : "-"}${String(Math.floor(Math.abs(min) / 60)).padStart(2, "0")}:${String(Math.abs(min) % 60).padStart(2, "0")}`;
    py.runPython(`import os, time\nos.environ["TZ"] = "${tz}"\ntime.tzset()`);
  }
}

async function traerDiccionario(a) {
  if (!a) return;
  try {
    const e = manifiesto.diccionario || {};
    const datos = await conCache(a.ruta, e.version || a.version, () => almacen.leer(a.ruta, a.url));
    escribirFS(a.ruta, datos);
    if (hoja.tipo === "buscar") abrirHoja("buscar", {}, true);
  } catch (err) {
    console.warn("diccionario:", err);
  }
}

// ====================================================================== OneDrive: the saves
const nube = {
  conocidos: new Map(),       // ruta -> {etag, texto}: what OneDrive has, as far as we know
  subiendo: false,
  ultimaRevision: 0,

  empezar() {
    setInterval(() => this.subir(), 10000);
    setInterval(() => { if (!document.hidden) this.revisar(); }, 60000);
  },

  archivos() {
    let nombres = [];
    try { nombres = py.FS.readdir(`${RAIZ}/partidas`); } catch { /* none yet */ }
    return nombres.map((n) => `partidas/${n}`).filter((r) => RE_PARTIDA.test(r));
  },

  pendientes() {
    return this.archivos().filter((r) => this.conocidos.get(r)?.texto !== leerFS(r));
  },

  async subir() {
    if (this.subiendo || !py) return;
    const cambios = this.pendientes();
    if (!cambios.length) return;
    this.subiendo = true;
    pintarNube("guardando…");
    try {
      for (const ruta of cambios) {
        const t = leerFS(ruta);
        const c = this.conocidos.get(ruta);
        const r = await almacen.escribir(ruta, t, c ? c.etag : null);
        if (r.conflicto) {
          // the PC saved this file since we read it: bring its version in; the next save
          // point merges the words (and asks about the story, if it was the same slot)
          await this.revisar(new Set([ruta]));
          continue;
        }
        this.conocidos.set(ruta, { etag: r.etag, texto: t });
      }
      pintarNube(this.pendientes().length ? "guardando…" : "al día", "ok");
    } catch (e) {
      console.warn(e);
      pintarNube("sin conexión: se guarda al volver", "mal");
    } finally {
      this.subiendo = false;
    }
  },

  /** What the PC saved meanwhile. `forzar`: bring these in even over unsent changes. */
  async revisar(forzar = new Set()) {
    if (!py) return false;
    let cambio = false;
    try {
      const lista = (await almacen.listar("partidas")).filter((a) => RE_PARTIDA.test(a.ruta));
      for (const a of lista) {
        const c = this.conocidos.get(a.ruta);
        if (c && c.etag === a.etag) continue;
        const local = leerFS(a.ruta);
        const sinEnviar = c ? local !== c.texto : local !== null;
        if (sinEnviar && !forzar.has(a.ruta)) continue;
        const t = texto(await almacen.leer(a.ruta, a.url));
        escribirFS(a.ruta, t);
        this.conocidos.set(a.ruta, { etag: a.etag, texto: t });
        cambio = true;
      }
      this.ultimaRevision = Date.now();
      if (!this.pendientes().length) pintarNube("al día", "ok");
    } catch (e) {
      console.warn(e);
      pintarNube("sin conexión", "mal");
    }
    if (cambio && $("inicio").classList.contains("activa")) pintarInicio();
    return cambio;
  },
};

function pintarNube(t, clase = "") {
  const n = $("nube");
  n.className = `nube ${clase}`;
  $("nube-texto").textContent = `${almacen?.nombre || "OneDrive"} · ${t}`;
}

// ====================================================================== colours
function ponerPaleta(p) {
  paleta = { ...p };
  const raiz = document.documentElement.style;
  for (const k of CLAVES) if (p[k]) raiz.setProperty(`--${k}`, p[k]);
  document.querySelector('meta[name="theme-color"]').content = p.fondo;
}

function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function rgbHex(c) { return `#${c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("")}`; }
function mezclar(a, b, t) {
  const out = {};
  for (const k of CLAVES) {
    const x = hexRgb(a[k] || "#808080"), y = hexRgb(b[k] || "#808080");
    out[k] = rgbHex(x.map((v, i) => v + (y[i] - v) * t));
  }
  return out;
}

function color(clave) {
  if (!clave) return "var(--texto)";
  return clave.startsWith("#") ? clave : `var(--${clave})`;
}

function desvanecido(c, edad) {
  const t = DESVANECER[Math.min(edad, DESVANECER.length - 1)];
  return t ? `color-mix(in srgb, ${c}, var(--fondo) ${t}%)` : c;
}

/** Rico from the engine: [[text, "words"]] → spans. Words: palette keys, #hex, bold, italic… */
function pintarRico(el, trozos) {
  el.replaceChildren();
  for (const [t, estilo] of trozos || []) {
    const s = document.createElement("span");
    s.textContent = t;
    let c = null;
    let reves = false;
    for (const w of (estilo || "").split(/\s+/).filter(Boolean)) {
      if (w === "bold") s.style.fontWeight = "600";
      else if (w === "italic") s.style.fontStyle = "italic";
      else if (w === "underline") s.style.textDecoration = "underline";
      else if (w === "strike") s.style.textDecoration = "line-through";
      else if (w === "reverse") reves = true;
      else if (w.startsWith("#") || CLAVES.includes(w)) c = color(w);
    }
    if (reves) { s.style.background = c || "var(--texto)"; s.style.color = "var(--panel)"; s.style.padding = "0 3px"; }
    else if (c) s.style.color = c;
    el.appendChild(s);
  }
}

// ====================================================================== the story page
const pag = {
  ultimo: null,                // the newest paragraph element
  generacion: 0,               // a new game: older timers stop
  escribiendo: false,
  saltar: false,
  alSeguir: null,              // resolve() of esperar()
  alResponder: null,           // resolve() of preguntar()
  alCartel: null,
  opciones: [],
  entradaVisible: true,
};

function pagina() { return $("pagina"); }
function alFondo() { const p = pagina(); p.scrollTop = p.scrollHeight; }

function pintarParrafo(p) {
  const d = p._datos;
  const base = desvanecido(color(d.color), p._edad);
  p.style.color = base;
  for (const s of p.querySelectorAll(".pal")) s.style.color = desvanecido("var(--acento)", p._edad);
  const ing = p.querySelector(".ing");
  if (ing) ing.style.color = desvanecido("var(--ui)", p._edad);
}

function ponerIngles(p, si) {
  let ing = p.querySelector(".ing");
  if (!si) { if (ing) ing.remove(); p._ingles = false; return; }
  if (p._datos.sin_ingles) return;
  if (!ing) {
    ing = document.createElement("span");
    ing.className = "ing";
    p.appendChild(ing);
  }
  ing.textContent = p._datos.ingles || "(no translation written for this line)";
  p._ingles = true;
  pintarParrafo(p);
}

function marcarIngles() {
  document.querySelector('[data-accion="ingles"]').classList.toggle("on", !!pag.ultimo?._ingles);
}

const ui = {
  lugar(t) { $("lugar").textContent = t; },
  aviso(t) { avisar(t, "var(--ui)"); },
  posicion(json) {
    const d = JSON.parse(json);
    const llenos = "■".repeat(d.posicion), vacios = "■".repeat(Math.max(0, d.maximo - d.posicion));
    $("cuadros").innerHTML = `<span style="color:var(--acento)">${llenos}</span><span style="color:var(--viejo)">${vacios}</span>`;
    $("nivel").textContent = d.nivel;
    if (d.delta) avisar(`posición ${d.delta > 0 ? "+" : "−"}${Math.abs(d.delta)}`, d.delta > 0 ? "var(--bien)" : "var(--error)");
  },
  nota(json, prioritaria) {
    const trozos = JSON.parse(json);
    const n = $("nota");
    if (!trozos || !trozos.length) { n.hidden = true; return; }
    pintarRico(n, trozos);
    n.classList.toggle("prioritaria", !!prioritaria);
    n.hidden = false;
    n._edad = 0;
    alFondo();
  },
  palabrasCambiaron() { if (hoja.tipo === "palabras") abrirHoja("palabras", {}, true); },

  async parrafo(json) {
    const d = JSON.parse(json);
    const cont = $("parrafos");
    const n = $("nota");
    if (!n.hidden && ++n._edad > 1) n.hidden = true;
    for (const p of cont.children) { p._edad++; pintarParrafo(p); }
    while (cont.children.length > 40) cont.firstElementChild.remove();
    const p = document.createElement("p");
    p._datos = d;
    p._edad = 0;
    p._spans = [];
    if (d.sin_ingles) p.classList.add("sin-ingles");
    if (d.nombre && d.tipo === "dialogo") {
      const q = document.createElement("span");
      q.className = "quien";
      q.textContent = `${d.nombre}  `;
      p.appendChild(q);
    }
    for (const [t, k, cursiva] of d.trozos) {
      const s = document.createElement("span");
      if (k) { s.className = "pal"; s.dataset.k = k; }
      if (cursiva) s.style.fontStyle = "italic";
      p.appendChild(s);
      p._spans.push([s, t]);
    }
    cont.appendChild(p);
    pag.ultimo = p;
    pintarParrafo(p);
    marcarIngles();
  },

  escribir(velocidad, alInstante) {
    const p = pag.ultimo;
    if (!p) return Promise.resolve();
    // when each character appears: the terminal's timing (pauses after . , and the like)
    const tiempos = [];
    let t = 0;
    for (const [, txt] of p._spans) {
      for (const ch of txt) {
        t += 1 / Math.max(10, velocidad);
        if (".?!…".includes(ch)) t += 0.18;
        else if (",;:—".includes(ch)) t += 0.06;
        tiempos.push(t);
      }
    }
    const llenar = (k) => {
      let resta = k;
      for (const [s, txt] of p._spans) {
        const n = Math.min(txt.length, Math.max(0, resta));
        if (s.textContent.length !== n) s.textContent = txt.slice(0, n);
        resta -= txt.length;
      }
    };
    const gen = pag.generacion;
    pag.saltar = alInstante;
    pag.escribiendo = true;
    return new Promise((ok) => {
      const inicio = performance.now();
      const paso = () => {
        if (gen !== pag.generacion) { ok(); return; }
        const seg = (performance.now() - inicio) / 1000;
        let k = 0;
        while (k < tiempos.length && tiempos[k] <= seg) k++;
        if (pag.saltar || k >= tiempos.length) {
          llenar(tiempos.length);
          pag.escribiendo = false;
          pag.saltar = false;
          alFondo();
          ok();
          return;
        }
        llenar(k);
        alFondo();
        requestAnimationFrame(paso);
      };
      paso();
    });
  },

  esperar() {
    $("seguir").hidden = false;
    alFondo();
    return new Promise((ok) => {
      pag.alSeguir = () => { pag.alSeguir = null; $("seguir").hidden = true; ok(); };
    });
  },

  async deshacer(segundos) {
    const p = pag.ultimo;
    if (!p) return;
    const gen = pag.generacion;
    const letras = [];
    p._spans.forEach(([s, txt], i) => {
      s.textContent = txt;
      [...txt].forEach((c, j) => { if (c.trim()) letras.push([i, j]); });
    });
    letras.sort(() => Math.random() - 0.5);
    const lote = Math.max(1, Math.floor(letras.length / 30));
    const pasos = Math.max(1, Math.ceil(letras.length / lote));
    const actuales = p._spans.map(([, t]) => [...t]);
    while (letras.length && gen === pag.generacion) {
      for (let x = 0; x < lote && letras.length; x++) { const [i, j] = letras.pop(); actuales[i][j] = " "; }
      p._spans.forEach(([s], i) => { s.textContent = actuales[i].join(""); });
      await dormir((segundos * 1000) / pasos);
    }
    await dormir(300);
    p.remove();
    if (pag.ultimo === p) pag.ultimo = $("parrafos").lastElementChild;
    marcarIngles();
  },

  async luz(nombre, segundos) {
    const destino = luces[nombre];
    if (!destino) return;
    const desde = { ...paleta };
    if (!(segundos > 0)) { ponerPaleta(destino); return; }
    const gen = pag.generacion;
    const inicio = performance.now();
    await new Promise((ok) => {
      const paso = () => {
        const t = Math.min(1, (performance.now() - inicio) / (segundos * 1000));
        ponerPaleta(mezclar(desde, destino, t));
        if (t < 1 && gen === pag.generacion && !document.hidden) requestAnimationFrame(paso);
        else { ponerPaleta(destino); ok(); }
      };
      requestAnimationFrame(paso);
    });
  },

  async limpiar() {
    $("parrafos").replaceChildren();
    $("nota").hidden = true;
    $("aviso").textContent = "";
    pag.ultimo = null;
    marcarIngles();
  },

  cartel(t) {
    const c = $("cartel");
    c.textContent = t;
    c.hidden = false;
    return new Promise((ok) => {
      pag.alCartel = () => { pag.alCartel = null; c.hidden = true; ok(); };
    });
  },

  otroDispositivo(json) {
    const d = JSON.parse(json);
    $("otro-titulo").textContent = d.titulo;
    $("otro-donde").textContent = d.donde;
    $("otro-cargar").textContent = d.cargar;
    $("otro-seguir").textContent = d.seguir;
    $("otro-nota").textContent = d.nota;
    $("otro").hidden = false;
    return new Promise((ok) => {
      const fin = (v) => { $("otro").hidden = true; ok(v); };
      $("otro-cargar").onclick = () => fin(true);
      $("otro-seguir").onclick = () => fin(false);
    });
  },

  fin() {},

  // --- the task box
  abrirPanel(titulo) {
    $("tarea").hidden = false;
    $("tarea-titulo").textContent = titulo;
    for (const id of ["tarea-cuerpo", "tarea-ayuda", "tarea-nota", "tarea-opciones"]) $(id).replaceChildren();
    $("letra").hidden = true;
    pag.opciones = [];
    pag.entradaVisible = true;
    formVisible();
    alFondo();
  },
  cuerpo(json) { pintarRico($("tarea-cuerpo"), JSON.parse(json)); alFondo(); },
  ayuda(json, letra) { pintarRico($("tarea-ayuda"), JSON.parse(json)); $("letra").hidden = !letra; },
  notaTarea(json) { pintarRico($("tarea-nota"), JSON.parse(json)); alFondo(); },
  opciones(json) {
    const lista = JSON.parse(json);
    pag.opciones = lista;
    const caja = $("tarea-opciones");
    caja.replaceChildren();
    caja.classList.toggle("tres", lista.length === 3 && lista.every((o) => o.length <= 14));
    lista.forEach((o, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = o;
      b.onclick = () => responder(String(i + 1));
      caja.appendChild(b);
    });
    formVisible();
    alFondo();
  },
  entrada(visible) { pag.entradaVisible = visible; formVisible(); },
  cerrarPanel() { $("tarea").hidden = true; $("respuesta").blur(); },
  preguntar() {
    const input = $("respuesta");
    if (!$("tarea-form").hidden && matchMedia("(hover: hover)").matches) input.focus();
    alFondo();
    return new Promise((ok) => { pag.alResponder = ok; });
  },
};

function formVisible() {
  $("tarea-form").hidden = !(pag.entradaVisible && !pag.opciones.length);
}

function responder(v) {
  const r = pag.alResponder;
  if (!r) return;
  pag.alResponder = null;
  $("respuesta").value = "";
  r(v);
}

function avisar(t, c) {
  const a = $("aviso");
  a.textContent = t;
  a.style.color = c;
  a.style.opacity = 1;
  clearTimeout(a._t);
  a._t = setTimeout(() => { a.style.opacity = 0; }, 4000);
}

// --- taps on the page: Enter, skip the typewriter, the card of an underlined word, English
function tocar(e) {
  if (pag.alCartel) { pag.alCartel(); return; }
  if (e.target.closest("button, input, form, .tarea-opciones")) return;
  if (e.target.closest("#nota")) { $("nota").hidden = true; return; }
  if (pag.largo) { pag.largo = false; return; }
  const pal = e.target.closest(".pal");
  if (pag.escribiendo) { pag.saltar = true; return; }
  if (pal) { hoja.verTiempos = false; abrirHoja("ficha", { k: pal.dataset.k }); return; }
  if (pag.alResponder && e.target.closest(".tarea")) return;
  if (pag.alSeguir) pag.alSeguir();
}

function presionLarga() {
  let t = null;
  pagina().addEventListener("pointerdown", (e) => {
    const p = e.target.closest(".parrafos p");
    if (!p) return;
    t = setTimeout(() => { pag.largo = true; ponerIngles(p, !p._ingles); marcarIngles(); }, 550);
  });
  for (const ev of ["pointerup", "pointercancel", "pointermove"]) {
    pagina().addEventListener(ev, (e) => { if (ev !== "pointermove" || Math.abs(e.movementY) > 4) clearTimeout(t); });
  }
}

// ====================================================================== start screen
let seleccion = null;

function pintarInicio() {
  const ranuras = JSON.parse(tel.inicio());
  if (seleccion === null) {
    const hechas = ranuras.filter((r) => r.guardado).sort((a, b) => (a.guardado < b.guardado ? 1 : -1));
    seleccion = hechas.length ? hechas[0].ranura : "1";
  }
  const caja = $("ranuras");
  caja.replaceChildren();
  const vacia = { "1": "comparte la Libreta con la 2", "2": "comparte la Libreta con la 1",
    "3": "experimento: libreta aparte, empieza en blanco" };
  for (const r of ranuras) {
    const b = document.createElement("button");
    b.className = `ranura${r.ranura === seleccion ? " sel" : ""}`;
    const nombre = `Ranura ${r.ranura}${r.experimento ? " · experimento" : ""}${r.ranura === seleccion && r.guardado ? " · continuar" : ""}`;
    const cuando = r.guardado ? [r.cuando, r.dispositivo].filter(Boolean).join(" · ") : "vacía";
    const donde = r.guardado
      ? [...new Set([r.capitulo, r.titulo])].filter(Boolean).join(" · ") + ` · ${r.palabras} palabras`
      : vacia[r.ranura];
    b.innerHTML = `<span class="fila"><span class="nombre"></span><span class="cuando"></span></span><span class="donde"></span>`;
    b.querySelector(".nombre").textContent = nombre;
    b.querySelector(".cuando").textContent = cuando;
    b.querySelector(".donde").textContent = donde;
    b.onclick = () => {
      if (!r.guardado) { jugar(r.ranura, true); return; }
      if (seleccion === r.ranura) { jugar(r.ranura, false); return; }
      seleccion = r.ranura;
      pintarInicio();
    };
    caja.appendChild(b);
  }
  const sel = ranuras.find((r) => r.ranura === seleccion);
  const aviso = $("inicio-aviso");
  if (sel && sel.guardado && sel.dispositivo && sel.dispositivo !== "iPhone") {
    aviso.innerHTML = `<div class="t"></div><div class="d"></div>`;
    aviso.querySelector(".t").textContent = "Jugaste en la computadora más recientemente.";
    aviso.querySelector(".d").textContent = `Ranura ${sel.ranura} · ${sel.cuando} · ${sel.titulo}. Se carga esa partida; la Libreta junta lo que practicaste en los dos.`;
    aviso.hidden = false;
  } else aviso.hidden = true;
  $("inicio-acciones").hidden = !(sel && sel.guardado);
  $("continuar").onclick = () => jugar(seleccion, false);
  $("de-nuevo").onclick = () => {
    const msg = seleccion === "3"
      ? `¿Empezar de nuevo en la ranura 3?\n\nSe borran la historia y la libreta de esta ranura.`
      : `¿Empezar de nuevo en la ranura ${seleccion}?\n\nSe borra la historia de esta ranura. Tus palabras se quedan.`;
    if (confirm(msg)) jugar(seleccion, true);
  };
  if (!nube.pendientes().length) pintarNube("al día", "ok");
}

async function jugar(ranura, nueva) {
  sonido.desbloquear();                 // inside the tap: iOS allows sound from now on
  sonido.precargar();
  if (Date.now() - nube.ultimaRevision > 15000) await nube.revisar();
  pag.generacion++;
  Object.assign(pag, { ultimo: null, escribiendo: false, saltar: false, alSeguir: null, alResponder: null, alCartel: null });
  $("parrafos").replaceChildren();
  $("tarea").hidden = true;
  $("nota").hidden = true;
  $("seguir").hidden = true;
  $("lugar").textContent = "";
  mostrar("historia");
  try {
    await tel.jugar(ranura, nueva);
  } catch (e) {
    console.error(e);
    await ui.cartel(`Algo se rompió:\n\n${String(e.message || e).split("\n").slice(-4).join("\n")}`);
  }
  pag.generacion++;
  cerrarHoja();
  $("cartel").hidden = true;
  $("otro").hidden = true;
  nube.subir();
  ponerPaleta(luces.normal || paleta);
  pintarInicio();
  mostrar("inicio");
}

function salir() {
  pag.generacion++;
  if (pag.alSeguir) pag.alSeguir = null;
  if (pag.alResponder) pag.alResponder = null;
  tel.salir();
}

// ====================================================================== sheets
const hoja = { tipo: null, pila: [], filtro: "todas", consulta: "", buscada: "", mensaje: "" };

function cerrarHoja() {
  hoja.tipo = null;
  hoja.pila = [];
  $("hoja").hidden = true;
  $("velo").hidden = true;
}

function boton(clase, html, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = clase;
  b.innerHTML = html;
  b.onclick = fn;
  return b;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function filaPalabra(w) {
  return boton("fila-palabra",
    `<span class="izq"><span class="es">${esc(w.palabra)} <span class="marca">${esc(w.marca || "")}</span></span>` +
    `<span class="en">${esc(w.ingles || w.definicion || "")}</span></span><span class="etapa">${esc(w.etapa)}</span>`,
    () => abrirHoja("ficha", { k: w.k }));
}

function abrirHoja(tipo, args = {}, refrescar = false) {
  if (!tel) return;
  if (!refrescar && hoja.tipo && tipo === "ficha") hoja.pila.push([hoja.tipo, hoja.args]);
  if (!refrescar && tipo !== "ficha") hoja.pila = [];
  if (refrescar) args = hoja.args || args;
  hoja.tipo = tipo;
  hoja.args = args;
  const cuerpo = $("hoja-cuerpo");
  const extra = $("hoja-extra");
  cuerpo.replaceChildren();
  extra.textContent = "";
  $("hoja-atras").hidden = !hoja.pila.length;
  $("hoja").hidden = false;
  $("velo").hidden = false;

  if (tipo === "palabras") {
    $("hoja-titulo").textContent = "Palabras";
    const filas = JSON.parse(tel.palabras());
    extra.textContent = `esta escena · ${filas.length}`;
    if (!filas.length) cuerpo.innerHTML = `<div class="vacio">Todavía no hay palabras nuevas en esta escena.</div>`;
    for (const w of filas) cuerpo.appendChild(filaPalabra(w));
  } else if (tipo === "libreta") {
    $("hoja-titulo").textContent = "Libreta";
    const d = JSON.parse(tel.libreta(hoja.filtro, hoja.consulta));
    extra.textContent = `${d.total} palabras`;
    const chips = document.createElement("div");
    chips.className = "chips";
    for (const f of d.filtros) {
      chips.appendChild(boton(f === hoja.filtro ? "on" : "", esc(f), () => { hoja.filtro = f; abrirHoja("libreta", {}, true); }));
    }
    cuerpo.appendChild(chips);
    const campo = document.createElement("input");
    campo.className = "campo";
    campo.placeholder = "buscar: una palabra, una forma o la definición";
    campo.value = hoja.consulta;
    campo.setAttribute("autocapitalize", "off");
    campo.style.margin = "10px 0 0";
    campo.oninput = () => {
      hoja.consulta = campo.value;
      clearTimeout(campo._t);
      campo._t = setTimeout(() => pintarGrupos(lista, JSON.parse(tel.libreta(hoja.filtro, hoja.consulta)).grupos), 200);
    };
    cuerpo.appendChild(campo);
    const lista = document.createElement("div");
    cuerpo.appendChild(lista);
    pintarGrupos(lista, d.grupos);
  } else if (tipo === "buscar") {
    $("hoja-titulo").textContent = "Buscar";
    const d = JSON.parse(tel.palabras_para_buscar());
    if (!d.disponible) {
      cuerpo.innerHTML = `<div class="vacio">Cargando el diccionario… (la primera vez son unos 19 MB)</div>`;
      return;
    }
    const chips = document.createElement("div");
    chips.className = "chips";
    chips.style.flexWrap = "wrap";
    for (const w of d.palabras) chips.appendChild(boton(w === hoja.buscada ? "on" : "", esc(w), () => buscar(w)));
    cuerpo.appendChild(chips);
    const campo = document.createElement("input");
    campo.className = "campo";
    campo.placeholder = "u otra palabra";
    campo.setAttribute("autocapitalize", "off");
    campo.setAttribute("enterkeyhint", "search");
    campo.style.margin = "10px 0 4px";
    campo.onkeydown = (e) => { if (e.key === "Enter" && campo.value.trim()) buscar(campo.value.trim()); };
    cuerpo.appendChild(campo);
    if (hoja.mensaje) {
      const m = document.createElement("div");
      m.className = "mensaje";
      m.textContent = hoja.mensaje;
      cuerpo.appendChild(m);
    }
    if (hoja.buscada) {
      const res = JSON.parse(tel.buscar(hoja.buscada));
      if (!res.length) {
        const v = document.createElement("div");
        v.className = "vacio";
        v.textContent = `«${hoja.buscada}» no está en el diccionario.`;
        cuerpo.appendChild(v);
        cuerpo.appendChild(boton("boton-borde", "añadirla igual a la libreta", () => agregar(-1)));
      }
      res.forEach((r, i) => {
        cuerpo.appendChild(boton("resultado",
          `<div><span class="lema">${esc(r.lema)}</span><span class="pos">${esc(r.pos)}</span></div>` +
          (r.forma ? `<div class="forma">«${esc(hoja.buscada)}» = ${esc(r.forma)}</div>` : "") +
          r.glosas.map((g) => `<div class="glosa">${esc(g)}</div>`).join("") +
          `<div class="forma" style="color:var(--ui)">toca para añadirla a la libreta</div>`,
          () => agregar(i)));
      });
    }
  } else if (tipo === "ficha") {
    pintarFicha(cuerpo, JSON.parse(tel.detalle(args.k)));
  }
}

function pintarGrupos(lista, grupos) {
  lista.replaceChildren();
  if (!grupos.length) lista.innerHTML = `<div class="vacio">Ninguna palabra aquí.</div>`;
  for (const g of grupos) {
    const t = document.createElement("div");
    t.className = "grupo";
    t.textContent = g.titulo;
    lista.appendChild(t);
    for (const w of g.palabras) lista.appendChild(filaPalabra(w));
  }
}

function buscar(w) {
  hoja.buscada = w;
  hoja.mensaje = "";
  abrirHoja("buscar", {}, true);
}

function agregar(i) {
  hoja.mensaje = tel.agregar(i);
  hoja.buscada = "";
  abrirHoja("buscar", {}, true);
}

function pintarFicha(cuerpo, d) {
  $("hoja-titulo").textContent = "Palabra";
  if (!d) { cuerpo.innerHTML = `<div class="vacio">Esta palabra todavía no está en tu libreta.</div>`; return; }
  const f = document.createElement("div");
  f.className = "ficha";
  const meta = [d.ingles, d.etapa].filter(Boolean).join(" · ");
  let html = `<div class="cab"><span class="es">${esc(d.palabra)}</span><span class="meta">${esc(d.tipo)}</span></div>`;
  if (d.definicion) html += `<div class="def">${esc(d.definicion)}</div>`;
  if (meta) html += `<div class="en">${esc(meta)}</div>`;
  if (d.primera) {
    const quien = d.quien ? ` (${esc(d.quien)})` : "";
    html += `<div class="vez">la primera vez${quien}: «${esc(d.primera)}»</div>`;
  }
  if (d.nota) html += `<div class="vez">${esc(d.nota)}</div>`;
  if (d.errores && d.errores.length) {
    html += `<div class="vez">${d.errores.map(([a, b]) => `<span style="text-decoration:line-through;color:var(--error)">${esc(a)}</span> → ${esc(b)}`).join(" · ")}</div>`;
  }
  f.innerHTML = html;
  if (d.etapa !== undefined) {
    const b3 = document.createElement("div");
    b3.className = "botones3";
    const marcar = (m) => () => pintarDe(tel.marcar(d.k, m));
    b3.appendChild(boton(d.marca === "repasar" ? "on" : "", "★ por repasar", marcar("repasar")));
    b3.appendChild(boton(d.marca === "sabida" ? "on" : "", "✓ ya la sé", marcar("sabida")));
    if (d.tiempos.length) {
      b3.appendChild(boton(hoja.verTiempos ? "on" : "", "★ tiempo", () => { hoja.verTiempos = !hoja.verTiempos; pintarDe(tel.detalle(d.k)); }));
    } else {
      b3.appendChild(boton(d.marca === "omitir" ? "on" : "", "⊘ no me interesa", marcar("omitir")));
    }
    f.appendChild(b3);
    if (d.tiempos.length) {
      f.appendChild(boton("boton-texto", d.marca === "omitir" ? "⊘ no me interesa (quitar)" : "⊘ no me interesa", marcar("omitir")));
    }
  }
  cuerpo.appendChild(f);
  if (hoja.verTiempos && d.tiempos.length) {
    const ts = document.createElement("div");
    ts.className = "tiempos";
    const orden = [...d.tiempos].sort((a, b) => (b.vistas.length > 0) - (a.vistas.length > 0));
    for (const t of orden) {
      const formas = t.formas.map(([p, x]) => (t.vistas.some((v) => v.toLowerCase() === x.toLowerCase()) ? `<b>${esc(x)}</b>` : esc(x))).join(", ");
      ts.appendChild(boton(`tiempo${t.vistas.length ? " visto" : ""}`,
        `<div class="nom"><span>${esc(t.nombre)}</span><span class="estrella">${t.marcado ? "★ por repasar" : ""}</span></div>` +
        `<div class="formas">${formas}</div>`,
        () => pintarDe(tel.marcar_tiempo(d.k, t.t))));
    }
    const ayuda = document.createElement("div");
    ayuda.className = "vacio";
    ayuda.textContent = "Toca un tiempo para marcarlo ★: el repaso te preguntará ese verbo en ese tiempo.";
    cuerpo.appendChild(ayuda);
    cuerpo.appendChild(ts);
  }
  function pintarDe(json) { cuerpo.replaceChildren(); pintarFicha(cuerpo, JSON.parse(json)); }
}

// ====================================================================== wiring
function conectar() {
  $("pagina").addEventListener("click", tocar);
  $("cartel").addEventListener("click", () => pag.alCartel && pag.alCartel());
  presionLarga();
  $("tarea-form").addEventListener("submit", (e) => { e.preventDefault(); responder($("respuesta").value); });
  $("letra").onclick = () => responder("?");
  $("salir").onclick = salir;
  $("hoja-cerrar").onclick = cerrarHoja;
  $("velo").onclick = cerrarHoja;
  $("hoja-atras").onclick = () => {
    const [t, a] = hoja.pila.pop() || [];
    if (t) { hoja.tipo = null; abrirHoja(t, a, false); hoja.args = a; } else cerrarHoja();
  };
  for (const b of document.querySelectorAll(".barra button")) {
    b.onclick = () => {
      const a = b.dataset.accion;
      if (a === "ingles") {
        if (pag.ultimo) ponerIngles(pag.ultimo, !pag.ultimo._ingles);
        marcarIngles();
        alFondo();
      } else if (a === "sonido") {
        sonido.desbloquear();
        const mudo = sonido.alternar();
        b.classList.toggle("on", mudo);
        b.querySelector("span").textContent = mudo ? "sin sonido" : "sonido";
      } else {
        hoja.verTiempos = false;
        if (a === "buscar") { hoja.buscada = ""; hoja.mensaje = ""; }
        abrirHoja(a);
      }
    };
  }
  // a keyboard (testing on the PC): Enter = tap
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest && e.target.closest("input, button, textarea")) return;
    if (!$("historia").classList.contains("activa") || !$("hoja").hidden) return;
    e.preventDefault();
    tocar({ target: $("parrafos") });
  });
  // the keyboard on the phone: keep the answer above it
  if (window.visualViewport) {
    const ajustar = () => {
      document.documentElement.style.setProperty("--alto", `${window.visualViewport.height}px`);
      window.scrollTo(0, 0);
      if (document.activeElement === $("respuesta")) alFondo();
    };
    visualViewport.addEventListener("resize", ajustar);
    ajustar();
  }
  document.addEventListener("visibilitychange", () => {
    if (!tel) return;
    if (document.hidden) {
      try { tel.guardar(); } catch (e) { console.warn(e); }
      nube.subir();
      sonido.pausar(true);
    } else {
      sonido.pausar(false);
      nube.revisar();
    }
  });
  window.addEventListener("pagehide", () => { try { tel && tel.guardar(); } catch { /* closing */ } nube.subir(); });
}

conectar();
arrancar();

// for the tests (web/prueba.py) and for looking around in the console
window.panqueque = { ui, pag, nube, sonido, get tel() { return tel; }, get py() { return py; } };
