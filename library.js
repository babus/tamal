// A private reading library: drop Malayalam PDFs in a folder, read them in Tamil script.
// Each PDF becomes text files in <dir>/.tamal/ (Malayalam and Tamil, pages split by \f) and
// an album in a reader served on 127.0.0.1 only. The folder is meant to be a .noindex one
// (see BOX-POLICY.md), so the PDFs, the text and the reader's data stay on this Mac.
//
// A book is read a page at a time into <dir>/.tamal/<name>.pages/, so its album opens while
// OCR is still going, and a stopped run picks up where it left off.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { convert } = require('./extension/tamal');
const { cleanPages, extractPages, ocrPages, ocrUnavailable, pageNeedsOcr, TESSDATA } = require('./pdf');

const DEFAULT_DIR = path.resolve(__dirname, '..', 'voicelab', 'data', 'text.noindex');
const STABLE_MS = 3000; // a PDF still being copied in keeps changing; wait until it settles
const MALAYALAM = /[ഀ-ൿ]/;

function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function writePrivate(file, text) {
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const sameFile = (a, stat) => a && a.size === stat.size && a.mtimeMs === stat.mtimeMs;

class Library {
  constructor(dir, { ocr = 'auto', tessdata = TESSDATA } = {}) {
    this.dir = path.resolve(dir);
    this.out = path.join(this.dir, '.tamal'); // a dot name, so voicelab doesn't list it as a batch folder
    this.ocr = ocr;
    this.tessdata = tessdata;
    this.state = new Map(); // id → { status, done, total, read, pages, error }
    this.queue = [];
    this.busy = false;
  }

  files(id) {
    const base = path.join(this.out, id);
    return { meta: `${base}.json`, ml: `${base}.ml.txt`, ta: `${base}.tamil.txt`, pages: `${base}.pages` };
  }

  pageFile(id, n) {
    return path.join(this.files(id).pages, `${String(n).padStart(4, '0')}.txt`);
  }

  meta(id) {
    return readJson(this.files(id).meta);
  }

  // PDFs at the top of the folder, keyed by file name without .pdf.
  pdfs() {
    return fs.readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.pdf$/i.test(e.name) && !/\.tamil\.pdf$/i.test(e.name))
      .map((e) => ({ id: e.name.replace(/\.pdf$/i, ''), file: path.join(this.dir, e.name), stat: fs.statSync(path.join(this.dir, e.name)) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  // Queue every PDF whose text is missing or older than the PDF. Returns the albums.
  scan() {
    privateDir(this.dir);
    privateDir(this.out);
    const albums = [];
    for (const { id, file, stat } of this.pdfs()) {
      const meta = this.meta(id);
      const fresh = sameFile(meta, stat);
      let st = this.state.get(id);
      if (st?.status === 'error' && !sameFile(st, stat)) {
        this.state.delete(id); // the PDF was replaced: try again
        st = undefined;
      }
      if (!fresh && !st && Date.now() - stat.mtimeMs > STABLE_MS) {
        this.state.set(id, st = { status: 'queued' });
        this.queue.push({ id, file, stat });
      }
      albums.push({
        id,
        title: convert(id),
        pages: fresh ? meta.pages : st?.pages || 0,
        read: fresh ? meta.pages : st?.read || 0, // pages ready to show
        ocrPages: fresh ? meta.ocrPages : 0,
        garbled: fresh ? meta.garbled : 0,
        added: stat.mtimeMs,
        status: fresh ? 'ready' : st?.status || 'waiting',
        done: st?.done, total: st?.total, error: st?.error,
      });
    }
    this.next();
    return albums;
  }

  async next() {
    if (this.busy || !this.queue.length) return;
    this.busy = true;
    const { id, file, stat } = this.queue.shift();
    const st = this.state.get(id);
    st.status = 'converting';
    const started = Date.now();
    try {
      const r = await this.read(id, file, stat, st);
      const f = this.files(id);
      writePrivate(f.ml, `${r.pages.join('\n\f')}\n`);
      writePrivate(f.ta, `${r.pages.map((p) => convert(p)).join('\n\f')}\n`);
      writePrivate(f.meta, JSON.stringify({ size: stat.size, mtimeMs: stat.mtimeMs, pages: r.pages.length, ocrPages: r.ocrPages, garbled: r.garbled }));
      fs.rmSync(f.pages, { recursive: true, force: true });
      this.state.delete(id);
      const via = r.ocrPages ? `, ${r.ocrPages} by OCR` : '';
      console.log(`✓ ${id}: ${r.pages.length} pages${via} in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (e) {
      Object.assign(st, { status: 'error', error: e.message, size: stat.size, mtimeMs: stat.mtimeMs });
      console.log(`✗ ${id}: ${e.message}`);
    } finally {
      this.busy = false;
      this.next();
    }
  }

  // Read a PDF into <id>.pages/, one file per page, keeping pages read by an earlier run of
  // the same PDF. Pages with a good text layer are written at once; the rest go to OCR.
  async read(id, file, stat, st) {
    const dir = this.files(id).pages;
    const source = path.join(dir, 'source.json');
    if (!sameFile(readJson(source), stat)) fs.rmSync(dir, { recursive: true, force: true });
    privateDir(dir);
    // Page images left by a run that was stopped mid-page.
    for (const e of fs.readdirSync(dir)) if (e.startsWith('tamal-ocr-')) fs.rmSync(path.join(dir, e), { recursive: true, force: true });
    writePrivate(source, JSON.stringify({ size: stat.size, mtimeMs: stat.mtimeMs }));

    const raw = extractPages(file);
    const wanted = this.ocr === 'off' ? [] : raw.map((p, i) => (this.ocr === 'force' || pageNeedsOcr(p) ? i + 1 : 0)).filter(Boolean);
    const noOcr = wanted.length ? ocrUnavailable(this.tessdata) : null;
    if (noOcr && this.ocr === 'force') throw new Error(`Can't OCR: ${noOcr}`);
    const viaOcr = new Set(noOcr ? [] : wanted);
    raw.forEach((text, i) => { if (!viaOcr.has(i + 1)) writePrivate(this.pageFile(id, i + 1), text); });
    const todo = [...viaOcr].filter((n) => !fs.existsSync(this.pageFile(id, n)));
    Object.assign(st, { pages: raw.length, total: viaOcr.size, done: viaOcr.size - todo.length, read: raw.length - todo.length });

    if (todo.length) {
      await ocrPages(file, todo, this.tessdata, null, {
        tmpRoot: dir, // page images stay inside the .noindex folder
        dpi: 200, // as accurate as 300 dpi on book text (measured), and much faster to render and read
        onPage: (n, text) => { writePrivate(this.pageFile(id, n), text); st.done++; st.read++; },
      });
    }
    const pages = raw.map((_, i) => fs.readFileSync(this.pageFile(id, i + 1), 'utf8'));
    if (!pages.some((p) => MALAYALAM.test(p))) {
      throw new Error(noOcr ? `no Malayalam text in the PDF, and can't OCR: ${noOcr}` : 'no Malayalam text found');
    }
    const garbled = viaOcr.size ? 0 : pages.filter((p) => pageNeedsOcr(p)).length;
    return { pages: cleanPages(pages), ocrPages: viaOcr.size, garbled };
  }

  // An album's pages, in Malayalam; the reader converts them, so it can show either script.
  // While a book is still being read, pages not read yet are null.
  album(id) {
    const pdf = this.pdfs().find((p) => p.id === id);
    if (!pdf) return null;
    const f = this.files(id);
    if (sameFile(this.meta(id), pdf.stat)) {
      const text = fs.readFileSync(f.ml, 'utf8').replace(/\n$/, '');
      return { id, title: convert(id), pages: text.split('\n\f'), complete: true };
    }
    const st = this.state.get(id);
    if (st?.status !== 'converting' || !st.pages) return null;
    const raw = Array.from({ length: st.pages }, (_, i) => {
      try { return fs.readFileSync(this.pageFile(id, i + 1), 'utf8'); } catch { return null; }
    });
    const clean = cleanPages(raw.map((p) => p || ''));
    return { id, title: convert(id), pages: raw.map((p, i) => (p === null ? null : clean[i])), complete: false };
  }

  // Convert what's waiting and resolve when the queue is empty (for --convert-only).
  async drain() {
    for (;;) {
      const albums = this.scan();
      if (!this.busy && !this.queue.length && !albums.some((a) => a.status === 'waiting')) return albums;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

const PAGE = path.join(__dirname, 'library.html');
const TAMAL_JS = path.join(__dirname, 'extension', 'tamal.js');

function serve(library, port) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const send = (res, code, type, body) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(body);
  };
  const json = (res, code, body) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(body));

  const server = http.createServer((req, res) => {
    // Refuse other host names, so a web page can't reach the library by DNS rebinding.
    if (!allowedHosts.has(req.headers.host) || req.method !== 'GET') return send(res, 403, 'text/plain', 'Forbidden');
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(PAGE));
      if (url.pathname === '/tamal.js') return send(res, 200, 'text/javascript; charset=utf-8', fs.readFileSync(TAMAL_JS));
      if (url.pathname === '/api/albums') return json(res, 200, { dir: library.dir, albums: library.scan() });
      const m = url.pathname.match(/^\/api\/albums\/([^/]+)$/);
      if (m) {
        const album = library.album(decodeURIComponent(m[1]));
        return album ? json(res, 200, album) : json(res, 404, { error: 'No such album' });
      }
      send(res, 404, 'text/plain', 'Not found');
    } catch (e) {
      json(res, 500, { error: e.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { Library, serve, DEFAULT_DIR };
