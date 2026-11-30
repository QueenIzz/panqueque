"""Try the phone version on the PC, without OneDrive:

    .venv\\Scripts\\python web\\dev.py            then open http://localhost:8765

It serves web/ and stands in for OneDrive: the page reads panqueque/, contenido/ and movil/
straight from the project folder. The saves are a COPY of partidas/ in a scratch folder
(made fresh each start; --seguir keeps the last one), so Isabel's real saves are never
written. --partidas DIR uses another folder (e.g. an empty one: a first-time player).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import shutil
import tempfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

WEB = Path(__file__).resolve().parent
RAIZ = WEB.parent
CARPETAS = {"panqueque", "contenido", "partidas", "movil"}
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")


def version(f: Path) -> str:
    """Saves: their content (a write must match it exactly). Everything else: size and time."""
    if f.suffix == ".json" and f.parent.name != "movil":
        return hashlib.sha1(f.read_bytes()).hexdigest()[:16]
    st = f.stat()
    return f"{st.st_size}-{st.st_mtime_ns}"


class Servidor(SimpleHTTPRequestHandler):
    partidas: Path = Path()

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(WEB), **k)

    def log_message(self, fmt, *args):
        if "/almacen/" in (self.path or "") and self.command == "PUT":
            super().log_message(fmt, *args)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _real(self, ruta: str) -> Path | None:
        partes = Path(ruta).parts
        if not partes or partes[0] not in CARPETAS or ".." in partes:
            return None
        if partes[0] == "partidas":
            return self.partidas.joinpath(*partes[1:])
        return RAIZ.joinpath(*partes)

    def _json(self, d, codigo=200):
        cuerpo = json.dumps(d).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/almacen/hola":
            return self._json({"hola": True})
        if u.path == "/almacen/lista":
            base = self._real(q.get("carpeta", ""))
            if base is None:
                return self._json({"error": "carpeta"}, 404)
            out = []
            if base.is_dir():
                raiz = q["carpeta"].rstrip("/")
                for f in sorted(base.rglob("*")):
                    if f.is_file() and not f.name.endswith(".tmp"):
                        v = version(f)
                        out.append({"ruta": f"{raiz}/{f.relative_to(base).as_posix()}", "version": v, "etag": v})
            return self._json(out)
        if u.path == "/almacen/archivo":
            f = self._real(q.get("ruta", ""))
            if f is None or not f.is_file():
                return self._json({"error": "no existe"}, 404)
            datos = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(datos)))
            self.end_headers()
            self.wfile.write(datos)
            return
        return super().do_GET()

    def do_PUT(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        ruta = q.get("ruta", "")
        f = self._real(ruta)
        if u.path != "/almacen/archivo" or f is None or not ruta.startswith("partidas/"):
            return self._json({"error": "solo se escribe en partidas/"}, 403)
        datos = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        si = self.headers.get("If-Match")
        if si and (not f.exists() or version(f) != si):
            return self._json({"error": "cambió"}, 412)
        if self.headers.get("If-None-Match") == "*" and f.exists():
            return self._json({"error": "ya existe"}, 412)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(datos)
        v = version(f)
        return self._json({"etag": v, "version": v})


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--puerto", type=int, default=8765)
    ap.add_argument("--partidas", help="carpeta de partidas para la prueba (nunca partidas/ de verdad)")
    ap.add_argument("--seguir", action="store_true", help="no volver a copiar partidas/: seguir la prueba anterior")
    ap.add_argument("--red", action="store_true", help="abrir también a la red de la casa (para probar en el iPhone)")
    a = ap.parse_args()
    if a.partidas:
        carpeta = Path(a.partidas).resolve()
        if carpeta == (RAIZ / "partidas").resolve():
            raise SystemExit("esa es la carpeta de partidas de verdad: usa una copia")
        carpeta.mkdir(parents=True, exist_ok=True)
    else:
        carpeta = Path(tempfile.gettempdir()) / "panqueque-web-partidas"
        if not a.seguir:
            shutil.rmtree(carpeta, ignore_errors=True)
            carpeta.mkdir(parents=True)
            for f in (RAIZ / "partidas").glob("*.json"):
                if f.name != "prueba.json" and not f.name.startswith("libreta-prueba"):
                    shutil.copy2(f, carpeta / f.name)
    Servidor.partidas = carpeta
    host = "0.0.0.0" if a.red else "127.0.0.1"
    print(f"partidas de prueba: {carpeta}")
    print(f"abre http://localhost:{a.puerto}")
    ThreadingHTTPServer((host, a.puerto), Servidor).serve_forever()


if __name__ == "__main__":
    main()
