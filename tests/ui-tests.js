/* Browser tests (headless Chromium via Playwright). Run with:
     NODE_PATH=$(npm root -g) node tests/ui-tests.js
   Needs `playwright` to be installed. The page is opened straight from the file system. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('playwright');

const URL = 'file://' + path.resolve(__dirname, '../code/index.html');
let passed = 0, failed = 0;
const failures = [];
function ok(cond, name, detail) {
  if (cond) passed++; else { failed++; failures.push(name + (detail !== undefined ? '  -> ' + detail : '')); }
}
async function group(title, fn) {
  const before = failed;
  try { await fn(); } catch (e) { ok(false, title + ' threw', e.message); }
  console.log(`${failed === before ? 'PASS' : 'FAIL'}  ${title}`);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const fresh = async () => { await page.goto(URL); await page.waitForTimeout(150); };
  const parts = () => page.evaluate(() => state.parts.map((p) => p.type));
  const text = (sel) => page.locator(sel).innerText();
  /* click on grid point (gx, gy) */
  const gridPoint = async (gx, gy) => {
    const pos = await page.evaluate(([x, y]) => {
      const r = document.getElementById('board').getBoundingClientRect();
      return { x: r.left + state.view.tx + x * GRID * state.view.k, y: r.top + state.view.ty + y * GRID * state.view.k };
    }, [gx, gy]);
    return pos;
  };
  const click = async (gx, gy, opts) => { const p = await gridPoint(gx, gy); await page.mouse.click(p.x, p.y, opts); };
  const place = async (tool, a, b) => {
    await page.click(`.tool[data-tool="${tool}"]`);
    await click(...a);
    if (b) await click(...b);
  };
  const loadTest = async (i) => {
    await page.click('#tests-btn');
    await page.click(`.menu-item[data-index="${i}"]`);
    await page.waitForTimeout(100);
  };
  const run = async () => { await page.click('#run-btn'); await page.waitForTimeout(150); };
  const tab = async (name) => { await page.click(`.tab[data-tab="${name}"]`); };

  await group('Start-up is empty', async () => {
    await fresh();
    ok((await parts()).length === 0, 'no parts at start-up');
    ok(await page.locator('#empty-state').isVisible(), 'empty-state card is visible');
    await page.evaluate(() => localStorage.clear());
    await fresh();
    ok((await parts()).length === 0, 'still empty after a reload');
    // even after a circuit was loaded, a reload gives an empty workspace again
    await loadTest(0);
    ok((await parts()).length > 0, 'test 1 loaded');
    await page.reload(); await page.waitForTimeout(150);
    ok((await parts()).length === 0, 'reload after loading a circuit: workspace empty again');
  });

  await group('Ten test circuits load, run and show the expected results', async () => {
    await fresh();
    await page.click('#tests-btn');
    const n = await page.locator('#tests-menu .menu-item').count();
    ok(n === 10, 'tests menu lists 10 circuits', n);
    const menuText = await text('#tests-menu');
    ok(/Expected:/.test(menuText), 'menu shows expected results');
    ok(/12 V.*1 kΩ|1 kΩ/.test(menuText), 'test 1 describes 12 V and 1 kΩ');
    await page.keyboard.press('Escape');
    // key strings that must appear in the Results tab after Run (hand-calculated)
    const mustShow = [
      ['6 mA', '12 V'],            // 1: series
      ['18 mA', '12 mA', '6 mA'],  // 2: parallel 12 mA + 6 mA
      ['12 V'],                    // 3
      ['8 V', '8 mA', '2 mA'],     // 4: current source into 1k||4k
      ['5 V', '7 mA', '2 mA', '5 mA'], // 5: two sources
      ['100 mA', '10 V', '2 V'],   // 6: closed switch + lamp
      ['100 mA', '12 V'],          // 7: open switch
      ['11.3 mA', '700 mV'],        // 8: diodes
      ['−10 V', '1 V'],            // 9: inverting amp
      ['12 V', '1.091 V'],         // 10: saturated
    ];
    for (let i = 0; i < 10; i++) {
      await loadTest(i);
      await run();
      await tab('results');
      const res = await text('#results');
      ok(!/No unique solution|error/i.test(res.slice(0, 200)), `test ${i + 1} runs without an error banner`, res.slice(0, 120));
      for (const s of mustShow[i]) ok(res.includes(s), `test ${i + 1} Results tab shows "${s}"`, res.slice(0, 200).replace(/\n/g, ' | '));
      const info = await page.evaluate(() => state.parts.length);
      ok(info > 3, `test ${i + 1} has parts`);
      ok((await page.locator('#layer-anim circle.particle').count()) > 0 || i === 6, `test ${i + 1} has animation particles`);
      // laws pass on the Analysis tab
      await tab('analysis');
      const an = await text('#analysis');
      ok(/KCL/i.test(an) && /KVL/i.test(an), `test ${i + 1} Analysis shows KCL and KVL`);
      ok(/KCL:[\s\S]*?all balance/i.test(an) && /KVL:[\s\S]*?all sum to zero/i.test(an), `test ${i + 1} KCL and KVL both pass`, an.slice(0, 260).replace(/\n/g, ' | '));
    }
  });

  await group('Placing and editing the new components by mouse', async () => {
    await fresh();
    /* source 12 V at x=2, switch on top, lamp right, diode + resistor in series back down, ground */
    await place('vsource', [-4, -2], [-4, 2]);
    await place('switch', [-4, -2], [0, -2]);
    await place('lamp', [0, -2], [4, -2]);
    await place('diode', [4, -2], [4, 0]);
    await place('resistor', [4, 0], [4, 2]);
    await place('wire', [4, 2], [-4, 2]);
    await page.click('.tool[data-tool="ground"]'); await click(-4, 2);
    const types = await parts();
    for (const t of ['vsource', 'switch', 'lamp', 'diode', 'resistor', 'wire', 'ground']) ok(types.includes(t), `placed a ${t}`);
    await run();
    await tab('results');
    let res = await text('#results');
    ok(res.includes('S1') && res.includes('L1') && res.includes('D1'), 'Results lists S1, L1 and D1', res.slice(0, 160));
    // default lamp 100? just require a nonzero current: 12 - 0.7 over lamp + resistor
    const cur = await page.evaluate(() => state.result && state.result.ok ? state.result.branches.find((b) => b.name === 'R1').current : null);
    ok(cur !== null && cur > 0, 'current flows with the switch closed', cur);
    // with 'solve automatically' on, a switch change re-solves at once
    await tab('options'); await page.check('#opt-auto');
    // open the switch with a double-click on it -> no current
    const p = await gridPoint(-2, -2);
    await page.click('.tool[data-tool="select"]');
    await page.mouse.dblclick(p.x, p.y);
    await page.waitForTimeout(150);
    const closed = await page.evaluate(() => state.parts.find((q) => q.type === 'switch').closed);
    ok(closed === false, 'double-click opens the switch');
    const cur2 = await page.evaluate(() => state.result.branches.find((b) => b.name === 'R1').current);
    ok(cur2 === 0, 'open switch: no current', cur2);
    // T toggles the selected switch
    await page.keyboard.press('t');
    await page.waitForTimeout(100);
    ok(await page.evaluate(() => state.parts.find((q) => q.type === 'switch').closed) === true, 'T closes it again');
    // undo / redo
    await page.click('#undo-btn');
    ok(await page.evaluate(() => state.parts.find((q) => q.type === 'switch').closed) === false, 'undo reverts the toggle');
    await page.click('#redo-btn');
    ok(await page.evaluate(() => state.parts.find((q) => q.type === 'switch').closed) === true, 'redo re-applies it');
    // property editing: lamp resistance and rating
    await page.evaluate(() => selectPart(state.parts.find((q) => q.type === 'lamp').id));
    await tab('props');
    const fields = await page.locator('#props input').count();
    ok(fields >= 3, 'lamp has editable fields (name, resistance, rating)', fields);
    // op-amp placement is a single click, with rotate and flip
    await page.click('#clear-btn'); await page.waitForTimeout(100);
    await page.click('.tool[data-tool="opamp"]'); await click(0, 0);
    const op = await page.evaluate(() => state.parts.find((q) => q.type === 'opamp'));
    ok(op && op.c, 'op-amp placed with three pins', JSON.stringify(op));
    const before = JSON.stringify(op);
    await page.click('.tool[data-tool="select"]');
    await page.evaluate(() => selectPart(state.parts.find((q) => q.type === 'opamp').id));
    await page.keyboard.press('r');
    ok(JSON.stringify(await page.evaluate(() => state.parts.find((q) => q.type === 'opamp'))) !== before, 'R rotates the op-amp');
    const rotated = await page.evaluate(() => state.parts.find((q) => q.type === 'opamp'));
    await page.keyboard.press('f');
    const flipped = await page.evaluate(() => state.parts.find((q) => q.type === 'opamp'));
    ok(JSON.stringify(flipped.a) === JSON.stringify(rotated.b) && JSON.stringify(flipped.b) === JSON.stringify(rotated.a), 'F swaps the + and − inputs');
  });

  await group('Error messages are shown, never wrong numbers', async () => {
    await fresh();
    await place('vsource', [2, 2], [2, 6]);
    await place('wire', [2, 2], [4, 2]); await place('wire', [4, 2], [4, 6]); await place('wire', [4, 6], [2, 6]);
    await page.click('.tool[data-tool="ground"]'); await click(2, 6);
    await run(); await tab('results');
    let res = await text('#results');
    ok(/short|loop|voltage source/i.test(res), 'shorted voltage source is reported', res.slice(0, 200));
    await page.click('#clear-btn');
    await place('vsource', [2, 2], [2, 6]); await place('resistor', [2, 2], [6, 2]); await place('wire', [6, 2], [6, 6]); await place('wire', [6, 6], [2, 6]);
    await run(); await tab('results');
    res = await text('#results');
    ok(/ground/i.test(res), 'missing ground is reported', res.slice(0, 200));
  });

  await group('Save and open', async () => {
    await fresh(); await loadTest(9);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#save-btn')]);
    const file = path.join(os.tmpdir(), 'dcsim-ui-test.json');
    await dl.saveAs(file);
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    ok(json.format === 'dc-circuit-simulator' && json.parts.some((q) => q.type === 'opamp'), 'saved file has the op-amp', dl.suggestedFilename());
    await page.click('#clear-btn'); await page.waitForTimeout(100);
    ok((await parts()).length === 0, 'cleared');
    await page.setInputFiles('#file-input', file);
    await page.waitForTimeout(250);
    ok((await parts()).length === json.parts.length, 'open restores every part');
    await run(); await tab('results');
    ok((await text('#results')).includes('12 V'), 'restored circuit runs to the same result');
    // an invalid file is refused and the circuit stays
    const bad = path.join(os.tmpdir(), 'dcsim-bad.json'); fs.writeFileSync(bad, '{"nope":1}');
    const count = (await parts()).length;
    await page.setInputFiles('#file-input', bad);
    await page.waitForTimeout(250);
    ok((await parts()).length === count, 'invalid file leaves the circuit untouched');
    ok(/not a DC Circuit|Could not/i.test(await text('#toast')), 'invalid file shows a message', await text('#toast'));
  });

  await group('Exports', async () => {
    await fresh(); await loadTest(7); await run();
    const kinds = { 'diagram-png': [0x89, 0x50, 0x4e, 0x47], 'report-png': [0x89, 0x50, 0x4e, 0x47], 'diagram-pdf': [0x25, 0x50, 0x44, 0x46], 'report-pdf': [0x25, 0x50, 0x44, 0x46] };
    for (const [kind, magic] of Object.entries(kinds)) {
      await page.click('#export-btn');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`[data-export="${kind}"]`)]);
      const f = path.join(os.tmpdir(), 'dcsim-' + dl.suggestedFilename());
      await dl.saveAs(f);
      const buf = fs.readFileSync(f);
      ok(buf.length > 2000 && magic.every((b, i) => buf[i] === b), `${kind} export is a valid file`, `${dl.suggestedFilename()} ${buf.length} bytes`);
    }
  });

  await group('Display units', async () => {
    await fresh(); await loadTest(0); await run(); await tab('results');
    ok((await text('#results')).includes('6 mA'), 'auto units: 6 mA');
    await tab('options');
    const set = (base, v) => page.selectOption(`select[data-unit="${base}"]`, v);
    await set('A', 'µA'); await tab('results');
    let res = await text('#results');
    ok(res.includes('6000 µA') && !/\b6 mA\b/.test(res), 'current in µA in the Results tab', res.slice(0, 200).replace(/\n/g, ' | '));
        await tab('options'); await set('V', 'mV'); await set('Ω', 'MΩ'); await set('W', 'µW');
    await tab('results'); res = await text('#results');
    ok(res.includes('12000 mV') && res.includes('0.001 MΩ') && res.includes('µW'), 'V, Ω and W follow their units', res.slice(0, 300).replace(/\n/g, ' | '));
    const svg = await page.evaluate(() => document.getElementById('world').textContent);
    ok(/0\.001 MΩ/.test(svg) && /12000 mV/.test(svg), 'component labels and node badges follow the units', svg.slice(0, 200));
    await tab('analysis');
    const anText = await page.locator('#analysis').evaluate((e) => e.textContent);
    ok(/µA/.test(anText) && /mV/.test(anText) && /MΩ/.test(anText) && /µW/.test(anText), 'Analysis tab follows all four units');
    ok(!/\b(12 V|6 mA|2 kΩ|72 mW|1 kΩ)\b/.test(anText), 'no result left in automatic units in the Analysis tab');
    const solved = await page.evaluate(() => state.result.branches.find((b) => b.name === 'R1').current);
    ok(Math.abs(solved - 0.006) < 1e-12, 'solver value is still 0.006 A', solved);
    // units are remembered across a reload; the circuit is not
    await page.reload(); await page.waitForTimeout(150);
    ok((await page.evaluate(() => unitPrefs.A)) === 'µA', 'unit choice persists');
    // set back to auto
    await tab('options'); for (const b of ['V', 'A', 'Ω', 'W']) await set(b, 'auto');
    ok(await page.evaluate(() => Object.values(unitPrefs).every((v) => v === 'auto')), 'Auto restores automatic prefixes');
  });

  await group('Themes and content', async () => {
    await fresh();
    const themes = await page.locator('#theme-select option').evaluateAll((o) => o.map((x) => x.value));
    ok(JSON.stringify(themes.sort()) === JSON.stringify(['graphite', 'light', 'midnight']), 'exactly Graphite, Light and Midnight', themes.join(','));
    for (const t of themes) {
      await page.selectOption('#theme-select', t);
      ok((await page.evaluate(() => document.documentElement.dataset.theme)) === t, `theme ${t} applies`);
    }
    await page.evaluate(() => localStorage.setItem('dcsim-theme', 'retro'));
    await page.reload(); await page.waitForTimeout(150);
    const fallback = await page.evaluate(() => document.documentElement.dataset.theme);
    ok(['graphite', 'light', 'midnight'].includes(fallback), 'an old removed theme falls back to a valid one', fallback);
    await loadTest(4); await run();
    for (const t of ['props', 'results', 'analysis', 'options']) await tab(t);
    const all = (await page.evaluate(() => document.body.innerText)).toLowerCase();
    ok(!all.includes('current division'), 'no "current division" text in the page');
    ok(!/\bac\b source|capacitor|inductor/.test(all), 'no AC / capacitor / inductor text');
    const src = fs.readFileSync(path.resolve(__dirname, '../code/app.js'), 'utf8') + fs.readFileSync(path.resolve(__dirname, '../code/style.css'), 'utf8');
    ok(!/division/i.test(src), 'no current-division code left');
    ok(!/lavender|retro|sand|START_CIRCUIT/.test(src), 'no removed themes or auto-loaded circuit in the code');
  });

  await group('No script errors', async () => { ok(errors.length === 0, 'no page or console errors', errors.join(' || ')); });

  /* screenshots of every theme, for a visual check */
  if (process.argv.includes('--shots')) {
    const dir = process.argv[process.argv.indexOf('--shots') + 1] || os.tmpdir();
    await fresh(); await loadTest(5); await run();
    for (const t of ['graphite', 'light', 'midnight']) {
      await page.selectOption('#theme-select', t);
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(dir, `ui-${t}.png`) });
    }
  }

  await browser.close();
  console.log(`\n${passed} checks passed, ${failed} failed`);
  if (failed) { failures.forEach((f) => console.log('  FAILED: ' + f)); process.exit(1); }
})();
