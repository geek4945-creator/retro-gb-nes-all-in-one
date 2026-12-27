// N64 crash regression tests: ROM byte-order / zip preparation, WebGL2 guard, ParaLLEl N64 migration, no auto-fallback to
// ParaLLEl, N64 rewind off, crash screen "Copy crash details", and real boots of .v64 / .n64 / .zip ROMs when the test ROMs exist.
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { prepareN64 } from '../www/js/n64rom.js';
import { unzipEntries } from '../www/js/detect.js';
import { defaultCore } from '../www/js/cores.js';

const PORT = 18000 + Math.floor(Math.random() * 20000), base = 'http://localhost:' + PORT + '/';
const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', 'www'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const step = async (n, f) => { try { const v = await f(); console.log('PASS', n, v ?? ''); } catch (e) { failed++; console.log('FAIL', n, '->', e.message); } };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
await sleep(800);

// synthetic big-endian N64 ROM
function z64(size = 0x2000) { const u = new Uint8Array(size); u.set([0x80, 0x37, 0x12, 0x40]); for (let i = 4; i < size; i++) u[i] = (i * 31 + (i >> 3)) & 255; return u; }
const v64 = (u) => { const o = u.slice(); for (let i = 0; i + 1 < o.length; i += 2) { o[i] = u[i + 1]; o[i + 1] = u[i]; } return o; };
const n64 = (u) => { const o = u.slice(); for (let i = 0; i + 3 < o.length; i += 4) { o[i] = u[i + 3]; o[i + 1] = u[i + 2]; o[i + 2] = u[i + 1]; o[i + 3] = u[i]; } return o; };
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

await step('prepareN64 converts .v64 and .n64 to .z64 and renames the file', async () => {
  const z = z64();
  const a = await prepareN64(v64(z).buffer, 'game.v64'); assert(a.format === 'v64' && eq(a.data, z) && a.file === 'game.z64', JSON.stringify({ f: a.format, file: a.file }));
  const b = await prepareN64(n64(z).buffer, 'game.n64'); assert(b.format === 'n64' && eq(b.data, z) && b.file === 'game.z64', JSON.stringify({ f: b.format, file: b.file }));
  const c = await prepareN64(z.buffer, 'game.z64'); assert(!c.changed && eq(c.data, z) && c.file === 'game.z64', 'z64 untouched');
  const d = await prepareN64(v64(z).buffer, 'wrong-ext.z64'); assert(eq(d.data, z), 'byte order detected from the header, not the extension');
  return 'ok';
});
await step('prepareN64 trims bytes in front of the header', async () => {
  const z = z64(); const h = new Uint8Array(512 + z.length); h.set(z, 512);
  const p = await prepareN64(h.buffer, 'dump.z64'); assert(eq(p.data, z) && /header/.test(p.format), p.format); return p.format;
});
await step('prepareN64 unpacks a .zip with one N64 ROM (and fixes its byte order)', async () => {
  const roms = 'tests/fixtures/savetest.zip';
  if (!existsSync(roms)) return 'skipped (no zip fixture)';
  const zip = readFileSync(roms); const p = await prepareN64(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength), 'savetest.zip', unzipEntries);
  const ref = readFileSync('tests/fixtures/savetest.z64');
  assert(p.format === 'zip/z64' && Buffer.compare(Buffer.from(p.data), ref) === 0, p.format); return p.format + ' -> ' + p.file;
});
await step('N64 default core is Mupen64Plus-Next (ParaLLEl N64 crashes on start in EmulatorJS 4.2.3)', async () => {
  assert(defaultCore('n64', { cores: {} }) === 'mupen64plus_next', defaultCore('n64', { cores: {} }));
  assert(defaultCore('n64', { cores: { n64: 'parallel_n64' } }) === 'parallel_n64', 'explicit default kept');
});
await step('Android manifest asks for a large heap', async () => {
  assert(/android:largeHeap="true"/.test(readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8')), 'largeHeap missing');
});

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', protocolTimeout: 300000, timeout: 120000, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'] });
const synth = [...z64(0x100000)];
async function open({ core = 'mupen64plus_next', file = 'n64-test.z64', bytes = synth, ls = {}, extra = {} } = {}) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  page.errs = []; page.on('pageerror', (e) => page.errs.push(e.message));
  await page.goto(base + 'index.html', { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (bytes, core, file, ls, extra) => {
    const db = await import('./js/db.js');
    await db.putRom({ id: 'n64t', file, title: 'n64 test', system: 'n64', core, size: bytes.length, added: Date.now(), lastPlayed: 0, data: new Uint8Array(bytes).buffer, ...extra });
    for (const [k, v] of Object.entries(ls)) localStorage.setItem(k, v);
  }, bytes, core, file, ls, extra);
  await page.goto(base + 'player.html?id=n64t', { waitUntil: 'domcontentloaded' });
  return page;
}
const storedCore = (page) => page.evaluate(async () => (await (await import('./js/db.js')).getRom('n64t')).core);

try {
  await step('saved "WebGL2 disabled" for an N64 game is turned back on before the core loads', async () => {
    const p = await open({ ls: { 'ejs-n64t-n64-n64 test-settings': JSON.stringify({ settings: { webgl2Enabled: 'disabled' } }) } });
    await p.waitForFunction(() => window.EJS_defaultOptions, { timeout: 20000 });
    const r = await p.evaluate(() => ({ def: window.EJS_defaultOptions.webgl2Enabled, saved: JSON.parse(localStorage.getItem('ejs-n64t-n64-n64 test-settings')).settings.webgl2Enabled, gl2: window.__rpWebGL2, rewind: window.EJS_defaultOptions.rewindEnabled }));
    await p.close();
    assert(r.gl2 === false || (r.def === 'enabled' && r.saved === 'enabled'), JSON.stringify(r));
    assert(r.rewind === 'disabled', 'N64 rewind ' + r.rewind);
    return JSON.stringify(r);
  });
  await step('a game saved with ParaLLEl N64 (old iPhone default / crash fallback) goes back to Mupen64Plus-Next', async () => {
    const p = await open({ core: 'parallel_n64' });
    await p.waitForFunction(() => window.EJS_core, { timeout: 20000 });
    const r = await p.evaluate(() => window.EJS_core); const c = await storedCore(p); await p.close();
    assert(r === 'mupen64plus_next' && c === 'mupen64plus_next', r + ' / ' + c); return r;
  });
  await step('ParaLLEl N64 picked on purpose in the game sheet is kept', async () => {
    const p = await open({ core: 'parallel_n64', extra: { coreChoice: 'parallel_n64' } });
    await p.waitForFunction(() => window.EJS_core, { timeout: 20000 });
    const r = await p.evaluate(() => window.EJS_core); await p.close();
    assert(r === 'parallel_n64', r); return r;
  });
  await step('early N64 crash on Mupen64Plus-Next shows the crash screen instead of switching to ParaLLEl; details can be copied', async () => {
    const p = await open();
    await p.waitForFunction(() => window.EJS_emulator, { timeout: 60000 }).catch(() => {});
    await sleep(1500);
    await p.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'table index is out of bounds', error: new Error('table index is out of bounds') })));
    await p.waitForSelector('#crash', { visible: true, timeout: 5000 });
    await sleep(500);
    const r = await p.evaluate(() => ({ url: location.search, core: null, copy: !!document.querySelector('#crash-copy'), techHidden: document.querySelector('#crash-tech').hidden }));
    r.core = await storedCore(p);
    assert(!r.url.includes('switched'), 'auto-switched: ' + r.url);
    assert(r.core === 'mupen64plus_next', 'stored core ' + r.core);
    await p.click('#crash-details');
    const tech = await p.evaluate(() => ({ hidden: document.querySelector('#crash-tech').hidden, text: document.querySelector('#crash-tech').textContent }));
    assert(!tech.hidden, 'details shown');
    for (const k of ['App:', 'Core: mupen64plus_next', 'Preset:', 'Graphics:', 'ROM: n64-test.z64', 'format z64', 'Error: table index is out of bounds', 'Stack:', 'Device:']) assert(tech.text.includes(k), 'missing ' + k + ' in: ' + tech.text);
    await p.evaluate(() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); });
    await p.click('#crash-copy'); await sleep(300);
    const copied = await p.evaluate(() => window.__copied);
    assert(copied && copied.includes('Retro Pocket crash report'), 'clipboard: ' + copied);
    await p.close(); return 'details ok';
  });
  await step('"Maximum call stack size exceeded" (ParaLLEl N64) is recognised as a crash', async () => {
    const p = await open();
    await p.waitForFunction(() => window.EJS_emulator && window.EJS_emulator.started, { timeout: 60000 }).catch(() => {});
    await p.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'Maximum call stack size exceeded' })));
    await sleep(800);
    const shown = await p.evaluate(() => !document.querySelector('#crash').hidden || location.search.includes('switched'));
    await p.close(); assert(shown, 'not handled'); return 'handled';
  });
  await step('WebGL context loss shows the crash screen', async () => {
    const real = existsSync('tests/fixtures/savetest.z64') ? [...readFileSync('tests/fixtures/savetest.z64')] : synth;
    const p = await open({ bytes: real });
    await p.waitForSelector('.ejs_start_button', { visible: true, timeout: 90000 });
    await p.click('.ejs_start_button');
    await p.waitForFunction(() => window.EJS_emulator && window.EJS_emulator.started, { timeout: 90000 });
    await sleep(1500);
    const n = await p.evaluate(() => { const cs = [...document.querySelectorAll('canvas')]; cs.forEach((c) => c.dispatchEvent(new Event('webglcontextlost'))); return cs.length; });
    console.log('  canvases:', n);
    await p.waitForSelector('#crash', { visible: true, timeout: 5000 });
    const d = await p.evaluate(() => document.querySelector('#crash-detail').textContent); await p.close();
    assert(/context lost/i.test(d), d); return d.slice(0, 60);
  });

  const R = 'tests/fixtures/';
  for (const f of ['savetest.z64', 'savetest.v64', 'savetest.n64', 'savetest.zip']) {
    if (!existsSync(R + f)) { console.log('SKIP real boot:', f, '(tests/fixtures is not in git)'); continue; }
    await step('real boot: ' + f, async () => {
      const bytes = [...readFileSync(R + f)];
      const p = await open({ file: f, bytes });
      await p.waitForSelector('.ejs_start_button', { visible: true, timeout: 90000 });
      await p.click('.ejs_start_button');
      await p.waitForFunction(() => window.EJS_emulator && window.EJS_emulator.started, { timeout: 90000 });
      await sleep(6000);
      const r = await p.evaluate(() => { let fr = -1; try { fr = window.EJS_emulator.gameManager.getFrameNum(); } catch {} return { fr, crashed: !!window.__rpCrashed, url: location.search, core: window.EJS_emulator.getCore ? window.EJS_emulator.getCore() : '', gl2: window.EJS_emulator.webgl2Enabled }; });
      await p.close();
      assert(!r.crashed && !r.url.includes('switched') && r.fr > 120, JSON.stringify(r) + ' errs: ' + p.errs.join(' | '));
      return JSON.stringify(r);
    });
  }
} finally { await browser.close(); srv.kill(); }
process.exit(failed ? 1 : 0);
