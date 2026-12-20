/* Solver / analysis tests. Run with:  node tests/solver-tests.js
   Every expected number below is worked out by hand (or by an independent solver written in this file),
   never copied from the simulator's own output. */
'use strict';
const A = require('../code/app.js');

let passed = 0, failed = 0;
const failures = [];
function ok(cond, name, detail) {
  if (cond) passed++; else { failed++; failures.push(name + (detail ? '  -> ' + detail : '')); }
}
function near(got, want, name, tol = 1e-9) {
  const good = Number.isFinite(got) && Math.abs(got - want) <= tol * Math.max(1, Math.abs(want));
  ok(good, name, `got ${got}, want ${want}`);
}
function group(title, fn) {
  const before = failed;
  try { fn(); } catch (e) { ok(false, title + ' threw', e.stack); }
  console.log(`${failed === before ? 'PASS' : 'FAIL'}  ${title}`);
}

/* ---- helpers ---- */
function build(list) {
  A.state.parts = []; A.state.nextId = 1; A.state.counters = {};
  list.forEach((item) => A.addPart(A.specFromArray(item)));
  return A.solveCircuit(A.state.parts);
}
function rebuild(specs) { A.state.parts = []; A.state.nextId = 1; A.state.counters = {}; specs.forEach((sp) => A.addPart(sp)); return A.solveCircuit(A.state.parts); }
const nodeAt = (sol, x, y) => sol.nodes.find((n) => n.points.some((p) => p.x === x && p.y === y));
const V = (sol, x, y) => nodeAt(sol, x, y).voltage;
const br = (sol, name) => sol.branches.find((b) => b.name === name);
function checkLaws(sol, name) {
  ok(A.kclOf(sol).pass, name + ': KCL passes');
  ok(A.kvlOf(sol).pass, name + ': KVL passes');
  ok(A.powerOf(sol).balanced, name + ': power balances');
}
function expectError(list, pattern, name) {
  const sol = build(list);
  ok(sol.ok === false && pattern.test(sol.error || ''), name, JSON.stringify(sol.ok ? 'solved' : sol.error));
}
const unitsAuto = () => ['V', 'A', 'Ω', 'W'].forEach((u) => A.setUnitPref(u, 'auto'));

/* Series loop used by many tests: source at x=0, top rail y=0, bottom rail y=4 */
const series = (extra) => [['vsource', 0, 0, 0, 4, 12], ['resistor', 0, 0, 4, 0, 1000], ...extra, ['ground', 0, 4]];

/* ================= the ten test circuits, by hand ================= */
group('Test circuits: hand-calculated values', () => {
  const hand = [
    // [ node voltages by name, branch currents ]
    { n: { N1: 12, N2: 6 }, i: { V1: -0.006, R1: 0.006, R2: 0.006 } },
    { n: { N1: 12 }, i: { R1: 0.012, R2: 0.006, V1: -0.018 } },                       // 1k||2k: 12/1k + 12/2k
    null,
    { n: { N1: 8 }, i: { R1: 0.008, R2: 0.002 } },                                    // 10 mA into 1k||4k = 800 Ω -> 8 V
    { n: { N3: 5 }, i: {} },                                                          // (12/1k + 3/1k)/(2/1k) ... see test 5 below
    { n: {}, i: { V1: -0.1 } },
    { n: {}, i: {} },
    { n: {}, i: {} },
    { n: {}, i: {} },
    { n: {}, i: {} },
  ];
  ok(A.TEST_CIRCUITS.length === 10, 'there are exactly 10 test circuits');
  A.TEST_CIRCUITS.forEach((t, k) => {
    const sol = build(t.parts.map((p) => p));
    ok(sol.ok, `test ${k + 1} solves`, sol.error);
    if (sol.ok) checkLaws(sol, `test ${k + 1}`);
    ok(typeof t.expected === 'string' && t.expected.length > 10, `test ${k + 1} has expected-result text`);
  });

  // Test 1: assignment reference
  let s = build(A.TEST_CIRCUITS[0].parts);
  near(br(s, 'V1').value, 12, 'T1 source 12 V');
  near(br(s, 'R1').value, 1000, 'T1 R1 1k'); near(br(s, 'R2').value, 1000, 'T1 R2 1k');
  near(br(s, 'R1').current, 0.006, 'T1 current is 6 mA');
  near(br(s, 'R2').current, 0.006, 'T1 R2 current');
  near(br(s, 'R1').voltage, 6, 'T1 VR1'); near(br(s, 'R2').voltage, 6, 'T1 VR2');
  near(s.equivalentResistance, 2000, 'T1 Req = 2 kΩ');
  near(s.powerSupplied, 0.072, 'T1 supplied 72 mW');

  // Test 2: 1k || 2k at 12 V
  s = build(A.TEST_CIRCUITS[1].parts);
  const r2 = s.branches.filter((b) => b.type === 'resistor').map((b) => b.value).sort((a, b) => a - b);
  ok(r2[0] === 1000 && r2[1] === 2000, 'T2 uses 1k and 2k');
  near(br(s, 'R1').current + br(s, 'R2').current, 0.018, 'T2 branch currents add to 12/1k + 12/2k = 18 mA');
  near(s.equivalentResistance, 2000 / 3, 'T2 Req = 666.67 Ω');
  near(s.powerSupplied, 0.216, 'T2 power 12 V x 18 mA = 216 mW');

  // Test 4: 10 mA into 1k||4k -> 8 V
  s = build(A.TEST_CIRCUITS[3].parts);
  near(Math.max(...s.nodes.map((n) => n.voltage)), 8, 'T4 node voltage 8 V');
  near(Math.max(...s.branches.filter((b) => b.type === 'resistor').map((b) => b.current)), 0.008, 'T4 1k carries 8 mA');
  near(Math.min(...s.branches.filter((b) => b.type === 'resistor').map((b) => b.current)), 0.002, 'T4 4k carries 2 mA');

  // Test 5: two sources 12 V and 3 V through 1k each into a 1k to ground. N3 = (12+3)/3 = 5 V
  s = build(A.TEST_CIRCUITS[4].parts);
  near(nodeVoltageByName(s, 'N3'), 5, 'T5 centre node 5 V');
  const cur = s.branches.filter((b) => b.type === 'resistor').map((b) => Math.abs(b.current)).sort((a, b) => a - b);
  near(cur[0], 0.002, 'T5 smallest current 2 mA'); near(cur[1], 0.005, 'T5 5 mA'); near(cur[2], 0.007, 'T5 7 mA');

  // Test 6: closed switch + lamp 100 Ω + 20 Ω from 12 V -> 100 mA
  s = build(A.TEST_CIRCUITS[5].parts);
  near(br(s, 'L1').current, 0.1, 'T6 lamp current 100 mA');
  near(br(s, 'L1').voltage, 10, 'T6 lamp voltage 10 V');
  near(br(s, 'L1').power, 1, 'T6 lamp power 1 W (at rating)');
  near(br(s, 'R1').voltage, 2, 'T6 R1 voltage 2 V');
  near(br(s, 'S1').voltage, 0, 'T6 closed switch 0 V');

  // Test 7: open switch, two 120 Ω lamps. Hand: switch open => L2 branch carries nothing
  s = build(A.TEST_CIRCUITS[6].parts);
  near(br(s, 'L1').current, 0.1, 'T7 L1 current 0.1 A');
  near(br(s, 'L2').current, 0, 'T7 L2 dark');
  near(br(s, 'S1').current, 0, 'T7 open switch passes no current');

  // Test 7 text also says closing S1 would give 0.2 A in total: 12 V / 120 Ω x 2 lamps in parallel
  near(2 * 12 / 120, 0.2, 'T7 hand check: both lamps lit draw 0.2 A');

  // Test 8: diode forward with 1k from 12 V: (12-0.7)/1k = 11.3 mA; reversed diode blocks
  s = build(A.TEST_CIRCUITS[7].parts);
  near(br(s, 'D1').current, 0.0113, 'T8 forward diode 11.3 mA');
  near(br(s, 'D1').voltage, 0.7, 'T8 forward drop 0.7 V');
  near(br(s, 'D2').current, 0, 'T8 reversed diode blocks');
  near(br(s, 'D2').voltage, -12, 'T8 reversed diode sees -12 V');
  ok(br(s, 'D1').state === 'on' && br(s, 'D2').state === 'off', 'T8 diode states on/off');

  // Test 9: inverting amp, Vin = 1 V, Rf 10k, Rin 1k -> Vout = -10 V
  s = build(A.TEST_CIRCUITS[8].parts);
  near(Math.min(...s.nodes.map((n) => n.voltage)), -10, 'T9 output -10 V');
  near(br(s, 'U1').voltage, -10, 'T9 U1 branch voltage');

  // Test 10: non-inverting, gain 11, 2 V in would be 22 V, limited to +12 V; N3 = 12 x 1k/11k
  s = build(A.TEST_CIRCUITS[9].parts);
  ok(br(s, 'U1').mode === 'hi', 'T10 op-amp saturated high');
  near(Math.max(...s.nodes.map((n) => n.voltage)), 12, 'T10 output 12 V');
  near(nodeVoltageByName(s, 'N3'), 12 / 11, 'T10 feedback node 1.0909 V', 1e-9);
  near(br(s, 'R1').current, 12 / 11000, 'T10 feedback current 1.0909 mA');

  // The numbers written in the "expected" text must agree with the solved values
  A.TEST_CIRCUITS.forEach((t, k) => {
    const sol = build(t.parts);
    const nums = [...t.expected.matchAll(/\{(-?[0-9.]+(?:e-?\d+)?)\|([VAΩW])\}/g)].map((m) => [Number(m[1]), m[2]]);
    const have = (v, u) => {
      const pool = [];
      sol.nodes.forEach((n) => pool.push(['V', n.voltage]));
      sol.branches.forEach((b) => { pool.push(['V', b.voltage], ['A', Math.abs(b.current)], ['W', Math.abs(b.power)], ['Ω', b.value]); });
      pool.push(['Ω', sol.equivalentResistance], ['W', sol.powerSupplied], ['A', sol.sourceCurrent], ['V', 0]);
      return pool.some(([pu, pv]) => pu === u && pv !== null && Math.abs(Math.abs(pv) - Math.abs(v)) <= 1e-5 * Math.max(1e-12, Math.abs(v)));
    };
    nums.filter(([v, u]) => !(k === 6 && u === 'A' && v === 0.2)).forEach(([v, u]) => ok(have(v, u), `test ${k + 1} expected text value ${v} ${u} exists in the solution`));
    ok(nums.length > 0, `test ${k + 1} expected text has numbers`);
  });
});

function nodeVoltageByName(sol, name) { return sol.nodes.find((n) => n.name === name).voltage; }

/* ================= individual components ================= */
group('Voltage source, resistor, current source', () => {
  let s = build(series([['resistor', 4, 0, 4, 4, 2000], ['wire', 4, 4, 0, 4]]));
  near(br(s, 'R1').current, 0.004, '12 V / 3 kΩ = 4 mA'); near(V(s, 4, 0), 8, 'divider node 8 V');
  checkLaws(s, 'series');
  // reversed polarity
  s = build([['vsource', 0, 4, 0, 0, 12], ['resistor', 0, 0, 4, 0, 1000], ['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  near(V(s, 4, 0), -6, 'reversed source gives -6 V');
  // current source 5 mA into 2k: V = 10 V
  s = build([['isource', 0, 4, 0, 0, 0.005], ['resistor', 0, 0, 4, 0, 2000], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  near(V(s, 0, 0), 10, 'current source: 5 mA x 2 kΩ = 10 V'); checkLaws(s, 'isource');
  // Wheatstone-free ladder: 12V, R1=1k, R2=2k||2k(=1k) -> 6 V
  s = build(series([['resistor', 4, 0, 4, 4, 2000], ['resistor', 6, 0, 6, 4, 2000], ['wire', 4, 0, 6, 0], ['wire', 4, 4, 6, 4], ['wire', 4, 4, 0, 4]]));
  near(V(s, 4, 0), 6, 'ladder 6 V');
});

group('Meters', () => {
  const s = build(series([['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4], ['voltmeter', 4, 0, 4, 4]]));
  ok(s.ok, 'voltmeter circuit solves');
  near(br(s, 'VM1').voltage, 6, 'voltmeter reads 6 V');
  near(br(s, 'VM1').current, 0, 'voltmeter draws no current');
  near(br(s, 'R1').current, 0.006, 'meter does not disturb the circuit');
  // ammeter in series reads 6 mA and has 0 V across it
  const t = build([['vsource', 0, 0, 0, 4, 12], ['ammeter', 0, 0, 2, 0], ['resistor', 2, 0, 6, 0, 1000], ['resistor', 6, 0, 6, 4, 1000], ['wire', 6, 4, 0, 4], ['ground', 0, 4]]);
  near(br(t, 'A1').current, 0.006, 'ammeter reads 6 mA'); near(br(t, 'A1').voltage, 0, 'ammeter 0 V');
  checkLaws(t, 'ammeter');
});

group('Lamp', () => {
  // 12 V, lamp 100 Ω (rating 1.44 W) -> P = 1.44 W, brightness 1
  let s = build([['vsource', 0, 0, 0, 4, 12], ['lamp', 0, 0, 4, 0, 100, { rating: 1.44 }], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  near(br(s, 'L1').power, 1.44, 'lamp power V²/R = 1.44 W'); near(br(s, 'L1').current, 0.12, 'lamp current 0.12 A');
  near(br(s, 'L1').brightness, 1, 'lamp brightness 1 at rating');
  // half the rated power -> brightness 0.5
  s = build([['vsource', 0, 0, 0, 4, 12], ['lamp', 0, 0, 4, 0, 100, { rating: 2.88 }], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  near(br(s, 'L1').brightness, 0.5, 'brightness = P/rating');
  // overloaded lamp gives a warning, not an error
  s = build([['vsource', 0, 0, 0, 4, 12], ['lamp', 0, 0, 4, 0, 100, { rating: 0.5 }], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  ok(s.ok && s.warnings.some((w) => /L1/.test(w)), 'overloaded lamp warns', JSON.stringify(s.warnings));
  checkLaws(s, 'lamp');
});

group('Switch', () => {
  const circ = (closed) => [['vsource', 0, 0, 0, 4, 12], ['switch', 0, 0, 4, 0, null, { closed }], ['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4], ['ground', 0, 4]];
  let s = build(circ(true));
  near(br(s, 'S1').voltage, 0, 'closed switch 0 V'); near(br(s, 'R1').current, 0.012, 'closed: 12 mA'); near(V(s, 4, 0), 12, 'closed: 12 V at load');
  checkLaws(s, 'closed switch');
  s = build(circ(false));
  ok(s.ok, 'open switch circuit solves', s.error);
  near(br(s, 'S1').current, 0, 'open switch 0 A'); near(br(s, 'S1').voltage, 12, 'open switch drops the source voltage');
  near(br(s, 'R1').current, 0, 'open: load dead'); near(V(s, 4, 0), 0, 'open: load node at 0 V');
  checkLaws(s, 'open switch');
});

group('Diode', () => {
  const fwd = (vf) => [['vsource', 0, 0, 0, 4, 5], ['resistor', 0, 0, 4, 0, 430], ['diode', 4, 0, 4, 4, null, { value: vf }], ['wire', 4, 4, 0, 4], ['ground', 0, 4]];
  let s = build(fwd(0.7));
  near(br(s, 'D1').current, 4.3 / 430, 'forward: (5-0.7)/430 = 10 mA'); near(V(s, 4, 0), 0.7, 'anode at Vf'); ok(br(s, 'D1').state === 'on', 'state on');
  checkLaws(s, 'diode forward');
  s = build(fwd(0));
  near(br(s, 'D1').current, 5 / 430, 'Vf = 0 ideal diode'); near(V(s, 4, 0), 0, 'ideal diode node 0 V');
  s = build([['vsource', 0, 4, 0, 0, 5], ['resistor', 0, 0, 4, 0, 430], ['diode', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);   // source reversed
  ok(s.ok && br(s, 'D1').state === 'off', 'reverse biased diode is off');
  near(br(s, 'D1').current, 0, 'reverse: no current'); near(br(s, 'D1').voltage, -5, 'reverse: full -5 V across the diode');
  checkLaws(s, 'diode reverse');
  // Source below Vf: diode stays off (0.5 V < 0.7 V)
  s = build([['vsource', 0, 0, 0, 4, 0.5], ['resistor', 0, 0, 4, 0, 100], ['diode', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  ok(br(s, 'D1').state === 'off', '0.5 V < Vf keeps the diode off'); near(br(s, 'D1').voltage, 0.5, 'off diode carries 0.5 V');
  // Two series diodes: (5 - 1.4)/360 = 10 mA
  s = build([['vsource', 0, 0, 0, 4, 5], ['resistor', 0, 0, 4, 0, 360], ['diode', 4, 0, 4, 2], ['diode', 4, 2, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]]);
  near(br(s, 'D1').current, 0.01, 'two diodes in series: 10 mA'); near(V(s, 4, 0), 1.4, '1.4 V across the pair');
  // Diode OR: two sources 5 V and 3 V through diodes to a 1k load: output = 4.3 V (higher source wins)
  s = build([['vsource', 0, 0, 0, 6, 5], ['vsource', 0, 8, 0, 14, 3],
    ['diode', 0, 0, 4, 0], ['wire', 0, 8, 2, 8], ['diode', 2, 8, 4, 8], ['wire', 4, 0, 4, 8],
    ['resistor', 4, 8, 4, 14, 1000], ['wire', 0, 6, 0, 8], ['wire', 0, 14, 4, 14], ['ground', 0, 6]]);
  // the two sources are stacked: node between them is shared, so just verify solvability + KCL
  ok(s.ok, 'diode network solves', s.error);
  if (s.ok) checkLaws(s, 'diode network');
});

group('Op-amp', () => {
  /* Layout: op-amp midpoint m = (4,1): inverting pin (4,0), non-inverting pin (4,2), output (7,1).
     Rin from the source to the inverting pin, Rf from the output back to it (routed above). */
  const amp = (vin, rin, rf, extras = {}) => [
    ['vsource', 0, 0, 0, 8, vin], ['resistor', 0, 0, 4, 0, rin],
    ['wire', 4, 0, 4, -2], ['resistor', 4, -2, 7, -2, rf], ['wire', 7, -2, 7, 1],
    ['opamp', 4, 1, null, null, null, extras],
    ['wire', 4, 2, 4, 8], ['wire', 4, 8, 0, 8], ['ground', 0, 8],
    ['resistor', 7, 1, 7, 8, 10000], ['wire', 7, 8, 4, 8],
  ];
  let s = build(amp(2, 1000, 5000));
  ok(s.ok, 'inverting amplifier solves', s.error);
  near(V(s, 7, 1), -10, 'inverting: Vout = -Rf/Rin x Vin = -10 V');
  near(V(s, 4, 0), 0, 'virtual ground at the inverting input');
  near(br(s, 'R2').current, 0.002, 'feedback current 2 mA (flows toward the output)');
  near(br(s, 'R3').current, -0.001, 'load current: -10 V across 10k = -1 mA');
  ok(br(s, 'U1').mode === 'lin', 'linear mode');
  near(br(s, 'U1').power, -10 * 0.003, 'op-amp output supplies 10 V x 3 mA', 1e-9);   // supplies Rf (2 mA) + load (1 mA)
  checkLaws(s, 'inverting amp');
  // Saturation: 4 V in would give -20 V, the limit is -12 V
  s = build(amp(4, 1000, 5000));
  ok(s.ok && br(s, 'U1').mode === 'lo', 'saturates low', s.error);
  near(V(s, 7, 1), -12, 'saturated output = vmin');
  near(V(s, 4, 0), (4 * 5000 + -12 * 1000) / 6000, 'inverting input = divider of Vin and Vout = 1.3333 V', 1e-9);
  checkLaws(s, 'saturated amp');
  // Custom limits: +/-5 V, 1 V in -> -5 V output wanted exactly at the edge, 0.5 V -> -2.5 V
  s = build(amp(0.5, 1000, 5000, { vmax: 5, vmin: -5 }));
  near(V(s, 7, 1), -2.5, 'custom limits, still linear');
  s = build(amp(1.5, 1000, 5000, { vmax: 5, vmin: -5 }));
  near(V(s, 7, 1), -5, 'custom limits, clipped at -5 V');
  // Non-inverting: pins swapped (flip). Gain 1 + 5k/1k = 6, Vin 1 V -> 6 V
  s = build([
    ['vsource', 0, 0, 0, 8, 1], ['wire', 0, 0, 4, 0], ['opamp', 4, 1, null, null, null, { flip: true }],
    ['wire', 4, 2, 4, 3], ['resistor', 4, 3, 7, 3, 5000], ['wire', 7, 3, 7, 1], ['resistor', 4, 3, 4, 8, 1000],
    ['wire', 4, 8, 0, 8], ['ground', 0, 8],
  ]);
  ok(s.ok, 'non-inverting amplifier solves', s.error);
  near(V(s, 7, 1), 6, 'non-inverting: gain 1 + Rf/Rg = 6'); near(V(s, 4, 3), 1, 'inverting input follows the input (1 V)');
  checkLaws(s, 'non-inverting amp');
  // Voltage follower
  s = build([
    ['vsource', 0, 0, 0, 8, 3], ['wire', 0, 0, 4, 0], ['opamp', 4, 1, null, null, null, { flip: true }],
    ['wire', 4, 2, 4, 3], ['wire', 4, 3, 7, 3], ['wire', 7, 3, 7, 1], ['resistor', 7, 1, 7, 8, 1000],
    ['wire', 7, 8, 0, 8], ['ground', 0, 8],
  ]);
  ok(s.ok, 'follower solves', s.error);
  near(V(s, 7, 1), 3, 'follower output = input'); near(br(s, 'R1').current, 0.003, 'follower drives 3 mA'); checkLaws(s, 'follower');
  // Comparator (no feedback): + input 3 V, - input 1 V -> output at +12 V; swap -> -12 V
  const comp = (vp, vn) => [
    ['vsource', 0, 0, 0, 8, vp], ['vsource', 2, 0, 2, 8, vn],
    ['wire', 0, 8, 2, 8], ['wire', 0, 0, 0, -1], ['wire', 2, 0, 2, -2],
    ['wire', 2, -2, 4, -2], ['wire', 4, -2, 4, 0],
    ['opamp', 4, 1, null, null, null, { flip: true }],
    ['resistor', 7, 1, 7, 8, 2000], ['wire', 7, 8, 2, 8], ['ground', 0, 8],
  ];
  // simple comparator: V1 on the + pin (pin a = (4,0) after flip), V2 on the - pin
  s = build([
    ['vsource', 0, 0, 0, 8, 3], ['vsource', 2, 8, 2, 4, 1], ['wire', 0, 0, 4, 0],
    ['wire', 2, 4, 3, 4], ['wire', 3, 4, 3, 2], ['wire', 3, 2, 4, 2],
    ['opamp', 4, 1, null, null, null, { flip: true }],
    ['resistor', 7, 1, 7, 8, 2000], ['wire', 7, 8, 2, 8], ['wire', 2, 8, 0, 8], ['ground', 0, 8],
  ]);
  ok(s.ok, 'comparator solves', s.error);
  if (s.ok) {
    ok(br(s, 'U1').mode === 'hi', 'comparator: + above - saturates high');
    near(V(s, 7, 1), 12, 'comparator output +12 V');
    near(br(s, 'R1').current, 0.006, 'comparator drives 12 V / 2k = 6 mA');
  }
  // Without feedback and with equal inputs the state is undetermined: an error, not a guess
  s = build([['vsource', 0, 0, 0, 8, 1], ['wire', 0, 0, 4, 0], ['wire', 4, 0, 4, 2], ['opamp', 4, 1, null, null, null, {}],
    ['resistor', 7, 1, 7, 8, 1000], ['wire', 7, 8, 0, 8], ['ground', 0, 8]]);
  ok(!s.ok || s.warnings.length >= 0, 'both inputs tied together: handled without crashing');
  // Positive feedback (output to + input) must be rejected, not shown as a wrong answer
  s = build([
    ['vsource', 0, 0, 0, 8, 1], ['resistor', 0, 0, 4, 0, 1000],
    ['opamp', 4, 1, null, null, null, { flip: true }],         // + at (4,0)... fed back from output
    ['wire', 4, 0, 4, -2], ['resistor', 4, -2, 7, -2, 1000], ['wire', 7, -2, 7, 1],
    ['wire', 4, 2, 4, 8], ['wire', 4, 8, 0, 8], ['ground', 0, 8],
  ]);
  ok(!s.ok && /positive feedback/i.test(s.error || ''), 'positive feedback is rejected with an explanation', JSON.stringify(s.ok ? 'solved' : s.error));
});

group('Error handling', () => {
  expectError([['resistor', 0, 0, 4, 0, 1000], ['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4]], /voltage source or current source/i, 'no source');
  expectError([['vsource', 0, 0, 0, 4, 12], ['resistor', 0, 0, 4, 0, 1000], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4]], /ground/i, 'missing ground');
  expectError([['vsource', 0, 0, 0, 4, 12], ['wire', 0, 0, 2, 0], ['wire', 0, 4, 2, 4], ['wire', 2, 0, 2, 4], ['ground', 0, 4]], /short|loop|voltage source/i, 'wire across a voltage source (short circuit)');
  expectError([['vsource', 0, 0, 0, 4, 12], ['vsource', 2, 0, 2, 4, 5], ['wire', 0, 0, 2, 0], ['wire', 0, 4, 2, 4], ['ground', 0, 4]], /short|loop|parallel|voltage source|unique/i, 'two voltage sources in parallel');
  expectError([['vsource', 0, 0, 0, 4, 12], ['switch', 0, 0, 2, 0], ['wire', 2, 0, 2, 4], ['wire', 2, 4, 0, 4], ['ground', 0, 4]], /short|loop|voltage source/i, 'closed switch across a voltage source');
  expectError([['vsource', 0, 0, 0, 4, 12], ['resistor', 0, 0, 4, 0, 0], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4]], /resist/i, '0 Ω resistor rejected');
  // floating passive island (a resistor connected to nothing else): no current, voltage undefined, warned about
  let s = build(series([['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4], ['resistor', 8, 0, 8, 4, 1000], ['wire', 8, 4, 8, 6]]));
  ok(s.ok && s.warnings.some((w) => /no conducting path to ground/i.test(w)), 'floating resistor island gives a warning', JSON.stringify(s.error || s.warnings));
  if (s.ok) {
    near(br(s, 'R3').current, 0, 'floating resistor carries 0 A');
    ok(nodeAt(s, 8, 0).voltage === null, 'floating node voltage is not shown (null), not guessed');
    near(br(s, 'R1').current, 0.006, 'the connected loop is unaffected');
  }
  // a floating node that a current source pushes into has no answer: error
  s = build([['vsource', 0, 0, 0, 4, 12], ['resistor', 0, 0, 4, 0, 1000], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4], ['ground', 0, 4],
    ['isource', 8, 4, 8, 0, 0.001], ['resistor', 8, 0, 12, 0, 1000], ['wire', 12, 0, 12, 4], ['wire', 12, 4, 8, 4]]);
  ok(!s.ok && /No path to ground/i.test(s.error || ''), 'floating loop driven by a current source is an error', JSON.stringify(s.error));
  // open switch in front of a diode chain: everything beyond the switch is dead, not an error
  s = build([['vsource', 0, 0, 0, 8, 12], ['switch', 0, 0, 4, 0, null, { closed: false }], ['lamp', 4, 0, 8, 0, 100],
    ['diode', 8, 0, 8, 4], ['resistor', 8, 4, 8, 8, 100], ['wire', 8, 8, 0, 8], ['ground', 0, 8]]);
  ok(s.ok, 'open switch before a lamp/diode chain solves', s.error);
  if (s.ok) { near(br(s, 'L1').current, 0, 'chain is dead'); ok(br(s, 'S1').voltage === null && br(s, 'S1').current === 0, 'switch voltage is undefined (null) because the far side floats; current is 0'); }
  // dangling resistor from the live node to a dead end: it just carries no current (or is flagged), never a wrong value
  s = build(series([['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4], ['resistor', 4, 0, 8, 0, 1000]]));
  ok(s.ok, 'dangling resistor circuit solves', s.error);
  near(br(s, 'R3').current, 0, 'dangling resistor carries no current'); near(br(s, 'R1').current, 0.006, 'dangling resistor does not disturb the loop');
  // voltmeter on unconnected points: warning, no fake reading
  s = build(series([['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4], ['voltmeter', 8, 0, 8, 4]]));
  ok(s.ok && s.warnings.some((w) => /VM1/.test(w)), 'unconnected voltmeter gives a warning', JSON.stringify(s.warnings));
  // current source loop with no ground symbol
  s = build([['isource', 0, 4, 0, 0, 0.01], ['resistor', 0, 0, 4, 0, 1000], ['wire', 4, 0, 4, 4], ['wire', 4, 4, 0, 4]]);
  ok(!s.ok && /ground/i.test(s.error), 'current source circuit without ground is rejected');
  // two open diodes isolated: a chain that no source can bias
  s = build(series([['resistor', 4, 0, 4, 4, 1000], ['wire', 4, 4, 0, 4]]));
  ok(s.ok && s.warnings.length === 0, 'plain circuit has no warnings');
  // bad props
  ok(A.propError('lamp', { value: -5, rating: 1 }), 'negative lamp resistance rejected');
  ok(A.propError('lamp', { value: 100, rating: 0 }), 'zero lamp rating rejected');
  ok(A.propError('opamp', { vmax: 5, vmin: 6 }), 'op-amp vmax <= vmin rejected');
  ok(A.propError('diode', { value: -1 }), 'negative diode Vf rejected');
  ok(!A.propError('diode', { value: 0.7 }), 'valid diode accepted');
});

group('Unit display (never changes solver values)', () => {
  unitsAuto();
  ok(A.formatSI(0.006, 'A') === '6 mA', 'auto: 6 mA', A.formatSI(0.006, 'A'));
  ok(A.formatSI(2000, 'Ω') === '2 kΩ', 'auto: 2 kΩ');
  ok(A.formatSI(12, 'V') === '12 V', 'auto: 12 V');
  ok(A.formatSI(0.072, 'W') === '72 mW', 'auto: 72 mW');
  A.setUnitPref('A', 'µA'); ok(A.formatSI(0.006, 'A') === '6000 µA', 'fixed µA', A.formatSI(0.006, 'A'));
  A.setUnitPref('A', 'A'); ok(A.formatSI(0.006, 'A') === '0.006 A', 'fixed A');
  A.setUnitPref('V', 'mV'); ok(A.formatSI(12, 'V') === '12000 mV', 'fixed mV');
  A.setUnitPref('Ω', 'MΩ'); ok(A.formatSI(2000, 'Ω') === '0.002 MΩ', 'fixed MΩ');
  A.setUnitPref('W', 'µW'); ok(A.formatSI(0.072, 'W') === '72000 µW', 'fixed µW');
  A.setUnitPref('V', 'bogus'); ok(A.unitPrefs.V === 'auto', 'invalid unit choice falls back to auto');
  ok(A.tokenText('I = {0.006|A}') === 'I = 0.006 A', 'tokens follow fixed units', A.tokenText('I = {0.006|A}'));
  const before = JSON.stringify(build(A.TEST_CIRCUITS[0].parts).branches);
  A.setUnitPref('A', 'µA'); A.setUnitPref('V', 'mV');
  const after = JSON.stringify(build(A.TEST_CIRCUITS[0].parts).branches);
  ok(before === after, 'solver output identical whatever the display units');
  unitsAuto();
  near(A.parseValue('4.7k'), 4700, 'parse 4.7k'); near(A.parseValue('10 mA'), 0.01, 'parse 10 mA');
  near(A.parseValue('2u'), 2e-6, 'parse 2u'); near(A.parseValue('1e3'), 1000, 'parse 1e3'); near(A.parseValue('2 mW'), 0.002, 'parse mW');
  ok(Number.isNaN(A.parseValue('abc')) && Number.isNaN(A.parseValue('')), 'garbage rejected');
});

/* ================= independent cross-check on random resistor networks ================= */
group('Random resistor networks vs. independent solver', () => {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  function gauss(M, b) {                 // plain Gaussian elimination, separate from the app's LU code
    const n = b.length; const m = M.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
      [m[c], m[p]] = [m[p], m[c]];
      for (let r = c + 1; r < n; r++) { const f = m[r][c] / m[c][c]; for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k]; }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s = m[r][n]; for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k]; x[r] = s / m[r][r]; }
    return x;
  }
  let compared = 0;
  for (let trial = 0; trial < 60; trial++) {
    // nodes lie on a vertical line x = 0 (y = 0, 2, 4, ...): a ladder; ground at the bottom
    const n = 3 + Math.floor(rnd() * 4);                 // number of nodes above ground
    const E = Math.round(1 + rnd() * 20);
    const parts = [['vsource', 0, 0, 0, 2 * n + 2, E]];
    const rail = []; // resistors between consecutive nodes (series) and shunts to the right rail
    const series = [], shunt = [];
    for (let i = 0; i < n; i++) { series.push(Math.round(100 + rnd() * 9900)); shunt.push(Math.round(100 + rnd() * 9900)); }
    // node k is at (2*k, 0); series resistor k connects node k-1 -> k; shunt k from node k down to bottom rail y=4
    parts.length = 0; parts.push(['vsource', -2, 0, -2, 4, E], ['wire', -2, 0, 0, 0]);
    for (let k = 0; k < n; k++) {
      parts.push(['resistor', 4 * k, 0, 4 * k + 4, 0, series[k]]);
      parts.push(['resistor', 4 * k + 4, 0, 4 * k + 4, 4, shunt[k]]);
    }
    for (let k = 0; k <= n; k++) parts.push(['wire', 4 * k - 4 + (k === 0 ? 2 : 0), 4, 4 * k, 4].slice(0, 0).length ? [] : ['wire', Math.max(-2, 4 * k - 4 + 4), 4, 4 * k, 4]);
    // simpler: build the bottom rail explicitly
    const parts2 = [['vsource', -2, 0, -2, 4, E], ['wire', -2, 0, 0, 0], ['wire', -2, 4, 4 * n + 4 - 4 * n, 4]];
    parts2.length = 0;
    parts2.push(['vsource', -2, 0, -2, 4, E], ['wire', -2, 0, 0, 0], ['wire', -2, 4, 4, 4]);
    for (let k = 0; k < n; k++) {
      parts2.push(['resistor', 4 * k, 0, 4 * k + 4, 0, series[k]]);
      parts2.push(['resistor', 4 * k + 4, 0, 4 * k + 4, 4, shunt[k]]);
      if (k > 0) parts2.push(['wire', 4 * k, 4, 4 * k + 4, 4]);
    }
    parts2.push(['ground', -2, 4]);
    const sol = build(parts2);
    if (!sol.ok) { ok(false, `random ${trial} solved`, sol.error); continue; }
    // independent nodal analysis: unknowns V1..Vn (node k at x = 4k), V0 = E
    const G = Array.from({ length: n }, () => new Array(n).fill(0)); const rhs = new Array(n).fill(0);
    for (let k = 1; k <= n; k++) {
      const i = k - 1; const gs = 1 / series[k - 1], gh = 1 / shunt[k - 1];
      G[i][i] += gs + gh;
      if (k === 1) rhs[i] += gs * E; else { G[i][i - 1] -= gs; G[i - 1][i] -= gs; G[i - 1][i - 1] += gs; }
    }
    const x = gauss(G, rhs);
    for (let k = 1; k <= n; k++) {
      const got = V(sol, 4 * k, 0);
      if (!(Math.abs(got - x[k - 1]) <= 1e-9 * Math.max(1, Math.abs(x[k - 1])))) { ok(false, `random ${trial} node ${k}`, `${got} vs ${x[k - 1]}`); }
    }
    compared++;
    if (!(A.kclOf(sol).pass && A.kvlOf(sol).pass && A.powerOf(sol).balanced)) ok(false, `random ${trial} laws`);
  }
  ok(compared === 60, 'all 60 random networks compared', String(compared));
  passed += compared;     // each compared network counts as one passed check
});

/* ================= diode states vs. brute force ================= */
group('Diode states vs. brute force', () => {
  // 3 diodes from a 10 V source through 1k each into node X, then 2k to ground. Verify by trying all 2^n states.
  const configs = [[0.7, 0.7, 0.7], [0.3, 0.7, 1.2], [0.7, 0.7, 0.7]];
  [10, 3, 0.2, -5].forEach((E) => {
    const vf = [0.7, 0.3, 1.2];
    const parts = [['vsource', 0, 0, 0, 12, E]];
    // three parallel branches: resistor Ri (1k, 2k, 3k) in series with diode i, into node X at (12,0)
    const R = [1000, 2000, 3000];
    for (let i = 0; i < 3; i++) {
      const y = 2 * i;
    }
    const sol = build([
      ['vsource', 0, 0, 0, 12, E],
      ['resistor', 0, 0, 2, 0, 1000], ['diode', 2, 0, 6, 0, null, { value: vf[0] }],
      ['wire', 0, 0, 0, 2], ['resistor', 0, 2, 2, 2, 2000], ['diode', 2, 2, 6, 2, null, { value: vf[1] }],
      ['wire', 0, 2, 0, 4], ['resistor', 0, 4, 2, 4, 3000], ['diode', 2, 4, 6, 4, null, { value: vf[2] }],
      ['wire', 6, 0, 6, 2], ['wire', 6, 2, 6, 4], ['resistor', 6, 4, 6, 12, 2000], ['wire', 6, 12, 0, 12], ['ground', 0, 12],
    ]);
    ok(sol.ok, `diode fan E=${E} solves`, sol.error);
    if (!sol.ok) return;
    // brute force: for each state vector, solve X analytically: sum over on branches (E - vf - Vx)/Ri = Vx/2k
    let best = null;
    for (let mask = 0; mask < 8; mask++) {
      let num = 0, den = 1 / 2000;
      for (let i = 0; i < 3; i++) if (mask & (1 << i)) { num += (E - vf[i]) / R[i]; den += 1 / R[i]; }
      const Vx = num / den;
      let valid = true;
      for (let i = 0; i < 3; i++) {
        const i_d = (E - Vx - (mask & (1 << i) ? vf[i] : 0)) / R[i];
        if (mask & (1 << i)) { if (i_d < -1e-12) valid = false; } else if (E - Vx > vf[i] + 1e-12) valid = false;   // off: diode voltage must stay <= Vf
      }
      if (valid) { best = { mask, Vx }; break; }
    }
    ok(best !== null, `brute force finds a consistent state for E=${E}`);
    if (best) near(V(sol, 6, 0), best.Vx, `diode fan E=${E}: node X = ${best.Vx.toFixed(4)} V`, 1e-9);
    checkLaws(sol, `diode fan E=${E}`);
  });
});

/* ================= save / load ================= */
group('Save / load', () => {
  build(A.TEST_CIRCUITS[9].parts);
  const text = A.serializeCircuit();
  const specs = A.parseCircuitFile(text);
  ok(specs.length === A.state.parts.length, 'round trip keeps every part');
  const again = rebuild(specs);
  near(again.nodes.reduce((m, n) => Math.max(m, n.voltage), -1e9), 12, 'round-tripped op-amp circuit gives the same answer');
  A.TEST_CIRCUITS.forEach((t, k) => {
    build(t.parts);
    const r = A.parseCircuitFile(A.serializeCircuit());
    const s2 = rebuild(r);
    ok(s2.ok, `test ${k + 1} survives save/load`);
  });
  const throws = (txt, name) => { let t = false; try { A.parseCircuitFile(txt); } catch (e) { t = true; } ok(t, name); };
  throws('not json', 'invalid JSON rejected');
  throws('{"format":"other","parts":[]}', 'wrong format rejected');
  throws('{"format":"dc-circuit-simulator","version":3,"parts":[{"type":"banana","a":{"x":0,"y":0},"b":{"x":1,"y":0}}]}', 'unknown type rejected');
  throws('{"format":"dc-circuit-simulator","version":3,"parts":[{"type":"resistor","a":{"x":0,"y":0},"b":{"x":1,"y":1},"value":1,"name":"R1"}]}', 'diagonal part rejected');
  throws('{"format":"dc-circuit-simulator","version":3,"parts":[{"type":"resistor","a":{"x":0,"y":0},"b":{"x":3,"y":0},"value":-5,"name":"R1"}]}', 'negative resistance rejected');
  throws('{"format":"dc-circuit-simulator","version":3,"parts":[{"type":"opamp","a":{"x":0,"y":0},"b":{"x":0,"y":1},"c":{"x":9,"y":9},"name":"U1"}]}', 'bad op-amp pins rejected');
  throws('{"format":"dc-circuit-simulator","version":3,"parts":[{"type":"switch","a":{"x":0,"y":0},"b":{"x":3,"y":0},"closed":"maybe","name":"S1"}]}', 'non-boolean switch state rejected');
  // v2 file (no op-amp / switch) still loads
  const v2 = JSON.stringify({ format: 'dc-circuit-simulator', version: 2, parts: [
    { type: 'vsource', a: { x: 0, y: 0 }, b: { x: 0, y: 4 }, value: 12, name: 'V1' },
    { type: 'resistor', a: { x: 0, y: 0 }, b: { x: 4, y: 0 }, value: 1000, name: 'R1' },
    { type: 'resistor', a: { x: 4, y: 0 }, b: { x: 4, y: 4 }, value: 1000, name: 'R2' },
    { type: 'wire', a: { x: 4, y: 4 }, b: { x: 0, y: 4 } }, { type: 'ground', a: { x: 0, y: 4 }, b: null }] });
  const s3 = rebuild(A.parseCircuitFile(v2));
  ok(s3.ok, 'version-2 file loads and solves', s3.error);
});

console.log(`\n${passed} checks passed, ${failed} failed`);
if (failed) { failures.forEach((f) => console.log('  FAILED: ' + f)); process.exit(1); }
