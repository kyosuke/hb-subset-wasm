import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, 'fixtures');
const wasmPath = join(__dirname, '..', 'dist', 'hb-subset.wasm');
const regularFontPath = join(fixturesDir, 'Roboto-Regular.abc.ttf');

function importFreshModule() {
  const fresh = new URL('../dist/api.js', import.meta.url);
  fresh.searchParams.set('fresh', `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  return import(fresh.href);
}

/** Read the feature tags from the FeatureList of a GSUB or GPOS table */
function featureTags(font, table) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tagAt = (offset) => String.fromCharCode(...font.subarray(offset, offset + 4));
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (tagAt(record) !== table) continue;
    const tableOffset = view.getUint32(record + 8);
    const list = tableOffset + view.getUint16(tableOffset + 6);
    const tags = new Set();
    for (let j = 0; j < view.getUint16(list); j++) tags.add(tagAt(list + 2 + j * 6));
    return [...tags].sort();
  }
  return [];
}

// Dynamic import of the built module
let init, subset;

before(async () => {
  const mod = await import('../dist/index.js');
  init = mod.init;
  subset = mod.subset;
  // Load wasm binary and pass as BufferSource (Node.js path)
  const wasmBinary = await readFile(wasmPath);
  await init(wasmBinary);
});

describe('subset', () => {
  let regularFont;
  let variableFont;

  before(async () => {
    regularFont = await readFile(join(fixturesDir, 'Roboto-Regular.abc.ttf'));
    variableFont = await readFile(join(fixturesDir, 'Roboto-Variable.ABC.ttf'));
  });

  describe('regular font', () => {
    it('should subset by text', async () => {
      const result = await subset(regularFont, { text: 'a' });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      assert.ok(result.length < regularFont.length);
    });

    it('should subset by multiple characters', async () => {
      const result = await subset(regularFont, { text: 'ab' });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should subset by unicode codepoints', async () => {
      const result = await subset(regularFont, { unicodes: [0x61] }); // 'a'
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      assert.ok(result.length < regularFont.length);
    });

    it('should subset by glyph IDs', async () => {
      const result = await subset(regularFont, { glyphIds: [1] });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should accept ArrayBuffer input', async () => {
      const buf = regularFont.buffer.slice(
        regularFont.byteOffset,
        regularFont.byteOffset + regularFont.byteLength,
      );
      const result = await subset(buf, { text: 'a' });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should produce smaller output for fewer characters', async () => {
      const one = await subset(regularFont, { text: 'a' });
      const two = await subset(regularFont, { text: 'abc' });
      assert.ok(one.length <= two.length);
    });

    it('should support retainGids option', async () => {
      const result = await subset(regularFont, { text: 'a', retainGids: true });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should support noHinting option', async () => {
      const withHints = await subset(regularFont, { text: 'a' });
      const noHints = await subset(regularFont, { text: 'a', noHinting: true });
      assert.ok(noHints instanceof Uint8Array);
      assert.ok(noHints.length > 0);
      // No-hint version should be same size or smaller
      assert.ok(noHints.length <= withHints.length);
    });

    it('should support dropTables option', async () => {
      const result = await subset(regularFont, {
        text: 'a',
        dropTables: ['DSIG'],
      });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should produce valid OpenType header', async () => {
      const result = await subset(regularFont, { text: 'a' });
      // Check for valid sfVersion: 0x00010000 (TrueType) or 'OTTO' (CFF)
      const view = new DataView(result.buffer, result.byteOffset, result.byteLength);
      const sfVersion = view.getUint32(0);
      const isTrueType = sfVersion === 0x00010000;
      const isCFF = sfVersion === 0x4F54544F; // 'OTTO'
      assert.ok(isTrueType || isCFF, `Invalid sfVersion: 0x${sfVersion.toString(16)}`);
    });
  });

  describe('variable font', () => {
    it('should subset variable font by text', async () => {
      const result = await subset(variableFont, { text: 'A' });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      assert.ok(result.length < variableFont.length);
    });

    it('should pin variation axis to fixed value', async () => {
      const result = await subset(variableFont, {
        text: 'A',
        variationAxes: { wght: 400 },
      });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      // Pinned font should be smaller than variable (no gvar data for that axis)
      const unpinned = await subset(variableFont, { text: 'A' });
      assert.ok(result.length <= unpinned.length);
    });

    it('should narrow variation axis range', async () => {
      const result = await subset(variableFont, {
        text: 'A',
        variationAxes: { wght: { min: 300, max: 500 } },
      });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });
  });

  describe('error handling', () => {
    it('should throw if not initialized', async () => {
      const mod = await importFreshModule();
      const font = await readFile(regularFontPath);
      await assert.rejects(
        () => mod.subset(font, { text: 'a' }),
        { message: /not initialized/ },
      );
    });

    it('should throw on empty options', async () => {
      await assert.rejects(
        () => subset(regularFont, {}),
        { message: /At least one of text, unicodes, or glyphIds must be provided/ },
      );
    });

    it('should throw on invalid font data', async () => {
      await assert.rejects(
        () => subset(new Uint8Array([0, 0, 0, 0]), { text: 'a' }),
        { message: /Subset failed/ },
      );
    });

    it('should throw on empty font data', async () => {
      await assert.rejects(
        () => subset(new Uint8Array(0), { text: 'a' }),
        { message: /fontData must not be empty/ },
      );
    });

    it('should throw on invalid unicode codepoint', async () => {
      await assert.rejects(
        () => subset(regularFont, { unicodes: [-1] }),
        { message: /unicodes\[0\] must be an integer/ },
      );
    });

    it('should throw on invalid glyph ID', async () => {
      await assert.rejects(
        () => subset(regularFont, { glyphIds: [1.5] }),
        { message: /glyphIds\[0\] must be an integer/ },
      );
    });

    it('should throw on malformed OpenType tag', async () => {
      await assert.rejects(
        () => subset(regularFont, { text: 'a', passthroughTables: ['GS'] }),
        { message: /passthroughTables\[0\] must be exactly 4 printable ASCII characters/ },
      );
    });

    it('should throw on invalid variation axis range', async () => {
      await assert.rejects(
        () => subset(regularFont, { text: 'a', variationAxes: { wght: { min: 700, max: 300 } } }),
        { message: /variationAxes\.wght\.min must be <= variationAxes\.wght\.max/ },
      );
    });

    it('should surface pin-axis failures from HarfBuzz', async () => {
      await assert.rejects(
        () => subset(variableFont, { text: 'A', variationAxes: { xxxx: 400 } }),
        { message: /Failed to pin variation axis/ },
      );
    });

    it('should surface axis-range failures from HarfBuzz', async () => {
      await assert.rejects(
        () => subset(variableFont, { text: 'A', variationAxes: { xxxx: { min: 300, max: 500 } } }),
        { message: /Failed to set variation axis range/ },
      );
    });
  });

  describe('initialization paths', () => {
    it('should be safe when init is called concurrently', async () => {
      const mod = await importFreshModule();
      const wasmBinary = await readFile(wasmPath);
      const font = await readFile(regularFontPath);

      await Promise.all([mod.init(wasmBinary), mod.init(wasmBinary), mod.init(wasmBinary)]);
      const result = await mod.subset(font, { text: 'a' });

      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should initialize from WebAssembly.Module', async () => {
      const mod = await importFreshModule();
      const wasmBinary = await readFile(wasmPath);
      const wasmModule = await WebAssembly.compile(wasmBinary);
      const font = await readFile(regularFontPath);

      await mod.init(wasmModule);
      const result = await mod.subset(font, { text: 'a' });

      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should initialize from Response', async () => {
      const mod = await importFreshModule();
      const wasmBinary = await readFile(wasmPath);
      const font = await readFile(regularFontPath);
      const response = new Response(wasmBinary, {
        headers: { 'content-type': 'application/octet-stream' },
      });

      await mod.init(response);
      const result = await mod.subset(font, { text: 'a' });

      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });
  });

  describe('NotoSansJP variable font (CFF/OTF)', () => {
    let notoFont;

    before(async () => {
      notoFont = await readFile(join(fixturesDir, 'NotoSansJP-VF.otf'));
    });

    it('should subset Japanese text', async () => {
      const result = await subset(notoFont, { text: 'こんにちは世界' });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      // 7.8MB font should shrink dramatically for 7 characters
      assert.ok(result.length < notoFont.length / 10);
    });

    it('should subset mixed Japanese and Latin text', async () => {
      const result = await subset(notoFont, { text: 'Hello世界123' });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      assert.ok(result.length < notoFont.length / 10);
    });

    it('should subset kanji by unicode codepoints', async () => {
      // 漢字: U+6F22 U+5B57
      const result = await subset(notoFont, { unicodes: [0x6F22, 0x5B57] });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should produce valid CFF OpenType header', async () => {
      const result = await subset(notoFont, { text: 'あ' });
      const view = new DataView(result.buffer, result.byteOffset, result.byteLength);
      const sfVersion = view.getUint32(0);
      // NotoSansJP is CFF-based → expects 'OTTO'
      assert.equal(sfVersion, 0x4F54544F, `Expected OTTO, got 0x${sfVersion.toString(16)}`);
    });

    it('should pin wght axis on CFF variable font', async () => {
      const pinned = await subset(notoFont, {
        text: 'あいう',
        variationAxes: { wght: 400 },
      });
      const unpinned = await subset(notoFont, { text: 'あいう' });
      assert.ok(pinned instanceof Uint8Array);
      assert.ok(pinned.length > 0);
      assert.ok(pinned.length <= unpinned.length);
    });

    it('should narrow wght axis range on CFF variable font', async () => {
      const result = await subset(notoFont, {
        text: 'あいう',
        variationAxes: { wght: { min: 300, max: 500 } },
      });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });

    it('should handle large character set efficiently', async () => {
      // Common hiragana + katakana
      const hiragana = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん';
      const katakana = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン';
      const result = await subset(notoFont, { text: hiragana + katakana });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
      assert.ok(result.length < notoFont.length / 5);
    });

    it('should support noHinting with CFF font', async () => {
      const withHints = await subset(notoFont, { text: 'あ' });
      const noHints = await subset(notoFont, { text: 'あ', noHinting: true });
      assert.ok(noHints instanceof Uint8Array);
      assert.ok(noHints.length > 0);
      assert.ok(noHints.length <= withHints.length);
    });
  });

  describe('layoutFeatures', () => {
    let notoFont;

    before(async () => {
      notoFont = await readFile(join(fixturesDir, 'NotoSansJP-VF.otf'));
    });

    it('should retain all layout features with "*"', async () => {
      const defaultResult = await subset(notoFont, { text: 'こんにちは' });
      const allFeatures = await subset(notoFont, { text: 'こんにちは', layoutFeatures: '*' });
      assert.ok(allFeatures instanceof Uint8Array);
      assert.ok(allFeatures.length > 0);
      // Retaining all features should produce equal or larger output
      assert.ok(allFeatures.length >= defaultResult.length,
        `Expected allFeatures (${allFeatures.length}) >= default (${defaultResult.length})`);
    });

    it('should retain specific layout features by tag', async () => {
      const defaultResult = await subset(notoFont, { text: 'こんにちは' });
      const withPalt = await subset(notoFont, { text: 'こんにちは', layoutFeatures: ['palt'] });
      assert.ok(withPalt instanceof Uint8Array);
      assert.ok(withPalt.length > 0);
      // Adding palt back should produce equal or larger output
      assert.ok(withPalt.length >= defaultResult.length,
        `Expected withPalt (${withPalt.length}) >= default (${defaultResult.length})`);
    });

    it('should retain multiple specific layout features', async () => {
      const withOne = await subset(notoFont, { text: 'こんにちは', layoutFeatures: ['palt'] });
      const withMultiple = await subset(notoFont, { text: 'こんにちは', layoutFeatures: ['palt', 'mark', 'vert'] });
      assert.ok(withMultiple instanceof Uint8Array);
      assert.ok(withMultiple.length >= withOne.length,
        `Expected withMultiple (${withMultiple.length}) >= withOne (${withOne.length})`);
    });

    it('should keep default behavior when layoutFeatures is undefined', async () => {
      const withoutOption = await subset(notoFont, { text: 'こんにちは' });
      const withUndefined = await subset(notoFont, { text: 'こんにちは', layoutFeatures: undefined });
      assert.equal(withoutOption.length, withUndefined.length);
    });

    it('should add tags to the default set with an array', async () => {
      const text = 'こんにちは、世界。';
      const defaultResult = await subset(notoFont, { text });
      const withKern = await subset(notoFont, { text, layoutFeatures: ['kern'] });
      assert.deepEqual(featureTags(withKern, 'GSUB'), featureTags(defaultResult, 'GSUB'));
      assert.deepEqual(featureTags(withKern, 'GPOS'), featureTags(defaultResult, 'GPOS'));
      assert.ok(featureTags(withKern, 'GSUB').includes('vert'));
    });

    it('should retain only the listed features with { only }', async () => {
      const text = 'こんにちは、世界。';
      const defaultResult = await subset(notoFont, { text });
      const result = await subset(notoFont, { text, layoutFeatures: { only: ['kern', 'palt'] } });
      assert.deepEqual(featureTags(result, 'GSUB'), []);
      assert.deepEqual(featureTags(result, 'GPOS'), ['kern', 'palt']);
      assert.ok(result.length < defaultResult.length,
        `Expected only (${result.length}) < default (${defaultResult.length})`);
    });

    it('should drop all features with an empty { only }', async () => {
      const result = await subset(notoFont, { text: 'こんにちは、世界。', layoutFeatures: { only: [] } });
      assert.deepEqual(featureTags(result, 'GSUB'), []);
      assert.deepEqual(featureTags(result, 'GPOS'), []);
    });

    it('should throw on invalid { only } values', async () => {
      for (const layoutFeatures of [{}, { only: 'kern' }, null]) {
        await assert.rejects(
          () => subset(notoFont, { text: 'あ', layoutFeatures }),
          { message: /layoutFeatures must be .* or \{ only: \[\.\.\.\] \}/ },
        );
      }
      await assert.rejects(
        () => subset(notoFont, { text: 'あ', layoutFeatures: { only: ['pa'] } }),
        { message: /layoutFeatures\.only\[0\] must be exactly 4 printable ASCII characters/ },
      );
    });

    it('should throw on invalid layoutFeatures value', async () => {
      await assert.rejects(
        () => subset(notoFont, { text: 'あ', layoutFeatures: 42 }),
        { message: /layoutFeatures must be '\*' or an array of OpenType tags/ },
      );
    });

    it('should throw on invalid tag in layoutFeatures array', async () => {
      await assert.rejects(
        () => subset(notoFont, { text: 'あ', layoutFeatures: ['pa'] }),
        { message: /layoutFeatures\[0\] must be exactly 4 printable ASCII characters/ },
      );
    });
  });

  describe('combined options', () => {
    it('should combine text and unicodes', async () => {
      const result = await subset(regularFont, {
        text: 'a',
        unicodes: [0x62], // 'b'
      });
      assert.ok(result instanceof Uint8Array);
      assert.ok(result.length > 0);
    });
  });
});
