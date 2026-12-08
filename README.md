# Plainform editor

---

Created by AI (Claude Sonnet 5.5) for having an editor and renderer for Plainform files

---

An editor, checker and live preview for **Plainform 1.0**, the YAML form file format. The format and its specification live in their own repository: **plainform** (https://github.com/semper-r/plainform).

> **Not for the open internet.** This app has **no login**. Anyone who can reach it can read and change every `*.plainform.yaml` file in the folder you give it. Run it only on a private network such as a tailnet or your home LAN. If you ever need to reach it from the internet, put a login in front of it first (a reverse proxy with authentication, or a VPN) and do not rely on the app alone.

It is one page with three jobs:

1. **Edit** a Plainform file in a plain text editor with line numbers.
2. **Check** it against the 1.0 spec. Every problem is listed with a line number and a plain-language message; click one to jump to the line.
3. **Try** the form for real. Fill it in, follow the routing, and at the end see the row that *would* be recorded (`submitted_at` plus one column per control). Nothing is sent anywhere.

## Run it

### On your own computer (no server)

Open `dist/plainform-editor.html` in any modern browser (or build it yourself, see Develop). It is a single file with everything inside; it needs no server and no internet.

The text you type is kept in the browser's local storage, so a reload brings it back. **Download** saves it as `<form id>.plainform.yaml`; **Open file...** loads one.

### On a home server (Docker)

The same page can be served next to your files. It then shows a **file tree** on the left. You can only browse folders and open `*.plainform.yaml` files. There is no delete, move, rename, copy or create; use your file manager (for example NextExplorer) for that.

- Files open **read-only**. Turn on **Edit** to change one, then **Save** (Ctrl+S) writes the file on the server. **Download** always sends a copy to the device you are using.
- If the file was changed by something else while you were editing (another tab, NextExplorer, a text editor), Save stops and asks whether to load the server's version, overwrite it with yours, or keep editing.
- Editing the files by hand elsewhere is fine; the editor reads them fresh each time you open one.

```
cp docker-compose.example.yml docker-compose.yml
# edit two lines: the user id (run `id`) and the folder to browse
docker compose up -d --build
```

Then open `http://127.0.0.1:8080` on the server. To reach it from your other devices over the tailnet with HTTPS, use Tailscale's own sharing, for example `tailscale serve --bg 8080` (check `tailscale serve --help`, the syntax has changed between versions).

Settings (environment variables): `PLAINFORM_ROOT` (folder to browse, `/data` in the container), `PLAINFORM_READONLY=1` (refuse every Save), `PORT` (8080), `HOST` (0.0.0.0).

**Security, in plain words.** There is no login, as the warning at the top says. It can only reach what the mounted folder allows. It can only touch `*.plainform.yaml` files inside the one folder you mount, ignores hidden files and links that lead outside it, writes only to files that already exist, and refuses files over 1 MB. Saved text uses plain line endings (a browser text box turns Windows line endings into Unix ones).

## Develop

```
npm install
npm test          # checker, conditions, routing, results and rendering tests
npm run build     # writes dist/plainform-editor.html
npm start         # serves it on port 8080 (PLAINFORM_ROOT=/path/to/forms)
```

```
src/core/conditions.js   reads and evaluates `when` expressions
src/core/validate.js     the checker: file text -> list of problems (+ a model of the form)
src/core/session.js      one person's answers: validation, routing, the results row
src/markdown.js          markdown for text parts (raw HTML is never passed through)
src/render.js            draws a page of the form and connects it to a session
src/app.js               the editor page (standalone and served modes)
src/files.js, src/tree.js  talking to the server, and the file tree
server/server.js         the small file server (Node only, no dependencies)
Dockerfile, docker-compose.example.yml
examples/                two valid example forms
test/                    node:test suites (jsdom is used for the rendering tests)
```

The three files in `src/core/` do not touch the browser, so a server can reuse them to check files and to check submissions.

## License

The code in this repository is under the **MIT licence**, see `LICENSE`.

The Plainform specification is a separate work under CC BY-SA 4.0, kept in the **plainform** repository. The format itself is free for everyone to implement under any licence.

**"Plainform" is the name of an open format.** Software may say it "supports Plainform 1.0" or "reads and writes `.plainform.yaml` files". Please do not use the name for an incompatible format, or suggest that this project endorses your product.
