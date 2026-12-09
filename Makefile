VERSION := $(shell node -p "require('./extension/manifest.json').version")

.PHONY: test zip store site serve-site tessdata library clean

test:
	node test.js

# Chrome Web Store upload: dist/tamal-<version>.zip
zip: test
	@mkdir -p dist
	rm -f dist/tamal-$(VERSION).zip
	cd extension && zip -qr -X ../dist/tamal-$(VERSION).zip . -x '.*'
	@echo "dist/tamal-$(VERSION).zip"

# Chrome Web Store screenshots and promo tiles: store/src/*.html → store/*.png
store:
	node store/render.js

# Web page for GitHub Pages (babu.work/tamal/): site/ plus the converter, icon and link-preview image,
# and for the camera reader (read.html) the OCR engine and Malayalam model, served from ocr/.
# Needs `npm ci` and `make tessdata` first.
OCR_VERSION := $(shell node -p "require('./node_modules/tesseract.js/package.json').version" 2>/dev/null)

site: tessdata
	@[ -n "$(OCR_VERSION)" ] || { echo "tesseract.js is missing: run npm ci"; exit 1; }
	rm -rf dist/site && mkdir -p dist/site/ocr
	cp site/* dist/site/
	sed -i.bak 's/__OCR_VERSION__/$(OCR_VERSION)/' dist/site/sw.js && rm dist/site/sw.js.bak
	cp extension/tamal.js dist/site/
	cp extension/icons/128.png dist/site/icon.png
	cp store/promo-marquee.png dist/site/og.png
	cp node_modules/tesseract.js/dist/tesseract.min.js node_modules/tesseract.js/dist/worker.min.js dist/site/ocr/
	cp node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js dist/site/ocr/
	cp tessdata/mal.traineddata dist/site/ocr/
	@echo "dist/site"

# Serve dist/site on this Mac to try the pages: http://127.0.0.1:8788/read.html (camera works on localhost only).
serve-site: site
	cd dist/site && python3 -m http.server 8788 --bind 127.0.0.1

# OCR models for `tamal pdf` (Malayalam, plus English for stray Latin text): about 9 MB, not committed.
tessdata:
	@mkdir -p tessdata
	cd tessdata && for l in mal eng; do [ -f $$l.traineddata ] || curl -fLO https://github.com/tesseract-ocr/tessdata_fast/raw/main/$$l.traineddata; done

# Private reading library: PDFs in ../voicelab/data/text.noindex as albums at http://127.0.0.1:8787
library:
	node cli.js library

clean:
	rm -rf dist
