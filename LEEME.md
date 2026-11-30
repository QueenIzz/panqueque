# El Último Desayuno en el iPhone

The phone version is a web page that runs the same Python engine as the PC (Pyodide) and reads
the game straight from this OneDrive folder. This folder (`web/`) is only the page: it holds no
story, no sounds and no saves, so it can be public.

## How it works

- After a Microsoft sign-in, the page reads `panqueque/*.py`, `contenido/` (the text), `movil/`
  (compressed sounds, music, radio and dictionary, made by `python -m panqueque movil`) and
  `partidas/` from `OneDrive/Desktop/Projects/Panqueque` (`config.js`, `carpeta`).
- Saves are the same files as the PC's. The page uploads them every 10 seconds and when the app
  goes to the background. It only overwrites a file that hasn't changed since it read it; if the
  PC saved in between, it brings the PC's version in, and the game merges the words or asks
  «Esta partida siguió en la computadora».
- Files are cached on the phone: after the first time, only what changed is downloaded.

## Setting it up (once)

### 1. A Microsoft "app registration" (so the page may open your OneDrive)

1. Go to <https://entra.microsoft.com> (or portal.azure.com) and sign in with the Microsoft
   account that has the OneDrive. If it asks you to create a directory or an Azure account
   first, do that (the free one); nothing here costs money.
2. **App registrations → New registration**
   - Name: `Panqueque`
   - Supported account types: **Personal Microsoft accounts only**
   - Redirect URI: platform **Single-page application (SPA)**, address = where the page will be
     (step 2), e.g. `https://YOUR-GITHUB-NAME.github.io/panqueque/`, with the final `/`.
3. Copy the **Application (client) ID** into `web/config.js` → `clientId`.
4. **API permissions**: it already has `User.Read`; add **Microsoft Graph → Delegated →
   Files.ReadWrite**. (You'll be asked to accept it the first time you sign in.)

`Files.ReadWrite` lets the page read and write your OneDrive files; it only ever opens the
Panqueque folder, and it writes only `partidas/`.

### 2. Put the page online (GitHub Pages)

The page must be on `https://`. One way:

1. A GitHub account, and a public repository named `panqueque` with the contents of `web/`.
2. Repository **Settings → Pages → Deploy from a branch → main / (root)**.
3. The address is `https://YOUR-GITHUB-NAME.github.io/panqueque/`: it must be exactly the
   redirect URI of step 1.

After changing anything in `web/`, push it again. Changes to the story, sounds or engine
don't need this: the phone reads them from OneDrive.

### 3. On the iPhone

1. Open the address in Safari, tap **Entrar con Microsoft**, accept.
2. Share → **Add to Home Screen**: it opens full screen, like an app.
3. Keep the PC's OneDrive syncing, and after adding sounds or words run
   `python -m panqueque movil` on the PC (`revisar` reminds you).

## Testing on the PC (no OneDrive)

    .venv\Scripts\python web\dev.py        then open http://localhost:8765

It reads the project folder directly and plays with a **copy** of `partidas/` (in the temp
folder, fresh each start), so the real saves are never touched. In Edge/Chrome, the device
toolbar (F12 → phone icon) shows it at iPhone size; Enter = tap.
