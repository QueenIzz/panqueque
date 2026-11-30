// Where the game's files are: Isabel's OneDrive (Microsoft Graph), or, for testing on the PC,
// web/dev.py (the project folder, with the saves in a scratch copy).
//
// Both give the same calls:
//   listar(carpeta)               -> [{ruta, version, etag, url?}]  every file below it
//   leer(ruta, url?)              -> ArrayBuffer
//   escribir(ruta, texto, etag)   -> {etag, version} | {conflicto: true}   (etag null = a new file)
// `version` changes when the content changes; `etag` is what a write must match.

const CACHE = "panqueque-archivos-1";

// ------------------------------------------------------------------ cache of unchanged files
export async function conCache(ruta, version, traer) {
  const clave = `https://cache.panqueque/${encodeURI(ruta)}`;
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* private mode: no cache */ }
  if (cache && version) {
    const r = await cache.match(clave);
    if (r && r.headers.get("x-version") === version) return await r.arrayBuffer();
  }
  const datos = await traer();
  if (cache && version) {
    try {
      await cache.put(clave, new Response(datos.slice(0), { headers: { "x-version": version } }));
    } catch { /* full: fine */ }
  }
  return datos;
}

// ------------------------------------------------------------------ the PC test server
export class AlmacenLocal {
  constructor() { this.nombre = "prueba en la PC"; }
  async entrar() { return true; }
  async listar(carpeta) {
    const r = await fetch(`/almacen/lista?carpeta=${encodeURIComponent(carpeta)}`);
    if (!r.ok) throw new Error(`lista ${carpeta}: ${r.status}`);
    return await r.json();
  }
  async leer(ruta) {
    const r = await fetch(`/almacen/archivo?ruta=${encodeURIComponent(ruta)}`);
    if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
    return await r.arrayBuffer();
  }
  async escribir(ruta, texto, etag) {
    const r = await fetch(`/almacen/archivo?ruta=${encodeURIComponent(ruta)}`, {
      method: "PUT", body: texto,
      headers: etag ? { "If-Match": etag } : { "If-None-Match": "*" },
    });
    if (r.status === 412 || r.status === 409) return { conflicto: true };
    if (!r.ok) throw new Error(`guardar ${ruta}: ${r.status}`);
    return await r.json();
  }
}

// ------------------------------------------------------------------ OneDrive
const GRAPH = "https://graph.microsoft.com/v1.0/me/drive";
const ALCANCE = "Files.ReadWrite offline_access";

function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export class AlmacenOneDrive {
  constructor(conf) {
    this.nombre = "OneDrive";
    this.conf = conf;
    this.base = conf.carpeta.replace(/^\/+|\/+$/g, "");
    this.redirect = location.origin + location.pathname;
  }

  // --- sign-in: authorization code + PKCE, no library
  get token() { try { return JSON.parse(localStorage.getItem("panqueque-token") || "null"); } catch { return null; } }
  set token(t) { localStorage.setItem("panqueque-token", JSON.stringify(t)); }

  async entrar() {
    // back from Microsoft's sign-in page?
    const q = new URLSearchParams(location.search);
    if (q.get("code") && q.get("state") === sessionStorage.getItem("panqueque-estado")) {
      await this._pedirToken({ grant_type: "authorization_code", code: q.get("code"),
        code_verifier: sessionStorage.getItem("panqueque-verificador") });
      history.replaceState(null, "", this.redirect);
      return true;
    }
    if (q.get("error")) {
      history.replaceState(null, "", this.redirect);
      throw new Error(q.get("error_description") || q.get("error"));
    }
    const t = this.token;
    if (t && t.refresh_token) {
      try { await this._acceso(); return true; } catch { /* sign in again */ }
    }
    return false;
  }

  async irAMicrosoft() {
    const verificador = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const reto = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador)));
    const estado = b64url(crypto.getRandomValues(new Uint8Array(12)));
    sessionStorage.setItem("panqueque-verificador", verificador);
    sessionStorage.setItem("panqueque-estado", estado);
    const p = new URLSearchParams({ client_id: this.conf.clientId, response_type: "code", redirect_uri: this.redirect,
      scope: ALCANCE, code_challenge: reto, code_challenge_method: "S256", state: estado, response_mode: "query" });
    location.href = `${this.conf.autoridad}/oauth2/v2.0/authorize?${p}`;
  }

  async _pedirToken(campos) {
    const r = await fetch(`${this.conf.autoridad}/oauth2/v2.0/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.conf.clientId, redirect_uri: this.redirect, scope: ALCANCE, ...campos }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error_description || d.error || `token ${r.status}`);
    this.token = { access_token: d.access_token, refresh_token: d.refresh_token || this.token?.refresh_token,
      vence: Date.now() + (d.expires_in - 120) * 1000 };
  }

  async _acceso() {
    const t = this.token;
    if (!t) throw new Error("sin sesión");
    if (Date.now() > t.vence) await this._pedirToken({ grant_type: "refresh_token", refresh_token: t.refresh_token });
    return this.token.access_token;
  }

  async _graph(url, opciones = {}) {
    for (let intento = 0; intento < 4; intento++) {
      const r = await fetch(url, { ...opciones, headers: { ...(opciones.headers || {}), Authorization: `Bearer ${await this._acceso()}` } });
      if (r.status === 401 && intento === 0) { this.token = { ...this.token, vence: 0 }; continue; }
      if (r.status === 429 || r.status >= 500) {
        await new Promise((ok) => setTimeout(ok, 800 * 2 ** intento));
        continue;
      }
      return r;
    }
    throw new Error("OneDrive no responde");
  }

  _ruta(ruta) { return `${GRAPH}/root:/${encodeURI(`${this.base}/${ruta}`.replace(/\/+$/, ""))}`; }

  async listar(carpeta) {
    const out = [];
    const recorrer = async (rel) => {
      let url = `${this._ruta(rel)}:/children?$top=999`;
      while (url) {
        const r = await this._graph(url);
        if (r.status === 404) return;
        if (!r.ok) throw new Error(`OneDrive ${rel}: ${r.status}`);
        const d = await r.json();
        const sub = [];
        for (const it of d.value) {
          const ruta = `${rel}/${it.name}`;
          if (it.folder) sub.push(recorrer(ruta));
          else if (it.file) out.push({ ruta, version: it.cTag || it.eTag, etag: it.eTag, url: it["@microsoft.graph.downloadUrl"] });
        }
        await Promise.all(sub);
        url = d["@odata.nextLink"];
      }
    };
    await recorrer(carpeta.replace(/\/+$/, ""));
    return out;
  }

  async leer(ruta, url) {
    if (!url) {
      const r = await this._graph(this._ruta(ruta));
      if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
      url = (await r.json())["@microsoft.graph.downloadUrl"];
    }
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
    return await r.arrayBuffer();
  }

  async escribir(ruta, texto, etag) {
    const r = await this._graph(`${this._ruta(ruta)}:/content`, {
      method: "PUT", body: texto,
      headers: { "Content-Type": "application/json", ...(etag ? { "If-Match": etag } : { "If-None-Match": "*" }) },
    });
    if (r.status === 412 || r.status === 409 || (etag && r.status === 404)) return { conflicto: true };
    if (!r.ok) throw new Error(`guardar ${ruta}: ${r.status}`);
    const it = await r.json();
    return { etag: it.eTag, version: it.cTag || it.eTag };
  }
}
