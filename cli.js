#!/usr/bin/env node
// Usage: tamal [file]   — or pipe Malayalam text on stdin.
//        tamal pdf <file-or-dir> [out-dir] [--ocr auto|force|off] [--pages 1-10] [--tessdata dir]
//        tamal library [dir] [--port 8787] [--ocr auto|force|off] [--convert-only]
const fs = require('fs');
const path = require('path');
const { convert } = require('./extension/tamal');

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(`Usage:
  tamal [file]                          convert text (or pipe it on stdin)
  tamal pdf <file-or-dir> [out-dir]     write <name>.tamil.pdf for each PDF
      --ocr auto|force|off              auto (default) reads scanned and scrambled pages from the page image
      --pages 1-10                      only part of a book
      --tessdata <dir>                  folder with mal.traineddata (default: tessdata/)
  tamal library [dir]                   turn the PDFs in a folder into text and read them as albums
                                        at http://127.0.0.1:8787 (default dir: ../voicelab/data/text.noindex)
      --port 8787                       the reader's port
      --ocr auto|force|off              as for tamal pdf
      --convert-only                    write the text files, then exit without serving

  echo "എന്റെ പേര്" | tamal    # என்டெ பேரு
  tamal pdf book.pdf           # → book.tamil.pdf`);
  process.exit(0);
}

const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };

if (args[0] === 'library') {
  const { Library, serve, DEFAULT_DIR } = require('./library');
  const ocr = option('--ocr');
  const port = Number(option('--port') || 8787);
  const once = args.includes('--convert-only');
  const dir = args.filter((a) => a !== '--convert-only')[1] || DEFAULT_DIR;
  if ((ocr && !['auto', 'force', 'off'].includes(ocr)) || !Number.isInteger(port)) {
    console.error('Usage: tamal library [dir] [--port 8787] [--ocr auto|force|off] [--convert-only]');
    process.exit(1);
  }
  const library = new Library(dir, { ocr });
  if (once) {
    library.drain().then((albums) => {
      console.log(albums.length ? `${albums.filter((a) => a.status === 'ready').length} of ${albums.length} PDFs have text in ${library.out}` : `No PDFs in ${library.dir}`);
      if (albums.some((a) => a.status === 'error')) process.exitCode = 1;
    }).catch((e) => { console.error(e.message); process.exit(1); });
  } else {
    serve(library, port).then(() => {
      const n = library.scan().length;
      setInterval(() => library.scan(), 5000);
      console.log(`Library: ${library.dir} (${n} PDF${n === 1 ? '' : 's'})\nDrop Malayalam PDFs there; each becomes an album.\nRead them at http://127.0.0.1:${port}  (Ctrl+C to stop)`);
    }).catch((e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use; try --port ${port + 1}` : e.message); process.exit(1); });
  }
} else if (args[0] === 'pdf') {
  const { convertPath } = require('./pdf');
  const ocr = option('--ocr');
  const tessdata = option('--tessdata');
  const [first, last] = (option('--pages') || '').split('-').filter(Boolean).map(Number);
  const [, target, outDir] = args;
  if (!target || (ocr && !['auto', 'force', 'off'].includes(ocr))) {
    console.error('Usage: tamal pdf <file-or-dir> [out-dir] [--ocr auto|force|off] [--pages 1-10] [--tessdata dir]');
    process.exit(1);
  }
  const onProgress = process.stderr.isTTY
    ? (file, done, total) => process.stderr.write(`\r  OCR ${path.basename(file)}: ${done}/${total} pages${done === total ? '\n' : ''}`)
    : undefined;
  convertPath(target, { outDir, ocr, tessdata, first, last: last || first, onProgress }).then((results) => {
    for (const r of results) {
      if (!r.output) { console.log(`✗ ${r.input}: ${r.skipped || r.error}`); continue; }
      const via = r.ocrPages ? `, ${r.ocrPages === r.pages ? 'all' : r.ocrPages} read by OCR` : '';
      console.log(`✓ ${r.input} → ${r.output} (${r.pages} pages${via})`);
      if (r.garbled) console.log(`  ⚠ ${r.garbled} of ${r.pages} pages have scrambled text in the PDF itself, so their output is wrong too.\n    ${r.noOcr ? `OCR would fix them, but there is ${r.noOcr}.` : 'Re-run without --ocr off to read those pages from the image instead.'}`);
    }
    if (!results.length) console.log('No PDFs found.');
    if (results.some((r) => !r.output)) process.exitCode = 1;
  }).catch((e) => { console.error(e.message); process.exit(1); });
} else {
  process.stdout.write(convert(fs.readFileSync(args[0] || 0, 'utf8')));
}
