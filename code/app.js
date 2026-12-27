/* ==========================================================
   DC Circuit Simulator - app.js

   1  Constants, helpers and display units
   2  Solver            (pure maths: no DOM, can run in Node)
   2b Analysis          (pure: KCL/KVL, power, V-I data, nodal steps)
   3  Test circuits     (10 built-in circuits with hand-calculated answers)
   4  State, history, save/load
   5  Drawing           (camera, symbols, SVG layers, particle animation)
   6  Panels            (properties, results, analysis, graphs, themes, menus)
   7  Interaction       (pointer, keyboard, buttons)
   7b Export            (PNG and PDF of the diagram and the report)
   8  Start-up
   ========================================================== */
'use strict';


/* ==========================================================
   1. CONSTANTS, HELPERS AND DISPLAY UNITS
   ========================================================== */
const GRID = 50;                                   // world pixels between grid points

/* Parts that take part in the circuit equations (wires and grounds are handled separately) */
const ELEMENT_TYPES = ['vsource', 'isource', 'resistor', 'lamp', 'switch', 'diode', 'opamp', 'voltmeter', 'ammeter'];
const ALL_TYPES = [...ELEMENT_TYPES, 'wire', 'ground'];
const CIRCUIT_TYPES = ['vsource', 'isource', 'resistor', 'lamp', 'switch', 'diode', 'opamp'];   // everything except the meters

const TYPE_LABEL = {
  vsource: 'Voltage source', isource: 'Current source', resistor: 'Resistor', lamp: 'Lamp', switch: 'Switch',
  diode: 'Diode', opamp: 'Op-amp', wire: 'Wire', ground: 'Ground', voltmeter: 'Voltmeter', ammeter: 'Ammeter',
};
const NAME_PREFIX = {
  vsource: 'V', isource: 'I', resistor: 'R', lamp: 'L', switch: 'S', diode: 'D', opamp: 'U', voltmeter: 'VM', ammeter: 'A',
};
const FLIP_LABEL = {
  vsource: 'Reverse polarity', isource: 'Reverse direction', diode: 'Reverse diode',
  voltmeter: 'Swap + / − terminals', ammeter: 'Reverse direction', opamp: 'Swap + / − inputs',
};

/* Editable numeric properties. key = field on the part, q = quantity (base unit).
   A switch has one extra boolean property, `closed`. */
const PROPS = {
  vsource: [{ key: 'value', label: 'Voltage', q: 'V', def: 12, example: '12, 5m, 1.5' }],
  isource: [{ key: 'value', label: 'Current', q: 'A', def: 0.01, example: '10m, 250u, 2' }],
  resistor: [{ key: 'value', label: 'Resistance', q: 'Ω', def: 1000, positive: true, note: 'Use a wire for a 0 Ω connection.', example: '1k, 4.7k, 2.2M' }],
  lamp: [
    { key: 'value', label: 'Resistance', q: 'Ω', def: 100, positive: true, example: '100, 47, 1.2k' },
    { key: 'rating', label: 'Rated power', q: 'W', def: 1, positive: true, example: '0.5, 1, 2.5' },
  ],
  diode: [{ key: 'value', label: 'Forward voltage Vf', q: 'V', def: 0.7, nonNegative: true, example: '0.7, 0.3, 0' }],
  opamp: [
    { key: 'vmax', label: 'Positive output limit', q: 'V', def: 12, example: '12, 5, 15' },
    { key: 'vmin', label: 'Negative output limit', q: 'V', def: -12, example: '-12, 0, -5' },
  ],
};
const PART_FIELDS = ['value', 'rating', 'closed', 'vmax', 'vmin'];     // every field a part can carry besides its points and name
const MAX_VALUE = 1e12;

function defaultProps(type) {
  const out = {};
  for (const def of PROPS[type] || []) out[def.key] = def.def;
  if (type === 'switch') out.closed = true;
  return out;
}

/* Returns a message if the part's properties are not usable, otherwise '' */
function propError(type, part) {
  for (const def of PROPS[type] || []) {
    const v = part[def.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return `${def.label} is not a valid number.`;
    if (Math.abs(v) > MAX_VALUE) return `${def.label} is too large.`;
    if (def.positive && !(v > 0)) return `${def.label} must be greater than 0.${def.note ? ` ${def.note}` : ''}`;
    if (def.nonNegative && v < 0) return `${def.label} cannot be negative.`;
  }
  if (type === 'opamp' && !(part.vmax > part.vmin)) return 'The positive output limit must be greater than the negative output limit.';
  if (type === 'switch' && typeof part.closed !== 'boolean') return 'The switch state must be open or closed.';
  return '';
}

const NAME_PATTERN = /^[^\s<>&"'`]{1,12}$/;
const FILE_FORMAT = 'dc-circuit-simulator';
const MAX_PARTS = 5000;
const MAX_COORD = 100000;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const samePoint = (p, q) => p.x === q.x && p.y === q.y;
const isAligned = (p, q) => p.x === q.x || p.y === q.y;
const pointKey = (p) => `${p.x},${p.y}`;
const pinsOf = (part) => (part.c ? [part.a, part.b, part.c] : part.b ? [part.a, part.b] : [part.a]);

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---- display units ----
   These preferences only change how numbers are WRITTEN. The solver always works in
   base SI units (V, A, Ω, W) and never sees them. */
const UNIT_CHOICES = {
  V: ['V', 'mV', 'µV'],
  A: ['A', 'mA', 'µA'],
  'Ω': ['Ω', 'kΩ', 'MΩ'],
  W: ['W', 'mW', 'µW'],
};
const UNIT_FACTOR = {
  V: 1, mV: 1e-3, 'µV': 1e-6, A: 1, mA: 1e-3, 'µA': 1e-6,
  'Ω': 1, 'kΩ': 1e3, 'MΩ': 1e6, W: 1, mW: 1e-3, 'µW': 1e-6,
};
const UNIT_QUANTITY = { V: 'Voltage', A: 'Current', 'Ω': 'Resistance', W: 'Power' };
const unitPrefs = { V: 'auto', A: 'auto', 'Ω': 'auto', W: 'auto' };      // base unit -> 'auto' or one of UNIT_CHOICES

function setUnitPref(base, choice) {
  unitPrefs[base] = choice !== 'auto' && (UNIT_CHOICES[base] || []).includes(choice) ? choice : 'auto';
}

/* ---- engineering notation ---- */
const SI_STEPS = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
const SI_PARSE = {
  '': 1, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3,
  k: 1e3, K: 1e3, M: 1e6, meg: 1e6, Meg: 1e6, MEG: 1e6, G: 1e9,
};

function scaleSI(value) {
  const abs = Math.abs(value);
  return SI_STEPS.find(([factor]) => abs >= factor) || SI_STEPS[SI_STEPS.length - 1];
}

/* 4 significant digits, written without an exponent unless the number is extreme */
function numberText(x, digits = 4) {
  if (x === 0) return '0';
  const abs = Math.abs(x);
  const text = abs >= 1e-6 && abs < 1e12
    ? String(parseFloat(x.toPrecision(digits)))
    : parseFloat(x.toPrecision(digits)).toExponential().replace('e+', 'e');
  return text.replace('-', '−');
}

/* 0.006 -> "6 mA"  (for display; honours the unit preferences) */
function formatSI(value, unit) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (!Number.isFinite(value)) return `${value < 0 ? '−' : ''}∞ ${unit}`;
  const pref = unitPrefs[unit];
  if (pref && pref !== 'auto') return `${numberText(value / UNIT_FACTOR[pref])} ${pref}`;
  if (value === 0) return `0 ${unit}`;
  const [factor, prefix] = scaleSI(value);
  return `${numberText(value / factor)} ${prefix}${unit}`;
}

/* Text with embedded numbers, written {value|unit}, e.g. "I = {0.006|A}". The numbers are
   formatted when the text is shown, so they follow the unit preferences. */
function tokenText(text) {
  return String(text).replace(/\{(-?[0-9.]+(?:e-?\d+)?)\|([VAΩW])\}/g, (_, n, unit) => formatSI(Number(n), unit));
}

/* 1000 -> "1k"  (for editing; parseValue reads it back) */
function formatPlain(value) {
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 0.1 && abs < 1000) return String(parseFloat(value.toPrecision(6)));
  const [factor, prefix] = scaleSI(value);
  return `${parseFloat((value / factor).toPrecision(6))}${prefix === 'µ' ? 'u' : prefix}`;
}

/* The text shown in a property field: "1k" with automatic units, or "1 kΩ" with a chosen unit */
function formatEdit(value, unit) {
  const pref = unitPrefs[unit];
  if (pref && pref !== 'auto') return `${parseFloat((value / UNIT_FACTOR[pref]).toPrecision(6))} ${pref}`;
  return formatPlain(value);
}

/* "4.7k", "10 mA", "2.2u", "1e3", "5 V"  ->  number (NaN if it cannot be read) */
function parseValue(text) {
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-zµμΩ]*)\s*$/.exec(String(text));
  if (!m) return NaN;
  const suffix = m[2].replace(/(ohms?|Ω|V|A|W)$/, '');
  if (!(suffix in SI_PARSE)) return NaN;
  const value = parseFloat(m[1]) * SI_PARSE[suffix];
  return Number.isFinite(value) ? value : NaN;
}


/* ==========================================================
   2. SOLVER
   Input : array of parts { id, type, name, a:{x,y}, b:{x,y}, c?:{x,y}, value, ... }
   Output: { ok:true, nodes, branches, ... }  or  { ok:false, error }

   Method: Modified Nodal Analysis (MNA)
     unknowns = voltage of every node except ground
              + one current for every "voltage-defined" part
     We build  A x = z  and solve it by LU decomposition.

   Sign conventions (used everywhere, including the UI):
     voltage of a part  = V(a) - V(b)
     current of a part  = current flowing THROUGH the part from a to b
     power of a part    = voltage * current  (positive = absorbs, negative = supplies)
     voltage source     : a is the + terminal
     current source     : the arrow points from a to b (it pushes current into b)
     diode              : a is the anode, b the cathode
     op-amp             : a = non-inverting input (+), b = inverting input (-), c = output.
                          Its branch runs from the OUTPUT node to GND, so voltage = V(out)
                          and a negative current / power means the op-amp delivers it.

   Device models (all DC, all piecewise linear, nothing else is hidden):
     resistor   V = I R
     lamp       a resistor of fixed resistance R. The rated power only sets the brightness
                (P / rating) and an overload warning. Filament heating is not modelled.
     switch     closed: ideal short, V = 0 for any current.  open: ideal open circuit, I = 0.
     diode      constant-voltage-drop model. Conducting: V = Vf and I >= 0. Blocking: I = 0
                and V <= Vf. No series resistance, no reverse breakdown.
     op-amp     ideal: infinite gain, zero input current, zero output resistance, no offset.
                  linear     V(+) = V(-)   while vmin <= Vout <= vmax
                  saturated  Vout = vmax (needs V(+) >= V(-)) or Vout = vmin (needs V(+) <= V(-))
                The supply pins are not drawn; the output limits stand in for the rails, and
                the output current is not limited.
     The diode and op-amp states are found by iteration: guess the states, solve the linear
     circuit, flip the state that is violated the most, repeat until every device is consistent.
   ========================================================== */
const SINGULAR_MESSAGE = 'This circuit has no unique solution. Check for voltage sources in parallel, a conducting diode directly across an ideal voltage source, an op-amp output forced by another source, or parts of the circuit with no connection to ground.';

function solveCircuit(parts) {
  const fail = (error) => ({ ok: false, error });
  const warnings = [];

  const wires = parts.filter((p) => p.type === 'wire');
  const grounds = parts.filter((p) => p.type === 'ground');
  const elements = parts.filter((p) => ELEMENT_TYPES.includes(p.type));

  /* --- Step 1: basic checks --- */
  if (!elements.some((p) => p.type === 'vsource' || p.type === 'isource')) {
    return fail('Add at least one voltage source or current source.');
  }
  if (grounds.length === 0) {
    return fail('No ground found. Place a ground symbol: it sets the 0 V reference node.');
  }
  for (const el of elements) {
    const problem = propError(el.type, el);
    if (problem) return fail(`${el.name}: ${problem}`);
  }

  /* --- Step 2: join grid points into electrical nodes (union-find) --- */
  const parent = new Map();
  function find(key) {
    if (!parent.has(key)) parent.set(key, key);
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)));
      key = parent.get(key);
    }
    return key;
  }
  const union = (k1, k2) => {
    const r1 = find(k1);
    const r2 = find(k2);
    if (r1 !== r2) parent.set(r1, r2);
  };
  wires.forEach((w) => union(pointKey(w.a), pointKey(w.b)));                 // ideal wires
  grounds.forEach((g) => union(pointKey(g.a), pointKey(grounds[0].a)));     // all grounds are one node

  const nodeIdByRoot = new Map();
  const nodes = [];
  function nodeIdOf(point) {
    const root = find(pointKey(point));
    if (!nodeIdByRoot.has(root)) {
      const id = nodes.length;
      nodeIdByRoot.set(root, id);
      nodes.push({ id, name: id === 0 ? 'GND' : `N${id}`, points: [], voltage: 0, touched: [] });
    }
    return nodeIdByRoot.get(root);
  }
  nodeIdOf(grounds[0].a);                                   // node 0 = GND

  /* The netlist: every element with the node ids of its terminals.
     a/b are the two terminals; an op-amp is a branch from its output node (a) to GND (b),
     and keeps its input nodes in p (+) and n (-). */
  const netlist = elements.map((el) => {
    const item = { part: el, type: el.type, name: el.name, value: el.value };
    if (el.type === 'opamp') {
      item.p = nodeIdOf(el.a);
      item.n = nodeIdOf(el.b);
      item.out = nodeIdOf(el.c);
      item.a = item.out;
      item.b = 0;
      item.vmax = el.vmax;
      item.vmin = el.vmin;
      item.state = 'lin';
      nodes[item.p].touched.push('opamp-in');
      nodes[item.n].touched.push('opamp-in');
      nodes[item.out].touched.push('opamp-out');
      return item;
    }
    item.a = nodeIdOf(el.a);
    item.b = nodeIdOf(el.b);
    if (el.type === 'switch') item.closed = el.closed;
    if (el.type === 'lamp') item.rating = el.rating;
    if (el.type === 'diode') { item.vf = el.value; item.state = 'off'; }
    nodes[item.a].touched.push(el.type === 'switch' && !el.closed ? 'openswitch' : el.type);
    nodes[item.b].touched.push(el.type === 'switch' && !el.closed ? 'openswitch' : el.type);
    return item;
  });

  // Remember which grid points belong to each node (for labels)
  const seen = new Set();
  for (const part of parts) {
    for (const p of pinsOf(part)) {
      const key = pointKey(p);
      const id = nodeIdByRoot.get(find(key));
      if (id !== undefined && !seen.has(key)) {
        seen.add(key);
        nodes[id].points.push({ x: p.x, y: p.y });
      }
    }
  }

  /* --- Step 3: element-specific checks --- */
  for (const el of netlist) {
    if (el.type === 'opamp') {
      if (el.p === el.n) warnings.push(`${el.name} has both inputs on the same node, so its output depends only on its limits.`);
      continue;
    }
    if (el.a !== el.b) continue;
    switch (el.type) {
      case 'vsource': return fail(`${el.name} is short-circuited: both terminals are on the same node.`);
      case 'resistor': warnings.push(`${el.name} is bypassed by a wire (both ends on the same node), so no current flows through it.`); break;
      case 'lamp': warnings.push(`${el.name} is bypassed by a wire (both ends on the same node), so it stays dark.`); break;
      case 'isource': warnings.push(`${el.name} has both terminals on the same node, so it has no effect on the circuit.`); break;
      case 'switch': warnings.push(`${el.name} has both terminals on the same node, so it has no effect on the circuit.`); break;
      case 'diode': warnings.push(`${el.name} is bypassed by a wire (both ends on the same node), so no current flows through it.`); break;
      case 'ammeter': warnings.push(`${el.name} is not in series with anything (both terminals on the same node), so it reads 0 A.`); break;
      case 'voltmeter': warnings.push(`${el.name} has both terminals on the same node, so it reads 0 V.`); break;
      default: break;
    }
  }

  // Loops made only of ideal voltage sources, ammeters and closed switches have no unique solution
  const isIdealV = (el) => el.type === 'vsource' || el.type === 'ammeter' || (el.type === 'switch' && el.closed);
  const vParent = nodes.map((_, i) => i);
  const vFind = (i) => {
    while (vParent[i] !== i) { vParent[i] = vParent[vParent[i]]; i = vParent[i]; }
    return i;
  };
  for (const el of netlist) {
    if (!isIdealV(el) || el.a === el.b) continue;
    const ra = vFind(el.a);
    const rb = vFind(el.b);
    if (ra === rb) {
      return fail(`${el.name} is in parallel with, or forms a loop with, other ideal voltage sources, ammeters or closed switches, so a voltage source would be short-circuited and the currents are not defined. Add a resistor in series, open the switch or remove one of them.`);
    }
    vParent[ra] = rb;
  }

  /* --- Step 4: build and solve the linear system for one set of device states --- */
  const diodes = netlist.filter((el) => el.type === 'diode' && el.a !== el.b);
  const amps = netlist.filter((el) => el.type === 'opamp');

  /* `leak` adds a 1 TΩ leak across every blocking diode. It is used only to judge whether a blocking diode
     is really blocking when one of its terminals would otherwise float (e.g. between two series diodes);
     the reported solution never includes it. */
  function attempt(leak = false) {
    // Which nodes are tied to ground by something that conducts in the current states?
    const adjacent = nodes.map(() => []);
    const link = (x, y) => { adjacent[x].push(y); adjacent[y].push(x); };
    for (const el of netlist) {
      if (el.type === 'resistor' || el.type === 'lamp' || el.type === 'vsource' || el.type === 'ammeter') link(el.a, el.b);
      else if (el.type === 'switch' && el.closed) link(el.a, el.b);
      else if (el.type === 'diode' && (el.state === 'on' || (leak && el.state === 'off'))) link(el.a, el.b);
      else if (el.type === 'opamp') link(el.out, 0);            // the output node is driven by the op-amp
    }
    const reached = new Set([0]);
    const stack = [0];
    while (stack.length > 0) {
      for (const next of adjacent[stack.pop()]) {
        if (!reached.has(next)) { reached.add(next); stack.push(next); }
      }
    }

    const index = new Array(nodes.length).fill(-1);       // node id -> matrix row (-1 = ground or unconnected)
    let N = 0;
    nodes.forEach((n) => { if (n.id !== 0 && reached.has(n.id)) index[n.id] = N++; });

    const vDefined = netlist.filter((el) => {
      if (el.type === 'opamp') return true;
      if (el.a === el.b) return false;
      return el.type === 'vsource' || el.type === 'ammeter' || (el.type === 'switch' && el.closed) || (el.type === 'diode' && el.state === 'on');
    });
    const size = N + vDefined.length;
    const A = Array.from({ length: size }, () => new Array(size).fill(0));
    const z = new Array(size).fill(0);
    const add = (r, c, v) => { if (r >= 0 && c >= 0) A[r][c] += v; };

    for (const el of netlist) {
      if (el.type === 'resistor' || el.type === 'lamp') {          // conductance stamp
        const ia = index[el.a];
        const ib = index[el.b];
        const g = 1 / el.value;
        add(ia, ia, g); add(ib, ib, g); add(ia, ib, -g); add(ib, ia, -g);
      } else if (leak && el.type === 'diode' && el.state === 'off' && el.a !== el.b) {
        const ia = index[el.a];
        const ib = index[el.b];
        add(ia, ia, 1e-12); add(ib, ib, 1e-12); add(ia, ib, -1e-12); add(ib, ia, -1e-12);
      } else if (el.type === 'isource') {                         // takes I out of a, puts it into b
        if (index[el.a] >= 0) z[index[el.a]] -= el.value;
        if (index[el.b] >= 0) z[index[el.b]] += el.value;
      }
    }
    vDefined.forEach((el, j) => {
      const col = N + j;
      if (el.type === 'opamp') {                                   // current into the output pin
        const io = index[el.out];
        add(io, col, 1);
        if (el.state === 'lin') {                                  // V(+) - V(-) = 0
          add(col, index[el.p], 1); add(col, index[el.n], -1);
        } else {                                                   // V(out) = a fixed limit (or a probe value)
          add(col, io, 1);
          z[col] = el.state === 'hi' ? el.vmax : el.state === 'lo' ? el.vmin : el.probe;
        }
        return;
      }
      const ia = index[el.a];
      const ib = index[el.b];                                      // V(a) - V(b) = E, plus the branch current in KCL
      add(ia, col, 1); add(col, ia, 1);
      add(ib, col, -1); add(col, ib, -1);
      z[col] = el.type === 'vsource' ? el.value : el.type === 'diode' ? el.vf : 0;
    });

    const x = solveLinearSystem(A, z);
    if (!x) return null;
    return { x, A, z, index, N, vDefined, reached, size };
  }

  /* --- Step 5: find consistent diode and op-amp states --- */
  let sol = null;
  let iterations = 0;
  const limit = 30 + 15 * (diodes.length + 2 * amps.length);
  for (; iterations < limit; iterations++) {
    sol = attempt();

    if (!sol) {                                                  // singular: an op-amp without feedback cannot stay linear
      const lin = amps.filter((a) => a.state === 'lin');
      if (lin.length === 0) return fail(SINGULAR_MESSAGE);
      let fixed = null;
      for (const cand of lin) {
        cand.state = 'hi';
        if (attempt()) { fixed = cand; break; }
        cand.state = 'lin';
      }
      const chosen = fixed || lin[0];
      chosen.state = 'hi';
      chosen.locked = true;                                      // it can only be saturated high or low from now on
      continue;
    }

    const { x, index, N, vDefined } = sol;
    const V = (id) => (id === 0 ? 0 : index[id] >= 0 ? sol.x[index[id]] : NaN);
    const vScale = Math.max(1e-9, ...nodes.map((n) => Math.abs(V(n.id))).filter(Number.isFinite));
    let iScale = 1e-12;
    vDefined.forEach((el, j) => { iScale = Math.max(iScale, Math.abs(x[N + j])); });
    netlist.forEach((el) => {
      if (el.type === 'resistor' || el.type === 'lamp') iScale = Math.max(iScale, Math.abs((V(el.a) - V(el.b)) / el.value) || 0);
      else if (el.type === 'isource') iScale = Math.max(iScale, Math.abs(el.value));
    });
    const tolV = 1e-9 * vScale + 1e-12;
    const tolI = 1e-9 * iScale + 1e-18;

    const violations = [];
    let leakSol;
    for (const d of diodes) {
      if (d.state === 'on') {
        const i = x[N + vDefined.indexOf(d)];
        if (i < -tolI) violations.push({ el: d, to: 'off', severity: Math.abs(i) / iScale });
      } else {
        let vd = V(d.a) - V(d.b);
        if (!Number.isFinite(vd)) {                              // a terminal floats: judge it with the leak model
          if (leakSol === undefined) leakSol = attempt(true);
          if (leakSol) {
            const lv = (id) => (id === 0 ? 0 : leakSol.index[id] >= 0 ? leakSol.x[leakSol.index[id]] : NaN);
            vd = lv(d.a) - lv(d.b);
          }
        }
        if (Number.isFinite(vd) && vd > d.vf + tolV) violations.push({ el: d, to: 'on', severity: (vd - d.vf) / vScale });
      }
    }
    for (const u of amps) {
      const vout = V(u.out);
      const dv = V(u.p) - V(u.n);
      if (u.state === 'lin') {
        if (vout > u.vmax + tolV) violations.push({ el: u, to: 'hi', severity: (vout - u.vmax) / vScale });
        else if (vout < u.vmin - tolV) violations.push({ el: u, to: 'lo', severity: (u.vmin - vout) / vScale });
      } else if (u.state === 'hi' && dv < -tolV) {
        violations.push({ el: u, to: u.locked ? 'lo' : 'lin', severity: Math.abs(dv) / vScale });
      } else if (u.state === 'lo' && dv > tolV) {
        violations.push({ el: u, to: u.locked ? 'hi' : 'lin', severity: Math.abs(dv) / vScale });
      }
    }
    if (violations.length === 0) break;
    violations.sort((p, q) => q.severity - p.severity);
    violations[0].el.state = violations[0].to;
    sol = null;
  }
  if (!sol) {
    return fail('The diode and op-amp states did not settle on a consistent solution. The circuit may be unstable or may not have a unique DC operating point.');
  }

  const { x, index, N, vDefined, reached } = sol;
  const V = (id) => (id === 0 ? 0 : index[id] >= 0 ? x[index[id]] : NaN);

  /* --- Step 6: reject circuits whose answer would be ambiguous or misleading --- */
  for (const n of nodes) {
    if (reached.has(n.id)) continue;
    const kinds = n.touched.filter((t) => t !== 'voltmeter');
    const strict = kinds.filter((t) => !['openswitch', 'diode', 'resistor', 'lamp'].includes(t));   // diodes here are blocking
    if (strict.length > 0) {
      return fail(`No path to ground for node ${n.name}. A node that is cut off from the rest of the circuit, or held only by current sources, op-amp inputs or blocking devices, has no defined voltage. Connect it through a resistor or voltage source.`);
    }
    if (kinds.length > 0) {
      warnings.push(`${n.name} has no conducting path to ground (it touches only resistors, lamps, an open switch or a blocking diode), so no current flows there and its voltage is undefined and is not shown.`);
    }
  }
  for (const el of netlist) {
    if (el.type === 'voltmeter' && (!reached.has(el.a) || !reached.has(el.b))) {
      warnings.push(`${el.name} has a terminal that is not connected to the circuit, so it has no reading.`);
    }
  }
  for (const u of amps) {
    const dv = V(u.p) - V(u.n);
    if (u.locked && Math.abs(dv) < 1e-9 * (Math.abs(V(u.out)) + 1)) {
      return fail(`${u.name} has no feedback and its inputs are at the same voltage, so its output state is undetermined.`);
    }
  }
  // Positive feedback: nudge the output of each linear op-amp and see which way the input difference moves.
  // A positive slope means the linear solution is unstable (a latch or Schmitt trigger), which a DC solver cannot resolve.
  for (const u of amps.filter((a) => a.state === 'lin')) {
    const vout = V(u.out);
    const delta = 1e-3 * Math.max(1, Math.abs(vout));
    u.state = 'probe';
    u.probe = vout + delta;
    const probed = attempt();
    u.state = 'lin';
    if (probed) {
      const pv = (id) => (id === 0 ? 0 : probed.index[id] >= 0 ? probed.x[probed.index[id]] : NaN);
      const slope = (pv(u.p) - pv(u.n)) / delta;
      if (slope > 1e-9) {
        return fail(`${u.name} has net positive feedback, so its linear solution is unstable and the circuit may latch high or low. Positive-feedback circuits (latches, Schmitt triggers) are not supported by this DC solver.`);
      }
    }
  }

  /* --- Step 7: unpack results --- */
  const colOf = new Map(vDefined.map((el, j) => [el, N + j]));
  const voltage = nodes.map((n) => V(n.id));
  const raw = netlist.map((el) => {
    const v = V(el.a) - V(el.b);
    let i = 0;
    if (el.type === 'resistor' || el.type === 'lamp') i = Number.isFinite(v) ? v / el.value : 0;   // Ohm's law (0 on a cut-off island)
    else if (el.type === 'isource') i = el.value;
    else if (colOf.has(el)) i = x[colOf.get(el)];                                  // vsource, ammeter, closed switch, conducting diode, op-amp
    return { el, v: el.a === el.b && el.type !== 'opamp' ? 0 : v, i };
  });

  // Remove floating-point dust (relative to the biggest value in this circuit)
  const finiteV = voltage.filter(Number.isFinite).map(Math.abs);
  const maxV = Math.max(0, ...finiteV);
  const maxI = Math.max(0, ...raw.map((r) => Math.abs(r.i)));
  const cleanV = (v) => (Number.isFinite(v) ? (Math.abs(v) <= 1e-12 * maxV ? 0 : v) : null);
  // Currents are compared with the largest current any part could carry (also relative to the biggest
  // resistance), so that an idle circuit reports 0 A instead of 1e-20 A of rounding dust.
  const maxR = Math.max(0, ...netlist.filter((el) => el.type === 'resistor' || el.type === 'lamp').map((el) => el.value));
  const currentScale = Math.max(maxI, maxR > 0 ? maxV / maxR : 0);
  const cleanI = (i) => (Math.abs(i) <= 1e-12 * currentScale ? 0 : i);
  nodes.forEach((n) => { n.voltage = cleanV(voltage[n.id]); n.solved = reached.has(n.id); });

  const branches = raw.map(({ el, v, i }) => {
    const voltageAcross = cleanV(v);
    const current = cleanI(i);
    const power = voltageAcross === null ? 0 : voltageAcross * current;          // absorbed (+) or supplied (-)
    const branch = {
      partId: el.part.id, type: el.type, name: el.name, value: el.value,
      a: el.a, b: el.b, voltage: voltageAcross, current, power,
    };
    if (el.type === 'switch') branch.closed = el.closed;
    if (el.type === 'diode') { branch.vf = el.vf; branch.state = el.a === el.b ? 'bypassed' : el.state; }
    if (el.type === 'lamp') {
      branch.rating = el.rating;
      branch.brightness = power / el.rating;                                       // 1 = lit at its rated power
    }
    if (el.type === 'opamp') {
      branch.vmax = el.vmax;
      branch.vmin = el.vmin;
      branch.mode = el.state;                                                      // 'lin', 'hi' or 'lo'
      branch.vin = cleanV(V(el.p) - V(el.n));                                      // V(+) - V(-)
      branch.inp = el.p;
      branch.inn = el.n;
    }
    return branch;
  });

  for (const b of branches) {
    if (b.type === 'lamp' && b.brightness > 1.0000001) {
      warnings.push(`${b.name} dissipates {${b.power}|W}, above its rated {${b.rating}|W}.`);
    }
  }

  // Power bookkeeping (supplied and absorbed must match)
  let powerSupplied = 0;
  let powerAbsorbed = 0;
  for (const b of branches) {
    if (b.power < 0) powerSupplied -= b.power;
    else powerAbsorbed += b.power;
  }

  // Equivalent resistance as seen by the source: only meaningful for ONE source feeding a linear
  // network (no diode or op-amp, whose V/I at one operating point is not a resistance)
  const sources = branches.filter((b) => b.type === 'vsource' || b.type === 'isource');
  const linear = !branches.some((b) => b.type === 'diode' || b.type === 'opamp');
  let equivalentResistance = null;
  let sourceCurrent = null;
  if (sources.length === 1) {
    const s = sources[0];
    const vs = Math.abs(s.voltage);
    const is = Math.abs(s.current);
    sourceCurrent = is;
    if (linear) equivalentResistance = is === 0 ? (vs === 0 ? null : Infinity) : vs / is;
  }

  // The equations themselves, so the Analysis tab can explain the calculation
  const labels = new Array(sol.size);
  nodes.forEach((n) => { if (index[n.id] >= 0) labels[index[n.id]] = `V(${n.name})`; });
  vDefined.forEach((el, j) => { labels[N + j] = `I(${el.name})`; });

  const devices = [...diodes, ...amps].map((el) => ({ name: el.name, type: el.type, state: el.state }));
  return {
    ok: true, nodes, branches, warnings,
    equivalentResistance, sourceCurrent, powerSupplied, powerAbsorbed,
    currentEpsilon: 1e-9 * maxI,
    devices, iterations: iterations + 1,
    mna: { A: sol.A, z: sol.z, x, labels, N, size: sol.size, vDefined: vDefined.map((el) => ({ name: el.name, type: el.type, state: el.state, a: el.a, b: el.b, p: el.p, n: el.n, out: el.out })) },
  };
}

/* LU decomposition with scaled partial pivoting. Returns null if the matrix is singular. */
function luDecompose(A) {
  const n = A.length;
  const lu = A.map((row) => row.slice());
  const perm = Array.from({ length: n }, (_, i) => i);
  const scale = lu.map((row) => Math.max(0, ...row.map(Math.abs)));
  if (scale.some((s) => s === 0)) return null;

  for (let k = 0; k < n; k++) {
    let pivot = k;
    let best = 0;
    for (let i = k; i < n; i++) {
      const candidate = Math.abs(lu[i][k]) / scale[i];
      if (candidate > best) { best = candidate; pivot = i; }
    }
    if (best < 1e-13) return null;                      // singular
    if (pivot !== k) {
      [lu[k], lu[pivot]] = [lu[pivot], lu[k]];
      [perm[k], perm[pivot]] = [perm[pivot], perm[k]];
      [scale[k], scale[pivot]] = [scale[pivot], scale[k]];
    }
    for (let i = k + 1; i < n; i++) {
      lu[i][k] /= lu[k][k];
      const factor = lu[i][k];
      if (factor !== 0) for (let j = k + 1; j < n; j++) lu[i][j] -= factor * lu[k][j];
    }
  }
  return { lu, perm };
}

function luSolve({ lu, perm }, b) {
  const n = b.length;
  const x = perm.map((p) => b[p]);
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) x[i] -= lu[i][j] * x[j];
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) x[i] -= lu[i][j] * x[j];
    x[i] /= lu[i][i];
  }
  return x;
}

/* Solve A x = b, then polish the answer with two rounds of iterative refinement. */
function solveLinearSystem(A, b) {
  const factors = luDecompose(A);
  if (!factors) return null;
  let x = luSolve(factors, b);
  for (let round = 0; round < 2; round++) {
    const residual = b.map((bi, i) => bi - A[i].reduce((sum, aij, j) => sum + aij * x[j], 0));
    const correction = luSolve(factors, residual);
    x = x.map((xi, i) => xi + correction[i]);
  }
  return x.every(Number.isFinite) ? x : null;
}

/* Current flowing INTO a part at each of its pins (used to route the wire currents).
   An op-amp only exchanges current at its output pin; its inputs draw none. */
function pinCurrents(part, branch) {
  if (part.type === 'opamp') return [[part.c, branch.current]];
  return [[part.a, branch.current], [part.b, -branch.current]];
}

/* Current in every wire (for the animation).
   Wires are ideal, so their currents follow from KCL: components inject current into the
   wiring at their terminals, and we route it through a spanning tree of the wires. */
function computeWireFlows(parts, branches) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const inject = new Map();
  const addInject = (p, v) => inject.set(pointKey(p), (inject.get(pointKey(p)) || 0) + v);
  for (const br of branches) {
    const part = byId.get(br.partId);
    if (!part || !br.current) continue;
    for (const [pin, into] of pinCurrents(part, br)) addInject(pin, -into);      // what leaves the part enters the wiring
  }

  const wires = parts.filter((p) => p.type === 'wire');
  const adjacency = new Map();
  for (const w of wires) {
    for (const [from, to] of [[w.a, w.b], [w.b, w.a]]) {
      const key = pointKey(from);
      if (!adjacency.has(key)) adjacency.set(key, []);
      adjacency.get(key).push({ wire: w, to: pointKey(to) });
    }
  }

  const flows = new Map(wires.map((w) => [w.id, 0]));       // signed, positive = from wire.a to wire.b
  const visited = new Set();
  for (const root of adjacency.keys()) {
    if (visited.has(root)) continue;
    visited.add(root);
    const order = [root];
    const via = new Map();                                  // point -> { wire, from } (tree edge to parent)
    for (let i = 0; i < order.length; i++) {
      for (const edge of adjacency.get(order[i])) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          via.set(edge.to, { wire: edge.wire, from: order[i] });
          order.push(edge.to);
        }
      }
    }
    const net = new Map(order.map((k) => [k, inject.get(k) || 0]));
    for (let i = order.length - 1; i > 0; i--) {            // leaves first
      const key = order[i];
      const { wire, from } = via.get(key);
      const towardParent = net.get(key);                    // everything injected below must leave here
      flows.set(wire.id, pointKey(wire.a) === key ? towardParent : -towardParent);
      net.set(from, net.get(from) + towardParent);
    }
  }
  return flows;
}


/* ==========================================================
   2b. ANALYSIS  (pure: works on the output of solveCircuit)
   KCL and KVL checks, power analysis, V-I data and the
   step-by-step nodal explanation.
   ========================================================== */
const percentText = (fraction) => `${(fraction * 100).toFixed(1)}%`;
const sumKey = (list, key) => list.reduce((sum, item) => sum + item[key], 0);

/* Current that LEAVES a node into a branch (negative = the branch feeds the node) */
function leavingCurrent(branch, nodeId) {
  let leaving = 0;
  if (branch.a === nodeId) leaving += branch.current;
  if (branch.b === nodeId) leaving -= branch.current;
  return leaving;
}

/* --- Kirchhoff's current law: the currents leaving every node add up to zero --- */
function kclOf(result) {
  const rows = [];
  for (const node of result.nodes) {
    if (!node.solved) continue;
    const terms = [];
    for (const b of result.branches) {
      if (b.type === 'voltmeter' || b.a === b.b) continue;
      if (b.a === node.id || b.b === node.id) terms.push({ name: b.name, current: leavingCurrent(b, node.id) });
    }
    if (terms.length === 0) continue;
    const sum = terms.reduce((s, t) => s + t.current, 0);
    const scale = Math.max(0, ...terms.map((t) => Math.abs(t.current)));
    rows.push({ node: node.id, name: node.name, terms, sum, pass: Math.abs(sum) <= 1e-9 * scale + 1e-18 });
  }
  return {
    rows,
    pass: rows.every((r) => r.pass),
    maxResidual: Math.max(0, ...rows.map((r) => Math.abs(r.sum))),
  };
}

/* --- Kirchhoff's voltage law ---
   One independent loop for every edge that is not in a spanning tree. The voltage
   of each part is taken from its own law wherever it has one (R x I for resistors and
   lamps, E for voltage sources, Vf for a conducting diode, 0 for ammeters and closed
   switches, the limit for a saturated op-amp), so the check is independent of the node
   voltages. Parts without such a law (current sources, open switches, blocking diodes,
   a linear op-amp) use their solved voltage. */
function kvlOf(result) {
  const edges = result.branches.filter((b) => b.type !== 'voltmeter' && b.a !== b.b && b.voltage !== null);
  const lawDrop = (b) => {
    switch (b.type) {
      case 'resistor': case 'lamp': return b.current * b.value;
      case 'vsource': return b.value;
      case 'ammeter': return 0;
      case 'switch': return b.closed ? 0 : b.voltage;
      case 'diode': return b.state === 'on' ? b.vf : b.voltage;
      case 'opamp': return b.mode === 'hi' ? b.vmax : b.mode === 'lo' ? b.vmin : b.voltage;
      default: return b.voltage;
    }
  };

  const adjacency = new Map();
  edges.forEach((e, i) => {
    for (const [from, to] of [[e.a, e.b], [e.b, e.a]]) {
      if (!adjacency.has(from)) adjacency.set(from, []);
      adjacency.get(from).push({ i, to });
    }
  });
  const parent = new Map([[0, null]]);                   // node -> { edge, from }
  const inTree = new Set();
  const queue = [0];
  while (queue.length > 0) {
    const n = queue.shift();
    for (const { i, to } of adjacency.get(n) || []) {
      if (!parent.has(to)) { parent.set(to, { edge: i, from: n }); inTree.add(i); queue.push(to); }
    }
  }
  const ancestors = (n) => {
    const list = [n];
    while (parent.get(n)) { n = parent.get(n).from; list.push(n); }
    return list;
  };

  const loops = [];
  edges.forEach((e, i) => {
    if (inTree.has(i) || !parent.has(e.a) || !parent.has(e.b)) return;
    const steps = [{ edge: i, from: e.a }];                // the extra edge, walked a -> b
    const up = ancestors(e.b);
    const down = ancestors(e.a);
    const downSet = new Set(down);
    const meet = up.find((n) => downSet.has(n));
    for (const n of up) {                                  // from b up to the meeting node
      if (n === meet) break;
      steps.push({ edge: parent.get(n).edge, from: n });
    }
    const back = [];
    for (const n of down) {                                // from the meeting node down to a
      if (n === meet) break;
      back.push({ edge: parent.get(n).edge, from: parent.get(n).from });
    }
    steps.push(...back.reverse());

    const items = steps.map((s) => {
      const edge = edges[s.edge];
      const sign = edge.a === s.from ? 1 : -1;
      return { name: edge.name, drop: sign * lawDrop(edge) };
    });
    const sum = items.reduce((t, x) => t + x.drop, 0);
    const scale = Math.max(0, ...items.map((x) => Math.abs(x.drop)));
    loops.push({ items, sum, pass: Math.abs(sum) <= 1e-9 * scale + 1e-15 });
  });
  return { loops, pass: loops.every((l) => l.pass), count: loops.length };
}

/* --- power analysis (positive = absorbed, negative = supplied) --- */
function powerOf(result) {
  const rows = result.branches
    .filter((b) => CIRCUIT_TYPES.includes(b.type))
    .map((b) => ({ name: b.name, type: b.type, power: b.power }));
  let supplied = 0;
  let absorbed = 0;
  let resistive = 0;                                      // resistors and lamps
  let diodes = 0;
  let charging = 0;                                       // sources (and op-amp outputs) that absorb power
  for (const r of rows) {
    if (r.power < 0) supplied -= r.power; else absorbed += r.power;
    if (r.type === 'resistor' || r.type === 'lamp') resistive += r.power;
    else if (r.type === 'diode') diodes += r.power;
    else if (r.power > 0 && (r.type === 'vsource' || r.type === 'isource' || r.type === 'opamp')) charging += r.power;
  }
  for (const r of rows) {
    r.role = r.power < 0 ? 'supplies' : r.power > 0 ? 'absorbs' : 'idle';
    r.share = r.power < 0 ? (supplied ? -r.power / supplied : 0) : (absorbed ? r.power / absorbed : 0);
  }
  const imbalance = supplied - absorbed;
  return {
    rows, supplied, absorbed, resistive, diodes, charging, imbalance,
    efficiency: supplied > 0 ? resistive / supplied : null,
    balanced: Math.abs(imbalance) <= 1e-9 * Math.max(supplied, absorbed, 1e-18),
  };
}

/* --- V-I characteristics: one graph spec per component --- */
function viSpecsOf(result) {
  return result.branches
    .filter((b) => CIRCUIT_TYPES.includes(b.type))
    .map((b) => ({
      kind: 'vi', name: b.name, type: b.type, value: b.value, voltage: b.voltage, current: b.current,
      closed: b.closed, vf: b.vf, vmax: b.vmax, vmin: b.vmin, vin: b.vin, w: 340, h: 215,
    }));
}

/* --- step-by-step nodal analysis, written from the real matrix --- */
function fmtNum(n) {
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e-3 && abs < 1e5) return String(parseFloat(n.toPrecision(4)));
  return n.toExponential(2).replace('e+', 'e');
}

function matrixLines(mna) {
  const n = mna.size;
  const cells = mna.A.map((row) => row.map(fmtNum));
  const widths = Array.from({ length: n }, (_, c) => Math.max(...cells.map((r) => r[c].length)));
  const labelW = Math.max(...mna.labels.map((l) => l.length));
  const zs = mna.z.map(fmtNum);
  const zW = Math.max(...zs.map((s) => s.length));
  const mid = Math.floor((n - 1) / 2);
  return cells.map((row, i) => {
    const left = `[ ${row.map((c, j) => c.padStart(widths[j])).join('  ')} ]`;
    return `${left}  ${i === mid ? '×' : ' '}  [ ${mna.labels[i].padEnd(labelW)} ]  ${i === mid ? '=' : ' '}  [ ${zs[i].padStart(zW)} ]`;
  });
}

const STATE_TEXT = {
  on: 'conducting (V = Vf)', off: 'blocking (I = 0)',
  lin: 'linear (V+ = V−)', hi: 'saturated high (Vout = upper limit)', lo: 'saturated low (Vout = lower limit)',
};

function stepsOf(result, kcl, kvl, power) {
  const { nodes, branches, mna } = result;
  const solved = nodes.filter((n) => n.solved);
  const vlabel = (id) => (id === 0 ? 'GND' : `V(${nodes[id].name})`);
  const vtext = (id) => formatSI(nodes[id].voltage, 'V');
  const real = branches.filter((b) => b.type !== 'voltmeter');
  const defined = new Map(mna.vDefined.map((d) => [d.name, d]));        // parts that add an unknown current
  const steps = [];

  /* 1. nodes */
  const attached = nodes.map(() => []);
  for (const b of real) { attached[b.a].push(b.name); if (b.b !== b.a) attached[b.b].push(b.name); }
  for (const b of real) if (b.type === 'opamp') { attached[b.inp].push(`${b.name}(+/−)`); if (b.inn !== b.inp) attached[b.inn].push(`${b.name}(+/−)`); }
  steps.push({
    title: 'Identify the nodes and choose the reference',
    text: [`Grid points joined by wires form one electrical node. This circuit has ${solved.length} nodes. GND is the 0 V reference, so ${mna.N} node voltage${mna.N === 1 ? ' is' : 's are'} unknown.`],
    mono: solved.map((n) => `${n.name.padEnd(4)} ${n.id === 0 ? '(reference, 0 V)  ' : ''}connects: ${attached[n.id].join(', ') || '-'}`),
  });

  /* 2. components and their models */
  const compLines = branches.map((b) => {
    const ends = `${nodes[b.a].name} → ${nodes[b.b].name}`;
    switch (b.type) {
      case 'resistor': return `${b.name} = ${formatSI(b.value, 'Ω')}   (${ends})   conductance G = 1/R = ${formatSI(1 / b.value, 'S')}`;
      case 'lamp': return `${b.name} = ${formatSI(b.value, 'Ω')} lamp   (${ends})   modelled as a resistor, G = ${formatSI(1 / b.value, 'S')}`;
      case 'vsource': return `${b.name} = ${formatSI(b.value, 'V')}   (+ at ${nodes[b.a].name}, − at ${nodes[b.b].name})   adds the unknown current I(${b.name})`;
      case 'isource': return `${b.name} = ${formatSI(b.value, 'A')}   (arrow from ${nodes[b.a].name} to ${nodes[b.b].name})   known current`;
      case 'switch': return b.closed
        ? `${b.name}   closed switch (${ends})   acts as a 0 V source: unknown current I(${b.name})`
        : `${b.name}   open switch (${ends})   no connection, no current`;
      case 'diode': return `${b.name}   diode, Vf = ${formatSI(b.vf, 'V')}   (anode ${nodes[b.a].name}, cathode ${nodes[b.b].name})   ${b.state === 'on' ? `conducting: acts as a ${formatSI(b.vf, 'V')} source, unknown current I(${b.name})` : 'blocking: no connection, no current'}`;
      case 'opamp': return `${b.name}   ideal op-amp, output limits ${formatSI(b.vmin, 'V')} to ${formatSI(b.vmax, 'V')}   (+ ${nodes[b.inp].name}, − ${nodes[b.inn].name}, output ${nodes[b.a].name})   ${b.mode === 'lin' ? 'linear: V(+) = V(−)' : `saturated: output fixed at ${formatSI(b.mode === 'hi' ? b.vmax : b.vmin, 'V')}`}; inputs draw no current`;
      case 'ammeter': return `${b.name}   ideal ammeter, 0 V drop (${ends})   acts as a 0 V source: unknown current I(${b.name})`;
      default: return `${b.name}   ideal voltmeter between ${nodes[b.a].name} and ${nodes[b.b].name}   draws no current`;
    }
  });
  steps.push({
    title: 'List the components',
    text: ['Each resistor and lamp contributes a conductance. Voltage sources, ammeters, closed switches, conducting diodes and op-amp outputs add one unknown current each. Current sources are known values. Open switches and blocking diodes carry no current.'],
    mono: compLines,
  });

  /* 3. device states (only when the circuit has diodes or op-amps) */
  if (result.devices.length > 0) {
    steps.push({
      title: 'Find the diode and op-amp states',
      text: [`Diodes and op-amps are piecewise linear: each has a few states that are each a simple linear model. The solver guesses the states, solves, and flips the state that is violated the most. It settled after ${result.iterations} solve${result.iterations === 1 ? '' : 's'}:`],
      mono: result.devices.map((d) => `${d.name.padEnd(5)} ${STATE_TEXT[d.state] || d.state}`),
    });
  }

  /* 4. equations */
  const eq = [];
  for (const n of solved) {
    if (n.id === 0) continue;
    const terms = [];
    const sourceTerms = [];                              // listed after the resistor terms
    let rhs = 0;
    for (const b of real) {
      if (b.a === b.b) continue;
      const side = b.a === n.id ? 'a' : b.b === n.id ? 'b' : null;
      if (!side) continue;
      if (b.type === 'resistor' || b.type === 'lamp') {
        const other = side === 'a' ? b.b : b.a;
        const g = formatSI(1 / b.value, 'S');
        terms.push({ neg: false, text: other === 0 ? `${g}·${vlabel(n.id)}` : `${g}·(${vlabel(n.id)} − ${vlabel(other)})` });
      } else if (defined.has(b.name)) {
        sourceTerms.push({ neg: side === 'b', text: `I(${b.name})` });
      } else if (b.type === 'isource') {
        rhs += side === 'a' ? -b.value : b.value;
      }
    }
    terms.push(...sourceTerms);
    const lhs = terms.length === 0 ? '0' : terms.map((t, i) => (i === 0 ? (t.neg ? '−' : '') : (t.neg ? ' − ' : ' + ')) + t.text).join('');
    eq.push(`KCL at ${n.name}:  ${lhs} = ${formatSI(rhs, 'A')}`);
  }
  for (const b of real) {
    const d = defined.get(b.name);
    if (!d) continue;
    if (b.type === 'opamp') {
      eq.push(b.mode === 'lin'
        ? `${b.name}:  ${vlabel(b.inp)} − ${vlabel(b.inn)} = 0 V`
        : `${b.name}:  ${vlabel(b.a)} = ${formatSI(b.mode === 'hi' ? b.vmax : b.vmin, 'V')}`);
      continue;
    }
    let lhs;
    if (b.a !== 0 && b.b !== 0) lhs = `${vlabel(b.a)} − ${vlabel(b.b)}`;
    else if (b.b === 0) lhs = vlabel(b.a);
    else lhs = `−${vlabel(b.b)}`;
    eq.push(`${b.name}:  ${lhs} = ${formatSI(b.type === 'vsource' ? b.value : b.type === 'diode' ? b.vf : 0, 'V')}`);
  }
  steps.push({
    title: 'Write the equations',
    text: ['At every node other than GND the currents leaving the node add up to zero (KCL). Current sources move to the right-hand side. Each voltage-defined part adds one voltage equation. An op-amp output current enters the equation of its output node.'],
    mono: eq,
  });

  /* 5. matrix */
  steps.push({
    title: 'Put the equations in matrix form  A · x = z',
    text: mna.size <= 8
      ? ['The first rows are the KCL equations (right-hand side in amperes). The last rows are the voltage equations (volts). All numbers here are in base units (S, A, V).']
      : [`The system is ${mna.size} × ${mna.size}, which is too large to print here.`],
    mono: mna.size <= 8 ? matrixLines(mna) : [],
  });

  /* 6. solution */
  const solution = [];
  mna.labels.forEach((label, i) => {
    if (label.startsWith('V(')) {
      const node = nodes.find((n) => `V(${n.name})` === label);
      solution.push(`${label} = ${formatSI(node.voltage, 'V')}`);
    } else {
      const b = branches.find((x) => `I(${x.name})` === label);
      const note = b.type === 'vsource' ? (b.current < 0 ? '  (negative: the source delivers current from its + terminal)' : '  (positive: the source absorbs current)')
        : b.type === 'opamp' ? (b.current < 0 ? '  (negative: the op-amp delivers current from its output)' : '  (positive: the op-amp sinks current at its output)') : '';
      solution.push(`${label} = ${formatSI(b.current, 'A')}${note}`);
    }
  });
  steps.push({
    title: 'Solve the system',
    text: ['LU decomposition with pivoting solves the matrix equation. The solution is:'],
    mono: solution,
  });

  /* 7. branch quantities */
  const back = [];
  for (const b of branches) {
    if (b.type === 'resistor' || b.type === 'lamp') {
      back.push(`I(${b.name}) = (${vlabel(b.a)} − ${vlabel(b.b)}) / ${b.name} = (${vtext(b.a)} − ${vtext(b.b)}) / ${formatSI(b.value, 'Ω')} = ${formatSI(b.current, 'A')}`);
    } else if (b.type === 'voltmeter') {
      back.push(`${b.name} = ${vlabel(b.a)} − ${vlabel(b.b)} = ${b.voltage === null ? 'not connected' : formatSI(b.voltage, 'V')}`);
    } else if (b.type === 'isource') {
      back.push(`V(${b.name}) = ${vlabel(b.a)} − ${vlabel(b.b)} = ${formatSI(b.voltage, 'V')}   (I = ${formatSI(b.current, 'A')} is given)`);
    } else if (b.type === 'opamp') {
      back.push(`${b.name}: V(out) = ${formatSI(b.voltage, 'V')},  V(+) − V(−) = ${formatSI(b.vin, 'V')},  current into the output = ${formatSI(b.current, 'A')}`);
    } else if ((b.type === 'switch' && !b.closed) || (b.type === 'diode' && b.state !== 'on')) {
      back.push(`I(${b.name}) = 0   (${b.type === 'switch' ? 'open switch' : 'blocking diode'}),  V(${b.name}) = ${b.voltage === null ? 'undefined' : formatSI(b.voltage, 'V')}`);
    } else {
      back.push(`I(${b.name}) = ${formatSI(b.current, 'A')}   (from the solution)`);
    }
  }
  steps.push({ title: 'Find the branch currents and voltages', text: ['Currents follow from Ohm\'s law and the node voltages.'], mono: back });

  /* 8. power */
  steps.push({
    title: 'Calculate the power',
    text: ['P = V × I for each part, with V = V(a) − V(b) and I flowing from a to b. Positive power is absorbed, negative power is supplied. An op-amp\'s output power comes from its (unmodelled) supply rails.'],
    mono: branches.filter((b) => CIRCUIT_TYPES.includes(b.type)).map((b) =>
      `P(${b.name}) = (${formatSI(b.voltage, 'V')}) × (${formatSI(b.current, 'A')}) = ${formatSI(b.power, 'W')}`),
  });

  /* 9. verification */
  steps.push({
    title: 'Check the answer',
    text: [
      `KCL: ${kcl.rows.length} node sums checked, largest residual ${residualText(kcl.maxResidual, 'A')} - ${kcl.pass ? 'all balance' : 'MISMATCH'}.`,
      `KVL: ${kvl.count} loop${kvl.count === 1 ? '' : 's'} checked - ${kvl.pass ? 'all sum to zero' : 'MISMATCH'}.`,
      `Power: supplied ${formatSI(power.supplied, 'W')}, absorbed ${formatSI(power.absorbed, 'W')} - ${power.balanced ? 'balanced' : 'MISMATCH'}.`,
    ],
    mono: [],
  });
  return steps;
}

function analyzeCircuit(result) {
  if (!result || !result.ok) return null;
  const kcl = kclOf(result);
  const kvl = kvlOf(result);
  const power = powerOf(result);
  return {
    kcl, kvl, power,
    vi: viSpecsOf(result),
    steps: stepsOf(result, kcl, kvl, power),
  };
}


/* ==========================================================
   3. TEST CIRCUITS
   Each part is [type, x1, y1, x2, y2, value, extras]  (ground: [type, x, y]).
   For a voltage source the first point is +, for a current source the arrow goes
   from the first point to the second, for a diode the first point is the anode.
   An op-amp is [ 'opamp', x, y, , , , extras ]: (x, y) is the point midway between its two
   inputs; the inverting input (-) is one grid step above it, the non-inverting input (+)
   one step below, and the output three steps to the right. extras.flip swaps the inputs.
   extras may also hold rating (lamp), closed (switch), vmax / vmin (op-amp).
   Parts are named in the order they are listed (R1, R2, ... V1, ... ).

   `expected` is the hand calculation. Numbers are written {value|unit} so they follow
   the display-unit settings. tests/solver-tests.js checks every one of them against an
   independent calculation.
   ========================================================== */
const TEST_CIRCUITS = [
  {
    title: 'Reference circuit: two resistors in series',
    description: '12 V source with R1 = 1 kΩ and R2 = 1 kΩ in series (the assignment\'s reference circuit).',
    expected: 'Req = {2000|Ω}, I = 12 V / 2 kΩ = {0.006|A} through both resistors; VR1 = VR2 = {6|V}; N1 = {12|V}, N2 = {6|V}; the source supplies {0.072|W}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 12],
      ['wire', 3, 3, 3, 2], ['wire', 3, 2, 5, 2],
      ['resistor', 5, 2, 8, 2, 1000],
      ['wire', 8, 2, 11, 2], ['wire', 11, 2, 11, 3],
      ['resistor', 11, 3, 11, 5, 1000],
      ['wire', 11, 5, 11, 6], ['wire', 11, 6, 3, 6], ['wire', 3, 6, 3, 5],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Parallel resistors',
    description: '12 V source across R1 = 1 kΩ and R2 = 2 kΩ in parallel.',
    expected: 'Both resistors have {12|V} across them: I(R1) = {0.012|A}, I(R2) = {0.006|A}; total {0.018|A}; Req = 1 kΩ ∥ 2 kΩ = {666.6667|Ω}; P(R1) = {0.144|W}, P(R2) = {0.072|W}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 12],
      ['wire', 3, 3, 3, 2], ['wire', 3, 2, 7, 2], ['wire', 7, 2, 11, 2],
      ['resistor', 7, 2, 7, 6, 1000], ['resistor', 11, 2, 11, 6, 2000],
      ['wire', 3, 5, 3, 6], ['wire', 3, 6, 7, 6], ['wire', 7, 6, 11, 6],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Series-parallel',
    description: '12 V source, R1 = 1 kΩ in series with R2 = 2 kΩ in parallel with R3 = 2 kΩ.',
    expected: 'The parallel pair is {1000|Ω}, so Req = {2000|Ω} and I = {0.006|A}; VR1 = {6|V}; the pair has {6|V} across it (N2) and carries {0.003|A} in each resistor.',
    parts: [
      ['vsource', 3, 3, 3, 5, 12],
      ['wire', 3, 3, 3, 2], ['wire', 3, 2, 5, 2],
      ['resistor', 5, 2, 8, 2, 1000],
      ['wire', 8, 2, 10, 2], ['wire', 10, 2, 12, 2],
      ['resistor', 10, 2, 10, 6, 2000], ['resistor', 12, 2, 12, 6, 2000],
      ['wire', 3, 5, 3, 6], ['wire', 3, 6, 10, 6], ['wire', 10, 6, 12, 6],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Current source with parallel resistors',
    description: '10 mA current source driving R1 = 1 kΩ in parallel with R2 = 4 kΩ.',
    expected: 'R1 ∥ R2 = {800|Ω}, so N1 = 10 mA × 800 Ω = {8|V}; I(R1) = {0.008|A}, I(R2) = {0.002|A}; P(R1) = {0.064|W}, P(R2) = {0.016|W}; the source supplies {0.08|W}.',
    parts: [
      ['isource', 3, 6, 3, 3, 0.01],
      ['wire', 3, 3, 3, 2], ['wire', 3, 2, 7, 2], ['wire', 7, 2, 11, 2],
      ['resistor', 7, 2, 7, 6, 1000], ['resistor', 11, 2, 11, 6, 4000],
      ['wire', 3, 6, 7, 6], ['wire', 7, 6, 11, 6],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Two voltage sources',
    description: 'V1 = 12 V through R1 = 1 kΩ and V2 = 3 V through R2 = 1 kΩ meet at one node, which goes to ground through R3 = 1 kΩ.',
    expected: 'KCL at the middle node N3: (12 − V)/1k + (3 − V)/1k = V/1k, so N3 = {5|V}. I(R1) = {0.007|A}, I(R2) = {0.002|A} flowing INTO V2 (it is charged), I(R3) = {0.005|A}. V1 supplies {0.084|W}; V2 absorbs {0.006|W}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 12], ['vsource', 13, 3, 13, 5, 3],
      ['wire', 3, 3, 3, 2], ['resistor', 3, 2, 6, 2, 1000],
      ['wire', 6, 2, 8, 2], ['wire', 8, 2, 10, 2], ['resistor', 10, 2, 13, 2, 1000],
      ['wire', 13, 2, 13, 3],
      ['resistor', 8, 2, 8, 6, 1000],
      ['wire', 3, 5, 3, 6], ['wire', 3, 6, 8, 6], ['wire', 8, 6, 13, 6], ['wire', 13, 5, 13, 6],
      ['ground', 8, 6],
    ],
  },
  {
    title: 'Switch (closed) and lamp',
    description: '12 V source, closed switch S1, lamp L1 = 100 Ω (rated 1 W) and R1 = 20 Ω in series.',
    expected: 'S1 is an ideal short, so I = 12 V / (100 Ω + 20 Ω) = {0.1|A}; V(L1) = {10|V}, V(R1) = {2|V}; P(L1) = {1|W} (100% of its rating, fully lit); P(R1) = {0.2|W}; N1 = N2 = {12|V}, N3 = {2|V}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 12],
      ['wire', 3, 3, 3, 2],
      ['switch', 3, 2, 6, 2, null, { closed: true }],
      ['lamp', 6, 2, 10, 2, 100, { rating: 1 }],
      ['wire', 10, 2, 12, 2],
      ['resistor', 12, 2, 12, 6, 20],
      ['wire', 3, 5, 3, 6], ['wire', 3, 6, 12, 6],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Open switch and two lamps',
    description: '12 V source across lamp L1 = 120 Ω (rated 2 W) and, in parallel, an open switch S1 in series with lamp L2 = 120 Ω. Double-click S1 to close it.',
    expected: 'The L2 branch is broken: I(L2) = 0, so L2 is dark and N2 = {0|V}; the open switch has the full {12|V} across it. I(L1) = 12 V / 120 Ω = {0.1|A}, P(L1) = {1.2|W} (60% of its rating); the source supplies {1.2|W}. (Closing S1 gives {0.2|A} in total.)',
    parts: [
      ['vsource', 3, 3, 3, 5, 12],
      ['wire', 3, 3, 3, 2], ['wire', 3, 2, 7, 2], ['wire', 7, 2, 11, 2],
      ['lamp', 7, 2, 7, 6, 120, { rating: 2 }],
      ['switch', 11, 2, 11, 4, null, { closed: false }],
      ['lamp', 11, 4, 11, 6, 120, { rating: 2 }],
      ['wire', 3, 5, 3, 6], ['wire', 3, 6, 7, 6], ['wire', 7, 6, 11, 6],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Diodes: one forward, one reversed',
    description: '12 V source feeding two branches: R1 = 1 kΩ with D1 forward-biased, and R2 = 1 kΩ with D2 reverse-biased (both diodes Vf = 0.7 V).',
    expected: 'D1 conducts: N2 = {0.7|V}, I(R1) = (12 − 0.7) V / 1 kΩ = {0.0113|A}, VR1 = {11.3|V}. D2 blocks: I(R2) = 0, N3 = {12|V}, V(D2) = {-12|V}. The source supplies {0.1356|W}: R1 {0.12769|W} + D1 {0.00791|W}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 12],
      ['wire', 3, 3, 3, 2], ['wire', 3, 2, 7, 2], ['wire', 7, 2, 11, 2],
      ['resistor', 7, 2, 7, 4, 1000], ['diode', 7, 4, 7, 6, 0.7],
      ['resistor', 11, 2, 11, 4, 1000], ['diode', 11, 6, 11, 4, 0.7],
      ['wire', 3, 5, 3, 6], ['wire', 3, 6, 7, 6], ['wire', 7, 6, 11, 6],
      ['ground', 3, 6],
    ],
  },
  {
    title: 'Op-amp: inverting amplifier',
    description: '1 V source, input resistor R1 = 1 kΩ, feedback resistor R2 = 10 kΩ, ideal op-amp U1 with output limits ±12 V.',
    expected: 'Gain = −R2/R1 = −10, so N3 (output) = {-10|V}; the inverting input N2 is a virtual ground = {0|V}; I(R1) = I(R2) = {0.001|A}; the op-amp supplies {0.01|W}, the source {0.001|W}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 1],
      ['resistor', 3, 3, 6, 3, 1000],
      ['wire', 6, 3, 7, 3], ['wire', 7, 3, 9, 3],
      ['wire', 7, 3, 7, 1], ['resistor', 7, 1, 12, 1, 10000], ['wire', 12, 1, 12, 4],
      ['opamp', 9, 4, null, null, null, { vmax: 12, vmin: -12 }],
      ['wire', 9, 5, 9, 7], ['wire', 3, 5, 3, 7], ['wire', 3, 7, 9, 7],
      ['ground', 9, 7],
    ],
  },
  {
    title: 'Op-amp: output limit (saturation)',
    description: 'Non-inverting amplifier: 2 V input, feedback R1 = 10 kΩ, R2 = 1 kΩ to ground, op-amp U1 limited to ±12 V.',
    expected: 'The ideal gain 1 + 10k/1k = 11 would give 22 V, but the output is limited: N2 = {12|V} (saturated high). The feedback divider then gives N3 = 12 V × 1k/11k = {1.090909|V}; I(R1) = I(R2) = {0.001090909|A}; the op-amp supplies {0.0130909|W}.',
    parts: [
      ['vsource', 3, 3, 3, 5, 2],
      ['wire', 3, 3, 9, 3],
      ['resistor', 12, 7, 7, 7, 10000], ['wire', 12, 4, 12, 7],
      ['wire', 7, 7, 7, 5], ['wire', 7, 5, 9, 5],
      ['resistor', 7, 7, 7, 10, 1000],
      ['opamp', 9, 4, null, null, null, { flip: true, vmax: 12, vmin: -12 }],
      ['wire', 3, 5, 3, 10], ['wire', 3, 10, 7, 10],
      ['ground', 7, 10],
    ],
  },
];

/* Converts a test-circuit row into a part spec (the shape addPart expects) */
function specFromArray(item) {
  const [type, x1, y1, x2, y2, value, extras = {}] = item;
  if (type === 'ground') return { type, a: { x: x1, y: y1 }, b: null };
  if (type === 'opamp') {
    const pins = opampPins({ x: x1, y: y1 }, 0);
    const spec = { type, ...pins, ...extras };
    if (extras.flip) [spec.a, spec.b] = [spec.b, spec.a];
    delete spec.flip;
    return spec;
  }
  const spec = { type, a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, ...extras };
  if (value !== null && value !== undefined) spec.value = value;
  return spec;
}

/* The three pins of an op-amp whose input midpoint is m. `turns` rotates it clockwise by 90° steps.
   a = non-inverting (+), b = inverting (-), c = output. */
function opampPins(m, turns) {
  let pins = { a: { x: 0, y: 1 }, b: { x: 0, y: -1 }, c: { x: 3, y: 0 } };           // relative to m, facing right
  for (let i = 0; i < ((turns % 4) + 4) % 4; i++) {
    pins = Object.fromEntries(Object.entries(pins).map(([k, p]) => [k, { x: -p.y, y: p.x }]));
  }
  return Object.fromEntries(Object.entries(pins).map(([k, p]) => [k, { x: m.x + p.x, y: m.y + p.y }]));
}


/* ==========================================================
   4. STATE, HISTORY, SAVE / LOAD
   ========================================================== */
const state = {
  parts: [],                       // { id, type, name, a:{x,y}, b:{x,y}|null, c?:{x,y}, value, ... }
  nextId: 1,
  counters: {},                    // for default names V1, R2, ...
  tool: 'select',
  start: null,                     // first click of a two-click placement
  hover: null,                     // grid point under the mouse
  hoverPartId: null,
  selectedId: null,
  result: null,                    // output of solveCircuit
  branchByPart: new Map(),         // partId -> branch of the last result
  wireFlows: new Map(),            // wire id -> current
  testInfo: null,                  // shown in the Results tab while a test circuit is untouched
  view: { tx: 0, ty: 0, k: 1 },    // camera: screen = world * k + (tx, ty)
  running: false,                  // true while the simulation (and its animation) is running
  options: { autoSolve: false, nodeLabels: true, showVI: false, grid: true },
  undo: [],
  redo: [],
};

const getPart = (id) => state.parts.find((p) => p.id === id) || null;

function isNameTaken(name, exceptId) {
  const lower = name.toLowerCase();
  return state.parts.some((p) => p.id !== exceptId && p.name && p.name.toLowerCase() === lower);
}

function nextName(type) {
  const prefix = NAME_PREFIX[type];
  if (!prefix) return undefined;
  let n = state.counters[type] || 0;
  let name;
  do { n += 1; name = `${prefix}${n}`; } while (isNameTaken(name));
  state.counters[type] = n;
  return name;
}

const copyPoint = (p) => ({ x: p.x, y: p.y });

/* spec: { type, a, b, c, name, value, rating, closed, vmax, vmin }; missing properties get defaults */
function addPart(spec) {
  const { type } = spec;
  const part = { id: state.nextId++, type, a: copyPoint(spec.a), b: spec.b ? copyPoint(spec.b) : null };
  if (spec.c) part.c = copyPoint(spec.c);
  const defaults = defaultProps(type);
  for (const key of Object.keys(defaults)) part[key] = spec[key] !== undefined ? spec[key] : defaults[key];
  if (type in NAME_PREFIX) part.name = spec.name || nextName(type);
  state.parts.push(part);
  return part;
}

/* --- undo / redo (snapshots of the circuit) --- */
const snapshot = () => JSON.stringify({ parts: state.parts, nextId: state.nextId, counters: state.counters });

function pushHistory() {
  state.undo.push(snapshot());
  if (state.undo.length > 100) state.undo.shift();
  state.redo = [];
  updateHistoryButtons();
}

function restoreSnapshot(text) {
  const data = JSON.parse(text);
  state.parts = data.parts;
  state.nextId = data.nextId;
  state.counters = data.counters;
  if (!getPart(state.selectedId)) state.selectedId = null;
  state.start = null;
  afterEdit();
}

function undo() {
  if (state.undo.length === 0) return;
  state.redo.push(snapshot());
  restoreSnapshot(state.undo.pop());
  updateHistoryButtons();
}

function redo() {
  if (state.redo.length === 0) return;
  state.undo.push(snapshot());
  restoreSnapshot(state.redo.pop());
  updateHistoryButtons();
}

/* --- save / load --- */
function serializeCircuit() {
  const parts = state.parts.map((part) => {
    const out = { type: part.type, a: part.a };
    if (part.b) out.b = part.b;
    if (part.c) out.c = part.c;
    if (part.name !== undefined) out.name = part.name;
    for (const key of PART_FIELDS) if (part[key] !== undefined) out[key] = part[key];
    return out;
  });
  return JSON.stringify({ format: FILE_FORMAT, version: 3, parts }, null, 2);
}

/* An op-amp's pins must be a valid footprint: inputs two steps apart, output three steps out from
   their midpoint at a right angle. */
function validOpampPins(a, b, c) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const horizontal = dy === 0 && Math.abs(dx) === 2;
  const vertical = dx === 0 && Math.abs(dy) === 2;
  if (!horizontal && !vertical) return false;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  return vertical
    ? c.y === my && Math.abs(c.x - mx) === 3
    : c.x === mx && Math.abs(c.y - my) === 3;
}

/* Reads and strictly validates a circuit file. Returns a list of part specs or throws Error. */
function parseCircuitFile(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('the file is not valid JSON.'); }
  if (!data || data.format !== FILE_FORMAT || !Array.isArray(data.parts)) {
    throw new Error('this is not a DC Circuit Simulator file.');
  }
  if (data.parts.length > MAX_PARTS) throw new Error(`the file has more than ${MAX_PARTS} parts.`);

  const readPoint = (p, where) => {
    if (!p || !Number.isInteger(p.x) || !Number.isInteger(p.y) || Math.abs(p.x) > MAX_COORD || Math.abs(p.y) > MAX_COORD) {
      throw new Error(`${where} has an invalid position.`);
    }
    return { x: p.x, y: p.y };
  };

  const names = new Set();
  const spans = new Set();
  return data.parts.map((p, i) => {
    const where = `Part ${i + 1}`;
    if (!p || !ALL_TYPES.includes(p.type)) throw new Error(`${where} has an unknown type.`);
    const spec = { type: p.type, a: readPoint(p.a, where), b: null };
    if (p.type === 'opamp') {
      spec.b = readPoint(p.b, where);
      spec.c = readPoint(p.c, where);
      if (!validOpampPins(spec.a, spec.b, spec.c)) throw new Error(`${where} is an op-amp with an invalid pin layout.`);
    } else if (p.type !== 'ground') {
      spec.b = readPoint(p.b, where);
      if (samePoint(spec.a, spec.b)) throw new Error(`${where} has both ends on the same point.`);
      if (!isAligned(spec.a, spec.b)) throw new Error(`${where} is not horizontal or vertical.`);
    }
    if (p.type !== 'ground') {
      const span = pinsOf(spec).map(pointKey).sort().join('|');
      if (spans.has(span)) throw new Error(`${where} duplicates another part between the same points.`);
      spans.add(span);
    }

    const defaults = defaultProps(p.type);
    for (const key of Object.keys(defaults)) {
      spec[key] = p[key] === undefined ? defaults[key] : p[key];
    }
    const problem = propError(p.type, spec);
    if (problem) throw new Error(`${where}: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`);

    if (p.type in NAME_PREFIX) {
      const name = typeof p.name === 'string' ? p.name.trim() : '';
      if (!NAME_PATTERN.test(name)) throw new Error(`${where} has an invalid name.`);
      if (names.has(name.toLowerCase())) throw new Error(`The name "${name}" is used twice.`);
      names.add(name.toLowerCase());
      spec.name = name;
    }
    return spec;
  });
}

/* Replace the whole circuit (used by Clear, test circuits and Open) */
function replaceCircuit(specs) {
  state.parts = [];
  state.nextId = 1;
  state.counters = {};
  state.start = null;
  state.selectedId = null;
  specs.forEach(addPart);
  afterEdit();
}


/* ==========================================================
   5. DRAWING
   Layers inside the camera group: parts, animation, node labels, overlay.
   Only the layer that changed is redrawn, so the animation keeps running while
   the mouse moves.

   Every symbol is described ONCE as a list of simple shapes in the part's local frame
   (symbolShapes) plus text labels in world coordinates (symbolTexts). The screen draws
   them as SVG and the exports draw the same shapes on a canvas, so they cannot drift apart.
   ========================================================== */
const SVG_NS = 'http://www.w3.org/2000/svg';
let els = {};
let layers = {};

const $ = (id) => document.getElementById(id);
const toPixel = (p) => ({ x: p.x * GRID, y: p.y * GRID });

function svgEl(tag, attrs, parent) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const name in attrs) el.setAttribute(name, attrs[name]);
  if (parent) parent.appendChild(el);
  return el;
}

/* --- camera --- */
function applyView() {
  const { tx, ty, k } = state.view;
  els.world.setAttribute('transform', `translate(${tx} ${ty}) scale(${k})`);
  const size = GRID * k;
  els.gridPattern.setAttribute('width', size);
  els.gridPattern.setAttribute('height', size);
  els.gridPattern.setAttribute('x', tx - size / 2);          // dots sit at the centre of each tile
  els.gridPattern.setAttribute('y', ty - size / 2);
  els.gridDot.setAttribute('cx', size / 2);
  els.gridDot.setAttribute('cy', size / 2);
}

function boardSize() {
  const r = els.board.getBoundingClientRect();
  return { w: r.width || 800, h: r.height || 600 };
}

function screenPoint(evt) {
  const r = els.board.getBoundingClientRect();
  return { x: evt.clientX - r.left, y: evt.clientY - r.top };
}
const screenToWorld = (s) => ({ x: (s.x - state.view.tx) / state.view.k, y: (s.y - state.view.ty) / state.view.k });
const worldToGrid = (w) => ({ x: Math.round(w.x / GRID), y: Math.round(w.y / GRID) });

function zoomCentre(factor) { const { w, h } = boardSize(); zoomAt(w / 2, h / 2, factor); }

function zoomAt(sx, sy, factor) {
  const v = state.view;
  const k = clamp(v.k * factor, 0.3, 3);
  const ratio = k / v.k;
  v.tx = sx - (sx - v.tx) * ratio;
  v.ty = sy - (sy - v.ty) * ratio;
  v.k = k;
  applyView();
}

/* pixel rectangle around all pins (a ground symbol hangs below its pin); null when empty */
function partsBounds(parts) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const part of parts) {
    for (const p of pinsOf(part)) {
      const px = toPixel(p);
      minX = Math.min(minX, px.x); maxX = Math.max(maxX, px.x);
      minY = Math.min(minY, px.y); maxY = Math.max(maxY, px.y + (part.type === 'ground' ? 30 : 0));
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function fitView() {
  const { w, h } = boardSize();
  const box = partsBounds(state.parts);
  if (!box) {
    state.view = { tx: w / 2, ty: h / 2, k: 1 };
    applyView();
    return;
  }
  const pad = 90;
  const labelRoom = 150;                                  // part labels stick out to the right of vertical parts
  const bw = box.maxX - box.minX + 2 * pad + labelRoom;
  const k = clamp(Math.min(w / bw, h / (box.maxY - box.minY + 2 * pad)), 0.4, 1.3);
  state.view = { k, tx: w / 2 - ((box.minX + box.maxX + labelRoom) / 2) * k, ty: h / 2 - ((box.minY + box.maxY) / 2) * k };
  applyView();
}

/* --- geometry --- */
/* Local frame of a part: x runs along the part, y is the clockwise normal. For two-terminal
   parts the origin is the middle and x runs a -> b. For an op-amp the origin is the midpoint
   of the two inputs and x runs towards the output. `inv` is the side (+1 / -1 on local y)
   where the inverting input sits. */
function geometry(part) {
  const A = toPixel(part.a);
  if (part.type === 'opamp') {
    const B = toPixel(part.b);
    const C = toPixel(part.c);
    const cx = (A.x + B.x) / 2;
    const cy = (A.y + B.y) / 2;
    const len = Math.hypot(C.x - cx, C.y - cy);
    const ux = (C.x - cx) / len;
    const uy = (C.y - cy) / len;
    return {
      A, B, C, len, ux, uy, cx, cy,
      angle: (Math.atan2(uy, ux) * 180) / Math.PI,
      horizontal: Math.abs(uy) < 0.001,
      inv: (B.x - cx) * -uy + (B.y - cy) * ux > 0 ? 1 : -1,
    };
  }
  const B = toPixel(part.b);
  const len = Math.hypot(B.x - A.x, B.y - A.y);
  const ux = (B.x - A.x) / len;
  const uy = (B.y - A.y) / len;
  return {
    A, B, len, ux, uy,
    cx: (A.x + B.x) / 2, cy: (A.y + B.y) / 2,
    angle: (Math.atan2(B.y - A.y, B.x - A.x) * 180) / Math.PI,
    horizontal: Math.abs(uy) < 0.001,
  };
}

/* local frame -> world pixels */
const localToWorld = (geo, lx, ly) => ({ x: geo.cx + lx * geo.ux - ly * geo.uy, y: geo.cy + lx * geo.uy + ly * geo.ux });

/* op-amp body, in its local frame (inputs at x = 0, y = +/-50; output pin at x = 150) */
const OPAMP = { lead: 30, half: 64, tip: 122, pin: 150 };

/* half-length of the symbol body along the part (the rest is lead wire) */
function bodyHalf(type, len) {
  if (type === 'resistor') return Math.min(60, len - 16) / 2;
  if (type === 'vsource') return 5;
  if (type === 'switch') return Math.min(22, len / 2 - 4);
  if (type === 'diode') return 10;
  return 15;
}

function partLabel(part, branchByPart = state.branchByPart) {
  const br = branchByPart.get(part.id);
  switch (part.type) {
    case 'voltmeter': return br ? `${part.name} = ${formatSI(br.voltage, 'V')}` : part.name;
    case 'ammeter': return br ? `${part.name} = ${formatSI(br.current, 'A')}` : part.name;
    case 'switch': return `${part.name} (${part.closed ? 'closed' : 'open'})`;
    case 'lamp': return `${part.name} = ${formatSI(part.value, 'Ω')}${br ? ` · ${Math.round(br.brightness * 100)}%` : ''}`;
    case 'diode': return `${part.name} · Vf ${formatSI(part.value, 'V')}${br ? ` · ${br.state === 'on' ? 'on' : 'off'}` : ''}`;
    case 'opamp': return `${part.name} · ${formatSI(part.vmin, 'V')} to ${formatSI(part.vmax, 'V')}${br ? ` · ${{ lin: 'linear', hi: 'saturated +', lo: 'saturated −' }[br.mode]}` : ''}`;
    default: return `${part.name} = ${formatSI(part.value, PROPS[part.type][0].q)}`;
  }
}

/* The ground symbol, in world coordinates */
function groundShapes(P) {
  return [
    { t: 'line', x1: P.x, y1: P.y, x2: P.x, y2: P.y + 12 },
    { t: 'line', x1: P.x - 14, y1: P.y + 12, x2: P.x + 14, y2: P.y + 12 },
    { t: 'line', x1: P.x - 9, y1: P.y + 18, x2: P.x + 9, y2: P.y + 18 },
    { t: 'line', x1: P.x - 4, y1: P.y + 24, x2: P.x + 4, y2: P.y + 24 },
  ];
}

/* Shapes of a two-terminal part or op-amp in its local frame.
   t:'line' {x1,y1,x2,y2,cls}   t:'poly' {pts, close}   t:'circle' {cx,cy,r,fill,opacity}
   cls 'thick' = heavy stroke; fill 'face' = filled with the canvas colour, 'glow' = lamp light,
   'solid' = filled with the part colour. `br` is the solved branch (or null), used by the lamp's glow. */
function symbolShapes(part, geo, br) {
  const S = [];
  const line = (x1, y1, x2, y2, cls) => S.push({ t: 'line', x1, y1, x2, y2, cls });

  if (part.type === 'opamp') {
    line(0, -50, OPAMP.lead, -50);                                       // input leads
    line(0, 50, OPAMP.lead, 50);
    S.push({ t: 'poly', pts: [[OPAMP.lead, -OPAMP.half], [OPAMP.lead, OPAMP.half], [OPAMP.tip, 0]], close: true });
    line(OPAMP.tip, 0, OPAMP.pin, 0);                                    // output lead
    return S;
  }

  const half = geo.len / 2;
  const h = bodyHalf(part.type, geo.len);
  line(-half, 0, -h, 0);
  line(h, 0, half, 0);

  switch (part.type) {
    case 'resistor': {
      const pts = [[-h, 0]];
      const steps = 6;
      for (let i = 0; i < steps; i++) pts.push([-h + ((2 * h) * (i + 0.5)) / steps, i % 2 === 0 ? -9 : 9]);
      pts.push([h, 0]);
      S.push({ t: 'poly', pts });
      break;
    }
    case 'vsource':
      line(-5, -15, -5, 15);                                              // long plate = +
      line(5, -8, 5, 8, 'thick');                                         // short plate = -
      break;
    case 'isource':
      S.push({ t: 'circle', cx: 0, cy: 0, r: 15, fill: 'face' });
      line(-9, 0, 9, 0);
      S.push({ t: 'poly', pts: [[3, -5], [9, 0], [3, 5]] });              // arrow a -> b
      break;
    case 'voltmeter':
    case 'ammeter':
      S.push({ t: 'circle', cx: 0, cy: 0, r: 15, fill: 'face' });
      break;
    case 'lamp':
      S.push({ t: 'circle', cx: 0, cy: 0, r: 15, fill: 'face' });
      if (br && br.brightness > 0) S.push({ t: 'circle', cx: 0, cy: 0, r: 13.5, fill: 'glow', opacity: clamp(br.brightness, 0.08, 1) });
      line(-10.6, -10.6, 10.6, 10.6);
      line(-10.6, 10.6, 10.6, -10.6);
      break;
    case 'switch':
      S.push({ t: 'circle', cx: -h, cy: 0, r: 4.5, fill: 'solid' });
      S.push({ t: 'circle', cx: h, cy: 0, r: 4.5, fill: 'solid' });
      if (part.closed) line(-h, 0, h, 0, 'thick');                        // blade touching the far contact
      else line(-h, 0, h - 3, -17, 'thick');                              // blade lifted
      break;
    case 'diode':
      S.push({ t: 'poly', pts: [[-h, -11], [-h, 11], [h, 0]], close: true });
      line(h, -11, h, 11);                                                // bar on the cathode side
      break;
    default: break;
  }
  return S;
}

/* Text labels of a part, in world coordinates. cls: 'sign', 'letter' or 'label' */
function symbolTexts(part, geo, withLabel, branchByPart) {
  const T = [];
  const { cx, cy, ux, uy, horizontal } = geo;
  if (part.type === 'opamp') {
    const minus = localToWorld(geo, OPAMP.lead + 13, geo.inv * 40);
    const plus = localToWorld(geo, OPAMP.lead + 13, -geo.inv * 40);
    T.push({ x: minus.x, y: minus.y, text: '\u2212', cls: 'sign' }, { x: plus.x, y: plus.y, text: '+', cls: 'sign' });
    if (withLabel && part.name) {
      const at = localToWorld(geo, 76, -(OPAMP.half + 16));
      T.push({ x: at.x, y: at.y, text: partLabel(part, branchByPart), cls: 'label', anchor: 'middle' });
    }
    return T;
  }
  if (part.type === 'voltmeter' || part.type === 'ammeter') {
    T.push({ x: cx, y: cy, text: part.type === 'voltmeter' ? 'V' : 'A', cls: 'letter', anchor: 'middle' });
  }
  if (part.type === 'vsource' || part.type === 'voltmeter' || part.type === 'ammeter') {     // polarity signs, drawn unrotated beside the symbol
    const along = part.type === 'vsource' ? 14 : 24;
    const side = part.type === 'vsource' ? 24 : 20;
    const off = horizontal ? { x: 0, y: side } : { x: -side, y: 0 };
    T.push({ x: cx - ux * along + off.x, y: cy - uy * along + off.y, text: '+', cls: 'sign', anchor: 'middle' });
    if (part.type === 'vsource') T.push({ x: cx + ux * along + off.x, y: cy + uy * along + off.y, text: '\u2212', cls: 'sign', anchor: 'middle' });
  }
  if (withLabel && part.name) {
    T.push(horizontal
      ? { x: cx, y: cy - 28, text: partLabel(part, branchByPart), cls: 'label', anchor: 'middle' }
      : { x: cx + 26, y: cy, text: partLabel(part, branchByPart), cls: 'label', anchor: 'start' });
  }
  return T;
}

/* --- SVG renderer for shapes --- */
function addSvgShape(parent, s) {
  if (s.t === 'line') {
    svgEl('line', { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, ...(s.cls ? { class: s.cls } : {}) }, parent);
  } else if (s.t === 'poly') {
    svgEl(s.close ? 'polygon' : 'polyline', { points: s.pts.map((p) => p.join(',')).join(' ') }, parent);
  } else {
    svgEl('circle', { cx: s.cx, cy: s.cy, r: s.r, class: s.fill, ...(s.opacity !== undefined ? { opacity: s.opacity } : {}) }, parent);
  }
}

function addSvgText(parent, t) {
  const el = svgEl('text', { x: t.x, y: t.y, class: t.cls, 'text-anchor': t.anchor || 'middle' }, parent);
  el.textContent = t.text;
}

function drawPart(parent, part, ghost = false) {
  const classes = ['part', part.type];
  if (ghost) classes.push('ghost');
  else if (part.id === state.hoverPartId) classes.push(state.tool === 'delete' ? 'will-delete' : 'hovered');
  const g = svgEl('g', { class: classes.join(' ') }, parent);

  if (part.type === 'wire') {
    const A = toPixel(part.a);
    const B = toPixel(part.b);
    svgEl('line', { x1: A.x, y1: A.y, x2: B.x, y2: B.y }, g);
  } else if (part.type === 'ground') {
    groundShapes(toPixel(part.a)).forEach((s) => addSvgShape(g, s));
  } else {
    const geo = geometry(part);
    const br = ghost ? null : state.branchByPart.get(part.id);
    const body = svgEl('g', { transform: `translate(${geo.cx} ${geo.cy}) rotate(${geo.angle})` }, g);
    symbolShapes(part, geo, br).forEach((s) => addSvgShape(body, s));
    symbolTexts(part, geo, !ghost, state.branchByPart).forEach((t) => addSvgText(g, t));
  }
}

function drawHalo(parent, part) {
  const A = toPixel(part.a);
  if (part.type === 'ground') {
    svgEl('circle', { cx: A.x, cy: A.y + 12, r: 24, class: 'halo' }, parent);
  } else if (part.type === 'opamp') {
    const geo = geometry(part);
    const pts = [[0, -50], [OPAMP.lead, -OPAMP.half], [OPAMP.tip, 0], [OPAMP.pin, 0], [OPAMP.tip, 0], [OPAMP.lead, OPAMP.half], [0, 50]]
      .map(([x, y]) => localToWorld(geo, x, y));
    svgEl('polyline', { points: pts.map((p) => `${p.x},${p.y}`).join(' '), class: 'halo' }, parent);
  } else {
    const B = toPixel(part.b);
    svgEl('line', { x1: A.x, y1: A.y, x2: B.x, y2: B.y, class: 'halo' }, parent);
  }
}

function renderParts() {
  const layer = layers.parts;
  layer.replaceChildren();
  els.empty.hidden = state.parts.length > 0;
  const selected = getPart(state.selectedId);
  if (selected) drawHalo(layer, selected);
  for (const part of state.parts) drawPart(layer, part);

  // dots where parts end, so connections are easy to see
  const done = new Set();
  for (const part of state.parts) {
    if (part.type === 'ground') continue;
    for (const p of pinsOf(part)) {
      const key = pointKey(p);
      if (done.has(key)) continue;
      done.add(key);
      const px = toPixel(p);
      svgEl('circle', { cx: px.x, cy: px.y, r: 4, class: 'junction' }, layer);
    }
  }
}

/* ---- conductors that carry current (shared by the animation and the exports) ----
   Each conduit is a straight piece of wire or component lead, oriented in the
   direction the current really flows (P -> Q). */
function conduitsOf(parts, branchByPart, wireFlows, epsilon) {
  const list = [];
  const add = (P, Q, current) => {
    const len = Math.hypot(Q.x - P.x, Q.y - P.y);
    if (len < 4 || current === 0 || Math.abs(current) <= epsilon) return;
    const [s, e] = current > 0 ? [P, Q] : [Q, P];
    list.push({ P: s, Q: e, len, ux: (e.x - s.x) / len, uy: (e.y - s.y) / len, current });
  };
  for (const part of parts) {
    if (part.type === 'wire') {
      add(toPixel(part.a), toPixel(part.b), wireFlows.get(part.id) || 0);
    } else if (part.type !== 'ground' && part.type !== 'voltmeter') {
      const br = branchByPart.get(part.id);
      if (!br) continue;
      const geo = geometry(part);
      if (part.type === 'opamp') {
        // br.current is the current INTO the output pin; the op-amp delivers its negative
        add(localToWorld(geo, OPAMP.tip, 0), geo.C, -br.current);
      } else if (part.type === 'switch' && part.closed) {
        add(geo.A, geo.B, br.current);                                              // a closed switch conducts end to end
      } else {
        const h = bodyHalf(part.type, geo.len);
        add(geo.A, { x: geo.cx - geo.ux * h, y: geo.cy - geo.uy * h }, br.current);     // lead at a
        add({ x: geo.cx + geo.ux * h, y: geo.cy + geo.uy * h }, geo.B, br.current);     // lead at b
      }
    }
  }
  return list;
}

/* --- animation: particles move with real time, so the speed does not depend on the frame rate --- */
const PARTICLE_SPACING = 18;                     // world pixels between particles
const anim = { raf: null, clock: 0, last: 0, items: [] };

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* speed in pixels per second: log scale, so 1 µA and 1 A are both visible */
const speedOf = (current) => clamp(24 + 22 * Math.log10(1 + Math.abs(current) * 1000), 24, 130);

function stopAnimLoop() {
  if (anim.raf !== null) cancelAnimationFrame(anim.raf);
  anim.raf = null;
  anim.items = [];
}

function placeParticles() {
  for (const item of anim.items) {
    const offset = (anim.clock * item.speed) % PARTICLE_SPACING;
    item.circles.forEach((circle, i) => {
      const d = offset + i * PARTICLE_SPACING;
      if (d >= item.len) { circle.setAttribute('opacity', '0'); return; }
      const fade = Math.min(1, d / 7, (item.len - d) / 7);          // fade in and out at the ends
      circle.setAttribute('cx', (item.P.x + item.ux * d).toFixed(2));
      circle.setAttribute('cy', (item.P.y + item.uy * d).toFixed(2));
      circle.setAttribute('opacity', fade.toFixed(2));
    });
  }
}

function animFrame(timestamp) {
  const dt = anim.last ? Math.min(0.05, (timestamp - anim.last) / 1000) : 0;
  anim.last = timestamp;
  anim.clock += dt;
  placeParticles();
  anim.raf = requestAnimationFrame(animFrame);
}

/* the direction arrow drawn in the middle of a conduit, as four points */
function arrowPoints(conduit) {
  const mx = (conduit.P.x + conduit.Q.x) / 2;
  const my = (conduit.P.y + conduit.Q.y) / 2;
  const { ux, uy } = conduit;
  const nx = -uy;
  const ny = ux;
  return [
    [mx + ux * 7, my + uy * 7],                                   // tip
    [mx - ux * 5 + nx * 6, my - uy * 5 + ny * 6],
    [mx - ux * 2, my - uy * 2],                                   // notch
    [mx - ux * 5 - nx * 6, my - uy * 5 - ny * 6],
  ];
}

function drawArrow(layer, conduit) {
  const points = arrowPoints(conduit).map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  svgEl('polygon', { points, class: 'flow-arrow' }, layer);
}

/* Only draws while the simulation is running */
function renderAnim() {
  stopAnimLoop();
  const layer = layers.anim;
  layer.replaceChildren();
  const r = state.result;
  if (!state.running || !r || !r.ok) return;

  const conduits = conduitsOf(state.parts, state.branchByPart, state.wireFlows, r.currentEpsilon);
  for (const c of conduits) if (c.len >= 26) drawArrow(layer, c);           // direction arrows (static)
  anim.items = conduits.map((c) => {
    const count = Math.ceil(c.len / PARTICLE_SPACING) + 1;
    const circles = [];
    for (let i = 0; i < count; i++) circles.push(svgEl('circle', { r: 3.3, cx: -100, cy: -100, opacity: 0, class: 'particle' }, layer));
    return { ...c, circles, speed: speedOf(c.current) };
  });
  anim.clock = 0;
  anim.last = 0;
  placeParticles();
  if (!prefersReducedMotion()) anim.raf = requestAnimationFrame(animFrame);
}

/* --- node voltage badges --- */
function renderBadges() {
  const layer = layers.badges;
  layer.replaceChildren();
  const r = state.result;
  if (!r || !r.ok) return;

  if (state.options.nodeLabels) {
    for (const node of r.nodes) {
      if (node.id === 0 || node.points.length === 0 || node.voltage === null) continue;
      const P = toPixel(node.points[0]);
      const text = `${node.name} = ${formatSI(node.voltage, 'V')}`;
      const width = text.length * 6.8 + 12;
      // below and to the right of the point, so it stays clear of the part labels that sit above horizontal parts
      svgEl('rect', { x: P.x + 8, y: P.y + 10, width, height: 20, rx: 6, class: 'badge-bg' }, layer);
      const t = svgEl('text', { x: P.x + 14, y: P.y + 20, class: 'badge-text', 'text-anchor': 'start' }, layer);
      t.textContent = text;
    }
  }
  if (state.options.showVI) renderViLabels(layer);
}

/* "Live V/I labels": the voltage across and the current through each part, drawn beside it on the side
   opposite to its name (below a horizontal part, left of a vertical one). Values come from the last
   successful simulation, so they are replaced whenever the circuit is solved again. */
function renderViLabels(layer) {
  for (const part of state.parts) {
    if (part.type === 'wire' || part.type === 'ground') continue;
    const br = state.branchByPart.get(part.id);
    if (!br) continue;
    const bits = [];
    if (Number.isFinite(br.voltage)) bits.push(`V = ${formatSI(br.voltage, 'V')}`);
    if (Number.isFinite(br.current)) bits.push(`I = ${formatSI(br.current, 'A')}`);
    if (bits.length === 0) continue;
    const text = bits.join(' · ');
    const geo = geometry(part);
    let x, y, anchor;
    if (part.type === 'opamp') {
      const at = localToWorld(geo, 76, OPAMP.half + 26);
      x = at.x; y = at.y; anchor = 'middle';
    } else if (geo.horizontal) { x = geo.cx; y = geo.cy + 48; anchor = 'middle'; }
    else { x = geo.cx - 42; y = geo.cy; anchor = 'end'; }
    const width = text.length * 6.1 + 12;
    const left = anchor === 'middle' ? x - width / 2 : x - width + 6;
    svgEl('rect', { x: left, y: y - 10, width, height: 20, rx: 6, class: 'vi-bg' }, layer);
    const t = svgEl('text', { x: left + 6, y: y + 0.5, class: 'vi-text', 'text-anchor': 'start' }, layer);
    t.textContent = text;
  }
}

function renderOverlay() {
  const layer = layers.overlay;
  layer.replaceChildren();
  const placing = state.tool !== 'select' && state.tool !== 'delete';
  if (!placing || !state.hover) return;

  const hp = toPixel(state.hover);
  svgEl('circle', { cx: hp.x, cy: hp.y, r: 8, class: 'hover-ring' }, layer);

  if (state.tool === 'ground') {
    const g = svgEl('g', { class: 'part ground ghost' }, layer);
    groundShapes(hp).forEach((s) => addSvgShape(g, s));
    return;
  }
  if (state.tool === 'opamp') {                                    // one click places it: show where its pins would go
    drawPart(layer, { type: 'opamp', ...defaultProps('opamp'), ...opampPins(state.hover, 0), name: '' }, true);
    return;
  }
  if (state.start) {
    const sp = toPixel(state.start);
    svgEl('circle', { cx: sp.x, cy: sp.y, r: 5, class: 'start-dot' }, layer);
    if (!samePoint(state.start, state.hover)) {
      if (isAligned(state.start, state.hover)) {
        const temp = { type: state.tool, a: state.start, b: state.hover, ...defaultProps(state.tool), name: '' };
        if (state.tool === 'wire') svgEl('line', { x1: sp.x, y1: sp.y, x2: hp.x, y2: hp.y, class: 'ghost-line' }, layer);
        else drawPart(layer, temp, true);
      } else {
        svgEl('line', { x1: sp.x, y1: sp.y, x2: hp.x, y2: hp.y, class: 'ghost-line invalid' }, layer);
      }
    }
  }
}

function renderAll() {
  renderParts();
  renderAnim();
  renderBadges();
  renderOverlay();
}


/* ==========================================================
   6. PANELS: properties, results, tabs, menus
   ========================================================== */
const TOOL_HINTS = {
  select: 'Click a component to select and edit it. Drag it to move it. Drag empty space to pan. Double-click a switch to toggle it.',
  vsource: 'Voltage source: click the + terminal, then the − terminal. Esc cancels.',
  isource: 'Current source: click where the current starts, then where the arrow points. Esc cancels.',
  resistor: 'Resistor: click one end, then the other end (same row or column). Esc cancels.',
  switch: 'Switch: click one end, then the other end. New switches are closed; double-click one (or press T) to open it.',
  lamp: 'Lamp: click one end, then the other end. Its brightness follows the power it dissipates.',
  diode: 'Diode: click the anode (the flat side of the triangle points away from it), then the cathode.',
  opamp: 'Op-amp: click once. The − input is the upper pin, the + input the lower pin, the output points right. Shift+R rotates, F swaps the inputs.',
  wire: 'Wire: click the start, then each corner. Click the same point twice or press Esc to finish.',
  ground: 'Ground: click a grid point to place the 0 V reference.',
  voltmeter: 'Voltmeter: click the + point, then the − point. It measures the voltage between them.',
  ammeter: 'Ammeter: place it in series, or on top of a wire to replace it. First click is the + terminal.',
  delete: 'Delete: click a part to remove it.',
};
const EMPTY_HINT = 'The workspace is empty. Pick a component on the left, or load one of the Test circuits (top right).';

function setHint(text, isError = false) {
  els.hint.textContent = text;
  els.hint.classList.toggle('error', isError);
}

let toastTimer = null;
function notify(text, isError = false) {
  els.toast.textContent = text;
  els.toast.classList.toggle('error', isError);
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 4500);
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => {
    const active = t.dataset.tab === name;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
}

function updateHistoryButtons() {
  if (!els.undoBtn) return;
  els.undoBtn.disabled = state.undo.length === 0;
  els.redoBtn.disabled = state.redo.length === 0;
}

/* --- Properties tab --- */
function resultRowsFor(part, br) {
  const f = formatSI;
  switch (part.type) {
    case 'voltmeter': return [['Reading', f(br.voltage, 'V')]];
    case 'ammeter': return [['Reading', f(br.current, 'A')]];
    case 'switch': return [['State', br.closed ? 'Closed' : 'Open'], ['Voltage', f(br.voltage, 'V')], ['Current', f(br.current, 'A')]];
    case 'lamp': return [
      ['Voltage', f(br.voltage, 'V')], ['Current', f(br.current, 'A')], ['Power', f(br.power, 'W')],
      ['Brightness', `${Math.round(br.brightness * 100)}% of rated${br.brightness > 1.0000001 ? ' (overloaded)' : ''}`],
    ];
    case 'diode': return [
      ['State', br.state === 'on' ? 'Conducting' : 'Blocking'], ['Voltage', f(br.voltage, 'V')],
      ['Current', f(br.current, 'A')], ['Power', f(br.power, 'W')],
    ];
    case 'opamp': return [
      ['Output voltage', f(br.voltage, 'V')], ['V(+) − V(−)', f(br.vin, 'V')],
      ['Output current', f(-br.current, 'A')], ['Mode', { lin: 'Linear', hi: 'Saturated high', lo: 'Saturated low' }[br.mode]],
      ['Power', f(br.power, 'W')],
    ];
    default: {
      const rows = [];
      if (part.type === 'resistor') rows.push(['Resistance', f(part.value, 'Ω')]);
      rows.push(['Voltage', f(br.voltage, 'V')], ['Current', f(br.current, 'A')], ['Power', f(br.power, 'W')]);
      return rows;
    }
  }
}

function renderProps() {
  const box = els.props;
  const part = getPart(state.selectedId);
  if (!part) {
    box.innerHTML = `<p class="muted">Nothing selected.</p>
      <p class="muted">Choose <strong>Select</strong> and click a component to edit its name, value, polarity or direction. Drag a component to move it.</p>`;
    return;
  }

  let html = `<h3 class="prop-title">${escapeHtml(part.name || TYPE_LABEL[part.type])}
    <span class="prop-type">${TYPE_LABEL[part.type]}</span></h3>`;
  if (part.name !== undefined) {
    html += `<label class="field">Name
      <input id="prop-name" value="${escapeHtml(part.name)}" maxlength="12" autocomplete="off" spellcheck="false"></label>`;
  }
  for (const def of PROPS[part.type] || []) {
    html += `<label class="field">${def.label} (${def.q})
      <input class="prop-number" data-key="${def.key}" value="${escapeHtml(formatEdit(part[def.key], def.q))}" autocomplete="off" spellcheck="false">
      <small>For example ${def.example}</small></label>`;
  }
  if (part.type === 'switch') {
    html += `<div class="field">State
      <div class="segmented" role="group" aria-label="Switch state">
        <button class="${part.closed ? '' : 'active'}" data-action="switch-open" aria-pressed="${!part.closed}">Open</button>
        <button class="${part.closed ? 'active' : ''}" data-action="switch-close" aria-pressed="${part.closed}">Closed</button>
      </div><small>Double-click the switch on the grid, or press T, to toggle it.</small></div>`;
  }
  html += '<p class="form-error" id="prop-error" role="alert"></p>';

  html += '<div class="button-row">';
  if (part.type !== 'ground') html += '<button class="btn" data-action="rotate" title="Rotate 90° (Shift+R)">Rotate</button>';
  if (part.type in FLIP_LABEL) html += `<button class="btn" data-action="flip" title="F">${FLIP_LABEL[part.type]}</button>`;
  html += '<button class="btn danger" data-action="delete" title="Delete">Delete</button></div>';

  // results for the selected part
  const r = state.result;
  if (r && r.ok) {
    const br = state.branchByPart.get(part.id);
    if (br) {
      const rows = resultRowsFor(part, br);
      html += `<h3>Result</h3><dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
    } else if (part.type === 'wire') {
      html += `<h3>Result</h3><dl class="kv"><dt>Current a → b</dt><dd>${formatSI(state.wireFlows.get(part.id) || 0, 'A')}</dd></dl>`;
    }
  }
  box.innerHTML = html;
}

function setPropError(message) {
  const el = $('prop-error');
  if (el) el.textContent = message;
}

function commitName(text) {
  const part = getPart(state.selectedId);
  const name = text.trim();
  if (!part || name === part.name) return;
  if (!NAME_PATTERN.test(name)) { setPropError('Use 1 to 12 characters, without spaces or the symbols < > & " \'.'); return; }
  if (isNameTaken(name, part.id)) { setPropError(`The name "${name}" is already used by another part.`); return; }
  pushHistory();
  part.name = name;
  afterEdit();
}

function commitProp(key, text) {
  const part = getPart(state.selectedId);
  if (!part) return;
  const value = parseValue(text);
  if (Number.isNaN(value)) { setPropError('Enter a number such as 12, 4.7k, 10m or 2.2u.'); return; }
  const problem = propError(part.type, { ...part, [key]: value });
  if (problem) { setPropError(problem); return; }
  if (value === part[key]) { setPropError(''); return; }
  pushHistory();
  part[key] = value;
  afterEdit();
}

function setSwitch(id, closed) {
  const part = getPart(id);
  if (!part || part.type !== 'switch' || part.closed === closed) return;
  const wasRunning = state.running;
  pushHistory();
  part.closed = closed;
  afterEdit();
  if (wasRunning && !state.options.autoSolve) runSolver(false);     // a running circuit is solved again, so the values beside the parts stay current
}

/* --- result descriptions --- */
function describeFlow(b, nodes) {
  if (b.current === 0) return 'no current';
  if (b.type === 'opamp') {                                    // the branch runs output -> GND; the op-amp delivers the negative of it
    return b.current < 0 ? `delivered into ${nodes[b.a].name}` : `sunk from ${nodes[b.a].name}`;
  }
  return b.current > 0 ? `${nodes[b.a].name} → ${nodes[b.b].name}` : `${nodes[b.b].name} → ${nodes[b.a].name}`;
}

function deviceState(b) {
  const f = formatSI;
  switch (b.type) {
    case 'switch': return b.closed ? 'Closed: ideal short, 0 V across it' : `Open: no current, ${f(b.voltage, 'V')} across it`;
    case 'lamp': return `${Math.round(b.brightness * 100)}% of rated power (${f(b.power, 'W')} of ${f(b.rating, 'W')})${b.brightness > 1.0000001 ? ', overloaded' : ''}`;
    case 'diode':
      if (b.state === 'bypassed') return 'Bypassed by a wire';
      return b.state === 'on' ? `Conducting: ${f(b.vf, 'V')} drop, ${f(b.current, 'A')}` : `Blocking: ${f(b.voltage, 'V')} across it, no current`;
    case 'opamp': return b.mode === 'lin'
      ? `Linear: output ${f(b.voltage, 'V')}, V(+) − V(−) = 0`
      : `Saturated ${b.mode === 'hi' ? 'high' : 'low'}: output limited to ${f(b.voltage, 'V')}, V(+) − V(−) = ${f(b.vin, 'V')}`;
    default: return '';
  }
}

const residualText = (value, unit) => (Math.abs(value) < 1e-15 ? formatSI(0, unit) : formatSI(value, unit));
const signedText = (value, unit) => `${value >= 0 ? '+' : ''}${formatSI(value, unit)}`;

/* --- content blocks: one description of the results, shown on screen and written to reports ---
   { t:'section', title, key, open, children }  { t:'h', text }  { t:'p', text }
   { t:'banner', kind:'error'|'warn'|'ok'|'info', text }  { t:'kv', rows:[[k,v]] }
   { t:'table', head, rows, align }  { t:'mono', lines }  { t:'graphs', items, cols } */
function resultBlocks(r) {
  if (!r.ok) return [{ t: 'banner', kind: 'error', text: `This circuit cannot be solved. ${r.error}` }];
  const circuit = r.branches.filter((b) => CIRCUIT_TYPES.includes(b.type));
  const meters = r.branches.filter((b) => b.type === 'voltmeter' || b.type === 'ammeter');
  const states = r.branches.filter((b) => ['switch', 'lamp', 'diode', 'opamp'].includes(b.type));
  const blocks = [];
  if (r.warnings.length > 0) blocks.push({ t: 'banner', kind: 'warn', text: r.warnings.map(tokenText).join(' ') });
  const whyNoReq = r.sourceCurrent === null ? 'n/a (needs exactly one source)'
    : r.branches.some((b) => b.type === 'diode' || b.type === 'opamp') ? 'n/a (circuit has a diode or op-amp)' : 'n/a';
  blocks.push({
    t: 'section', title: 'Summary', key: 'summary', open: true, children: [{
      t: 'kv', rows: [
        ['Equivalent resistance', r.equivalentResistance === null ? whyNoReq : formatSI(r.equivalentResistance, 'Ω')],
        ['Source current', r.sourceCurrent === null ? 'n/a (needs exactly one source)' : formatSI(r.sourceCurrent, 'A')],
        ['Power supplied', formatSI(r.powerSupplied, 'W')],
        ['Power absorbed', formatSI(r.powerAbsorbed, 'W')],
      ],
    }],
  });
  blocks.push({
    t: 'section', title: 'Node voltages (relative to GND)', key: 'nodes', open: true, children: [{
      t: 'table', head: ['Node', 'Voltage'], align: ['l', 'r'],
      rows: r.nodes.filter((n) => n.solved).map((n) => [n.name, formatSI(n.voltage, 'V')]),
    }],
  });
  blocks.push({
    t: 'section', title: 'Components', key: 'components', open: true, children: [
      {
        t: 'table', head: ['Part', 'Resistance', 'Voltage', 'Current', 'Power'], align: ['l', 'r', 'r', 'r', 'r'],
        rows: circuit.map((b) => [b.name, b.type === 'resistor' || b.type === 'lamp' ? formatSI(b.value, 'Ω') : '—', formatSI(b.voltage, 'V'), formatSI(b.current, 'A'),
          { text: formatSI(b.power, 'W'), cls: b.power < 0 ? 'supply' : '' }]),
      },
      { t: 'p', text: 'Voltage = V(a) − V(b), current flows through the part from a to b. Power: positive = absorbed, negative = supplied. For an op-amp the voltage is its output relative to GND and a negative current means it delivers current (from its supply rails).' },
    ],
  });
  if (states.length > 0) {
    blocks.push({
      t: 'section', title: 'Device states', key: 'states', open: true, children: [{
        t: 'table', head: ['Part', 'Type', 'State'], align: ['l', 'l', 'l'],
        rows: states.map((b) => [b.name, TYPE_LABEL[b.type], { text: deviceState(b), cls: 'wrap' }]),
      }],
    });
  }
  blocks.push({
    t: 'section', title: 'Branch currents', key: 'branches', open: true, children: [{
      t: 'table', head: ['Part', 'Current', 'Flows through the part'], align: ['l', 'r', 'l'],
      rows: circuit.map((b) => [b.name, formatSI(Math.abs(b.current), 'A'), describeFlow(b, r.nodes)]),
    }],
  });
  if (meters.length > 0) {
    blocks.push({
      t: 'section', title: 'Meters', key: 'meters', open: true, children: [{
        t: 'table', head: ['Meter', 'Reading'], align: ['l', 'r'],
        rows: meters.map((b) => [b.name, b.type === 'voltmeter' ? formatSI(b.voltage, 'V') : formatSI(b.current, 'A')]),
      }],
    });
  }
  return blocks;
}

function analysisBlocks(a, r) {
  const blocks = [];
  const fm = formatSI;

  const vi = a.vi.slice(0, 12);
  blocks.push({
    t: 'section', title: 'V–I characteristics', key: 'vi', open: true, children: [
      { t: 'p', text: 'Each graph is the law of one component with this circuit\'s operating point marked. A resistor or lamp is a straight line through the origin, an ideal voltage source a vertical line and an ideal current source a horizontal line. A closed switch is a vertical line at 0 V, an open switch a horizontal line at 0 A, and the diode blocks until V reaches Vf. The op-amp is not a two-terminal part, so its graph shows output voltage against V(+) − V(−). V = V(a) − V(b) and I flows through the part from a to b, so a source that delivers power has a negative current.' },
      { t: 'graphs', items: vi, cols: 2 },
      ...(a.vi.length > 12 ? [{ t: 'p', text: `Showing the first 12 of ${a.vi.length} components.` }] : []),
    ],
  });

  const pw = a.power;
  blocks.push({
    t: 'section', title: 'Power analysis', key: 'power', open: true, children: [
      {
        t: 'kv', rows: [
          ['Total power supplied', fm(pw.supplied, 'W')],
          ['Total power absorbed', fm(pw.absorbed, 'W')],
          ['Balance (supplied − absorbed)', residualText(pw.imbalance, 'W')],
          ['Dissipated in resistors and lamps', fm(pw.resistive, 'W')],
          ['Dissipated in diodes (Vf drop)', fm(pw.diodes, 'W')],
          ['Absorbed by sources (charging)', fm(pw.charging, 'W')],
          ['Efficiency (resistors and lamps ÷ supplied)', pw.efficiency === null ? 'n/a' : percentText(pw.efficiency)],
        ],
      },
      { t: 'banner', kind: pw.balanced ? 'ok' : 'error', text: pw.balanced ? 'Power balance verified: the power supplied equals the power absorbed.' : 'The power does not balance.' },
      {
        t: 'table', head: ['Part', 'Role', 'Power', 'Share'], align: ['l', 'l', 'r', 'r'],
        rows: pw.rows.map((row) => [row.name, row.role, { text: fm(row.power, 'W'), cls: row.power < 0 ? 'supply' : '' }, row.role === 'idle' ? '—' : percentText(row.share)]),
      },
      { t: 'p', text: 'Share = the part\'s percentage of the total power supplied (sources) or absorbed (everything else). An op-amp\'s output power is drawn from its supply rails, which are not drawn, and is counted as supplied power.' },
      { t: 'graphs', items: [{ kind: 'power', rows: pw.rows, w: 340, h: 44 + pw.rows.length * 24 }], cols: 1 },
    ],
  });

  blocks.push({
    t: 'section', title: `KCL verification: ${a.kcl.pass ? 'every node balances' : 'MISMATCH'}`, key: 'kcl', open: false, children: [
      { t: 'p', text: 'Kirchhoff\'s current law: the currents leaving a node add up to zero. A current into a part counts as leaving the node.' },
      {
        t: 'table', head: ['Node', 'Currents leaving the node', 'Sum', 'Check'], align: ['l', 'l', 'r', 'l'],
        rows: a.kcl.rows.map((row) => [row.name, { text: row.terms.map((t) => `${t.name} ${fm(t.current, 'A')}`).join(',  '), cls: 'wrap' },
          residualText(row.sum, 'A'), { text: row.pass ? '✓ pass' : '✗ fail', cls: row.pass ? 'pass' : 'fail' }]),
      },
    ],
  });

  const loops = a.kvl.loops.slice(0, 12);
  blocks.push({
    t: 'section', title: `KVL verification: ${a.kvl.count === 0 ? 'no loops' : a.kvl.pass ? 'every loop sums to zero' : 'MISMATCH'}`, key: 'kvl', open: false, children: [
      { t: 'p', text: 'Kirchhoff\'s voltage law: the voltage drops around a closed loop add up to zero. Each part uses its own law where it has one (R × I for a resistor or lamp, E for a voltage source, Vf for a conducting diode, 0 V for a closed switch), so this checks the currents independently of the node voltages.' },
      a.kvl.count === 0
        ? { t: 'p', text: 'This circuit has no closed loop with more than one path, so there is nothing to check.' }
        : {
          t: 'table', head: ['Loop', 'Voltage drops around the loop', 'Sum', 'Check'], align: ['l', 'l', 'r', 'l'],
          rows: loops.map((l, i) => [`${i + 1}`, { text: l.items.map((x) => `${x.name} ${signedText(x.drop, 'V')}`).join('  ·  '), cls: 'wrap' },
            residualText(l.sum, 'V'), { text: l.pass ? '✓ pass' : '✗ fail', cls: l.pass ? 'pass' : 'fail' }]),
        },
      ...(a.kvl.count > 12 ? [{ t: 'p', text: `Showing the first 12 of ${a.kvl.count} independent loops.` }] : []),
    ],
  });

  const stepBlocks = [{ t: 'p', text: 'How the solver found the answer, using the numbers of this circuit.' }];
  a.steps.forEach((s, i) => {
    stepBlocks.push({ t: 'h', text: `Step ${i + 1}: ${s.title}` });
    s.text.forEach((text) => stepBlocks.push({ t: 'p', text }));
    if (s.mono.length > 0) stepBlocks.push({ t: 'mono', lines: s.mono });
  });
  blocks.push({ t: 'section', title: 'Nodal analysis, step by step', key: 'steps', open: false, children: stepBlocks });
  return blocks;
}

function blocksToHtml(blocks, graphs) {
  const cell = (c) => (typeof c === 'object' && c !== null ? c : { text: String(c) });
  return blocks.map((b) => {
    switch (b.t) {
      case 'section':
        return `<details class="section" data-key="${escapeHtml(b.key || '')}"${b.open ? ' open' : ''}><summary>${escapeHtml(b.title)}</summary><div class="section-body">${blocksToHtml(b.children, graphs)}</div></details>`;
      case 'h': return `<h4>${escapeHtml(b.text)}</h4>`;
      case 'p': return `<p class="para">${escapeHtml(b.text)}</p>`;
      case 'banner': return `<div class="${{ error: 'error-box', warn: 'warning-box', ok: 'ok-box', info: 'info-box' }[b.kind]}">${escapeHtml(b.text)}</div>`;
      case 'kv': return `<dl class="kv">${b.rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>`;
      case 'mono': return b.lines.length ? `<pre class="mono">${escapeHtml(b.lines.join('\n'))}</pre>` : '';
      case 'table': {
        const num = (i) => (b.align && b.align[i] === 'r' ? ' class="num"' : '');
        const head = b.head.map((h, i) => `<th${num(i)}>${escapeHtml(h)}</th>`).join('');
        const rows = b.rows.map((row) => `<tr>${row.map((raw, i) => {
          const c = cell(raw);
          const cls = [b.align && b.align[i] === 'r' ? 'num' : '', c.cls || ''].filter(Boolean).join(' ');
          return `<td${cls ? ` class="${cls}"` : ''}>${escapeHtml(c.text)}</td>`;
        }).join('')}</tr>`).join('');
        return `<div class="table-wrap"><table><tr>${head}</tr>${rows}</table></div>`;
      }
      case 'graphs':
        return `<div class="graph-grid">${b.items.map((spec) => {
          graphs.push(spec);
          return `<canvas class="graph" data-graph="${graphs.length - 1}" width="${spec.w}" height="${spec.h}" role="img" aria-label="${escapeHtml(spec.kind === 'power' ? 'Power by component' : `V-I graph of ${spec.name}`)}"></canvas>`;
        }).join('')}</div>`;
      default: return '';
    }
  }).join('');
}

/* Puts blocks into a panel, keeping the sections the user opened or closed */
function renderBlocksInto(box, blocks, before = '') {
  const wasOpen = new Map([...box.querySelectorAll('details.section')].map((d) => [d.dataset.key, d.open]));
  const graphs = [];
  box.innerHTML = before + blocksToHtml(blocks, graphs);
  box.querySelectorAll('details.section').forEach((d) => { if (wasOpen.has(d.dataset.key)) d.open = wasOpen.get(d.dataset.key); });

  const C = themeColors();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  box.querySelectorAll('canvas.graph').forEach((canvas) => {
    const spec = graphs[Number(canvas.dataset.graph)];
    canvas.width = Math.round(spec.w * dpr);
    canvas.height = Math.round(spec.h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawGraph(ctx, spec, spec.w, spec.h, C);
  });
}

/* --- Results tab --- */
function renderResults() {
  const r = state.result;
  let before = '';
  if (state.testInfo) {
    before = `<div class="info-box"><strong>Test circuit: ${escapeHtml(state.testInfo.title)}</strong>
      <br>Hand calculation: ${escapeHtml(tokenText(state.testInfo.expected))}</div>`;
  }
  if (!r) {
    els.results.innerHTML = `${before}<p class="muted">${state.parts.length === 0
      ? 'The workspace is empty. Build a circuit or load a test circuit, then press <strong>Run</strong>.'
      : 'Press <strong>Run</strong> to solve the circuit.'}</p>`;
    return;
  }
  renderBlocksInto(els.results, resultBlocks(r), before);
}

/* --- Analysis tab --- */
function renderAnalysis() {
  const box = els.analysis;
  if (!box) return;
  const r = state.result;
  if (!r) {
    box.innerHTML = '<p class="muted">Press <strong>Run</strong> to solve the circuit. This tab then shows V–I graphs, power analysis, KCL and KVL checks and the step-by-step nodal analysis.</p>';
    return;
  }
  if (!r.ok) {
    box.innerHTML = `<div class="error-box"><strong>This circuit cannot be solved</strong><br>${escapeHtml(r.error)}</div>`;
    return;
  }
  renderBlocksInto(box, analysisBlocks(analyzeCircuit(r), r));
}

/* --- graphs (drawn on a canvas, so the screen and the exports share one implementation) --- */
function niceCeil(x) {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const exp = Math.floor(Math.log10(x));
  const f = x / Math.pow(10, exp);
  return (f <= 1.0000001 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * Math.pow(10, exp);
}

/* The curve of one component in graph coordinates. xmax / ymax are the half-ranges of the axes;
   segs are polylines of [x, y] points; pt is the operating point. */
function viModel(spec) {
  const V = spec.voltage;
  const I = spec.current;
  const aV = Math.abs(V) || 0;
  const aI = Math.abs(I) || 0;
  const base = { xq: 'V', yq: 'A', xlab: 'V', ylab: 'I', pt: [V, I] };
  switch (spec.type) {
    case 'resistor':
    case 'lamp': {
      const xmax = niceCeil(aV * 1.3 || 1);
      const ymax = xmax / spec.value;
      return { ...base, xmax, ymax, segs: [[[-xmax, -ymax], [xmax, ymax]]], law: `I = V / ${formatSI(spec.value, 'Ω')}` };
    }
    case 'vsource': {
      const ymax = niceCeil(aI * 1.5 || 1e-3);
      return { ...base, xmax: niceCeil(Math.abs(spec.value) * 1.3 || 1), ymax, segs: [[[spec.value, -ymax], [spec.value, ymax]]], law: `V = ${formatSI(spec.value, 'V')} for any current` };
    }
    case 'isource': {
      const xmax = niceCeil(aV * 1.3 || 1);
      return { ...base, xmax, ymax: niceCeil(Math.abs(spec.value) * 1.5 || 1e-3), segs: [[[-xmax, spec.value], [xmax, spec.value]]], law: `I = ${formatSI(spec.value, 'A')} for any voltage` };
    }
    case 'diode': {
      const xmax = niceCeil(Math.max(aV, spec.vf) * 1.3 || 1);
      const ymax = niceCeil(aI * 1.5 || 1e-3);
      return { ...base, xmax, ymax, segs: [[[-xmax, 0], [spec.vf, 0], [spec.vf, ymax]]], law: `blocks below Vf = ${formatSI(spec.vf, 'V')}, V = Vf when conducting` };
    }
    case 'switch': {
      const xmax = niceCeil(aV * 1.3 || 1);
      const ymax = niceCeil(aI * 1.5 || 1e-3);
      return {
        ...base, xmax, ymax,
        segs: [spec.closed ? [[0, -ymax], [0, ymax]] : [[-xmax, 0], [xmax, 0]]],
        law: spec.closed ? 'closed: V = 0 for any current' : 'open: I = 0 for any voltage',
      };
    }
    default: {                                                  // op-amp: output voltage against V(+) - V(-)
      const xmax = niceCeil(Math.abs(spec.vin || 0) * 1.5 || 1);
      const ymax = niceCeil(Math.max(Math.abs(spec.vmax), Math.abs(spec.vmin), aV) * 1.2 || 1);
      return {
        xq: 'V', yq: 'V', xlab: 'V(+)−V(−)', ylab: 'Vout', pt: [spec.vin, V], xmax, ymax,
        segs: [[[-xmax, spec.vmin], [0, spec.vmin], [0, spec.vmax], [xmax, spec.vmax]]],
        law: `ideal, output limited to ${formatSI(spec.vmin, 'V')} … ${formatSI(spec.vmax, 'V')}`,
      };
    }
  }
}

/* V-I characteristic of one component with its operating point */
function drawViGraph(ctx, spec, w, h, C) {
  const m = { l: 62, r: 16, t: 40, b: 28 };
  const pw = w - m.l - m.r;
  const ph = h - m.t - m.b;
  const model = viModel(spec);
  const { xmax, ymax } = model;
  const X = (v) => m.l + ((v + xmax) / (2 * xmax)) * pw;
  const Y = (i) => m.t + ((ymax - i) / (2 * ymax)) * ph;

  ctx.save();
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = C.border;
  ctx.lineWidth = 1;
  for (const f of [-1, -0.5, 0.5, 1]) {
    ctx.beginPath(); ctx.moveTo(X(f * xmax), m.t); ctx.lineTo(X(f * xmax), m.t + ph); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(m.l, Y(f * ymax)); ctx.lineTo(m.l + pw, Y(f * ymax)); ctx.stroke();
  }
  ctx.strokeStyle = C.muted;
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(X(0), m.t); ctx.lineTo(X(0), m.t + ph); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(m.l, Y(0)); ctx.lineTo(m.l + pw, Y(0)); ctx.stroke();

  ctx.fillStyle = C.muted;
  ctx.font = `10px ${FONT.sans}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (const f of [-1, -0.5, 0.5, 1]) ctx.fillText(formatSI(f * xmax, model.xq), X(f * xmax), h - m.b + 13);
  ctx.textAlign = 'right';
  for (const f of [-1, -0.5, 0.5, 1]) ctx.fillText(formatSI(f * ymax, model.yq), m.l - 5, Y(f * ymax));
  ctx.textAlign = 'left';
  ctx.font = `600 11px ${FONT.sans}`;
  ctx.fillText(model.ylab, X(0) + 6, m.t + 8);
  ctx.textAlign = 'right';
  ctx.fillText(model.xlab, m.l + pw - 4, Y(0) - 9);

  ctx.textAlign = 'left';
  ctx.fillStyle = C.text;
  ctx.font = `600 12px ${FONT.sans}`;
  ctx.fillText(`${spec.name} · ${spec.type === 'opamp' ? 'Op-amp transfer curve' : TYPE_LABEL[spec.type]}`, 8, 12);
  ctx.fillStyle = C.muted;
  ctx.font = `11px ${FONT.sans}`;
  ctx.fillText(model.law, 8, 28);

  ctx.save();                                           // the characteristic
  ctx.beginPath(); ctx.rect(m.l, m.t, pw, ph); ctx.clip();
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  for (const seg of model.segs) {
    ctx.beginPath();
    seg.forEach(([sx, sy], i) => (i === 0 ? ctx.moveTo(X(sx), Y(sy)) : ctx.lineTo(X(sx), Y(sy))));
    ctx.stroke();
  }
  ctx.restore();

  const [ptx, pty] = model.pt;
  if (Number.isFinite(ptx) && Number.isFinite(pty)) {
    const px = X(ptx);                                  // operating point
    const py = Y(pty);
    ctx.fillStyle = C.flow;
    ctx.strokeStyle = C.bg;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const text = `(${formatSI(ptx, model.xq)}, ${formatSI(pty, model.yq)})`;
    ctx.font = `600 11px ${FONT.sans}`;
    const tw = ctx.measureText(text).width;
    const rightSide = px + 9 + tw <= w - 4;
    ctx.textAlign = rightSide ? 'left' : 'right';
    const tx = rightSide ? px + 9 : px - 9;
    const ty = py - 11 < m.t + 6 ? py + 13 : py - 11;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = C.bg;
    ctx.strokeText(text, tx, ty);                          // halo, so the text stays readable over the curve
    ctx.fillStyle = C.text;
    ctx.fillText(text, tx, ty);
  }
  ctx.restore();
}

/* Power of every component as horizontal bars: supplied to the left, absorbed to the right */
function drawPowerGraph(ctx, spec, w, h, C) {
  const rows = spec.rows;
  const x0 = 58;
  const x1 = w - 12;
  const cx = (x0 + x1) / 2;
  const maxAbs = Math.max(1e-18, ...rows.map((r) => Math.abs(r.power)));
  ctx.save();
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = C.text;
  ctx.font = `600 12px ${FONT.sans}`;
  ctx.fillText('Power by component', 8, 13);
  ctx.textAlign = 'right';
  ctx.fillStyle = C.muted;
  ctx.font = `10px ${FONT.sans}`;
  ctx.fillText('◀ supplied      absorbed ▶', w - 8, 13);
  ctx.strokeStyle = C.muted;
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx, 28); ctx.lineTo(cx, h - 6); ctx.stroke();
  rows.forEach((r, i) => {
    const y = 34 + i * 24;
    const len = (Math.abs(r.power) / maxAbs) * ((x1 - x0) / 2) * 0.62;
    ctx.fillStyle = C.text;
    ctx.font = `600 11px ${FONT.sans}`;
    ctx.textAlign = 'left';
    ctx.fillText(r.name, 8, y + 8);
    ctx.fillStyle = r.power < 0 ? C.run : C.accent;
    if (r.power < 0) ctx.fillRect(cx - len, y, len, 16); else ctx.fillRect(cx, y, len, 16);
    ctx.fillStyle = C.muted;
    ctx.font = `10px ${FONT.sans}`;
    if (r.power < 0) { ctx.textAlign = 'right'; ctx.fillText(formatSI(r.power, 'W'), cx - len - 4, y + 8); }
    else { ctx.textAlign = 'left'; ctx.fillText(formatSI(r.power, 'W'), cx + len + 4, y + 8); }
  });
  ctx.restore();
}

function drawGraph(ctx, spec, w, h, C) {
  if (spec.kind === 'power') drawPowerGraph(ctx, spec, w, h, C);
  else drawViGraph(ctx, spec, w, h, C);
}

/* colours of the active theme, read from the CSS variables */
function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const get = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
  return {
    bg: get('--panel', EXPORT_COLORS.bg), text: get('--text', EXPORT_COLORS.text),
    muted: get('--muted', EXPORT_COLORS.muted), border: get('--border', EXPORT_COLORS.border),
    accent: get('--accent', EXPORT_COLORS.accent), flow: get('--flow', EXPORT_COLORS.flow),
    run: get('--run', EXPORT_COLORS.run), danger: get('--danger', EXPORT_COLORS.danger),
  };
}

/* --- themes --- */
const THEMES = [
  { id: 'graphite', label: 'Graphite' }, { id: 'light', label: 'Light' }, { id: 'midnight', label: 'Midnight' },
];

function applyTheme(theme) {
  if (!THEMES.some((t) => t.id === theme)) theme = 'graphite';
  document.documentElement.dataset.theme = theme;
  if (els.themeSelect) els.themeSelect.value = theme;
  try { localStorage.setItem('dcsim-theme', theme); } catch (e) { /* storage blocked: ignore */ }
  renderAnalysis();                                    // graphs use the theme colours
  renderResults();
}

function initialTheme() {
  let saved = '';
  try { saved = localStorage.getItem('dcsim-theme') || ''; } catch (e) { saved = ''; }
  if (THEMES.some((t) => t.id === saved)) return saved;         // an unknown or removed theme falls back to the default
  return 'graphite';
}

/* --- display units --- */
function loadUnitPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem('dcsim-units') || '{}');
    for (const base of Object.keys(UNIT_CHOICES)) setUnitPref(base, saved[base]);
  } catch (e) { /* storage blocked or damaged: keep Auto */ }
}

function buildUnitSettings() {
  els.unitGrid.innerHTML = Object.keys(UNIT_CHOICES).map((base) => `
    <label class="field">${UNIT_QUANTITY[base]}
      <select data-unit="${base}" aria-label="${UNIT_QUANTITY[base]} unit">
        <option value="auto">Auto</option>
        ${UNIT_CHOICES[base].map((u) => `<option value="${u}">${u}</option>`).join('')}
      </select></label>`).join('');
  els.unitGrid.querySelectorAll('select').forEach((sel) => {
    sel.value = unitPrefs[sel.dataset.unit];
    sel.addEventListener('change', () => {
      setUnitPref(sel.dataset.unit, sel.value);
      try { localStorage.setItem('dcsim-units', JSON.stringify(unitPrefs)); } catch (e) { /* ignore */ }
      refreshDisplay();
    });
  });
}

/* Everything that writes numbers. Only the text changes; the solver results are untouched. */
function refreshDisplay() {
  renderParts();
  renderBadges();
  renderProps();
  renderResults();
  renderAnalysis();
  if (!els.testsMenu.hidden) buildTestsMenu();
}

/* --- Run / Stop --- */
function updateRunButtons() {
  if (!els.stopBtn) return;
  els.stopBtn.disabled = !state.running;
}

function stopSimulation() {
  if (!state.running) return;
  state.running = false;
  renderAnim();
  updateRunButtons();
  setHint('Stopped. The results are kept. Press Run to start the animation again.');
}

/* --- Test circuits menu --- */
function buildTestsMenu() {
  els.testsMenu.innerHTML = TEST_CIRCUITS.map((t, i) => `
    <button class="menu-item" data-index="${i}">
      <strong>${i + 1}. ${escapeHtml(t.title)}</strong>
      <span>${escapeHtml(t.description)}</span>
      <span class="expected">Expected: ${escapeHtml(tokenText(t.expected))}</span>
    </button>`).join('');
}

function setTestsMenu(open) {
  if (open) buildTestsMenu();
  els.testsMenu.hidden = !open;
  els.testsBtn.setAttribute('aria-expanded', String(open));
}

function loadTestCircuit(index) {
  const test = TEST_CIRCUITS[index];
  if (!test) return;
  pushHistory();
  replaceCircuit(test.parts.map(specFromArray));
  fitView();
  state.testInfo = { title: test.title, expected: test.expected };
  runSolver(true);
  setHint(`Loaded test circuit ${index + 1}: ${test.title}. Compare the Results tab with your own calculation.`);
}


/* ==========================================================
   7. ACTIONS AND INTERACTION
   ========================================================== */

/* Called after every change to the circuit: the old results no longer match */
function invalidate() {
  state.result = null;
  state.branchByPart = new Map();
  state.wireFlows = new Map();
  state.testInfo = null;
  state.running = false;
  renderAnim();
  renderBadges();
  renderResults();
  renderAnalysis();
  updateRunButtons();
}

function afterEdit() {
  const keepRunning = state.options.autoSolve && state.running;    // "live" mode
  invalidate();
  renderParts();
  renderOverlay();
  renderProps();
  updateHistoryButtons();
  if (state.parts.length === 0 && state.tool === 'select') setHint(EMPTY_HINT);
  if (keepRunning) runSolver(false);
}

/* Run: solve the circuit, then show the results and start the animation */
function runSolver(manual) {
  const result = solveCircuit(state.parts);
  state.result = result;
  if (result.ok) {
    state.branchByPart = new Map(result.branches.map((b) => [b.partId, b]));
    state.wireFlows = computeWireFlows(state.parts, result.branches);
    state.running = true;
    setHint(manual ? 'Running. Node voltages are on the grid; full results are in the Results and Analysis tabs.' : 'Updated.');
  } else {
    state.branchByPart = new Map();
    state.wireFlows = new Map();
    state.running = false;
    setHint(result.error, true);
  }
  renderParts();
  renderAnim();
  renderBadges();
  renderResults();
  renderAnalysis();
  renderProps();
  updateRunButtons();
  if (manual) showTab('results');
}

/* The pill at the top of the workspace: which tool is active and how to leave it */
function renderToolBadge() {
  const badge = document.getElementById('tool-badge');
  if (!badge) return;
  const names = { select: 'Select', delete: 'Delete' };
  const name = names[state.tool] || TYPE_LABEL[state.tool] || state.tool;
  const key = Object.keys(TOOL_KEYS).find((k) => TOOL_KEYS[k] === state.tool && /^[a-z]$/.test(k));
  badge.dataset.tool = state.tool;
  badge.innerHTML = state.tool === 'select'
    ? '<strong>Select</strong><span>press a key (R V I W G S L D O A M) to place a part</span>'
    : `<strong>${name}${key ? ` <kbd>${key.toUpperCase()}</kbd>` : ''}</strong><span>${state.tool === 'delete' ? 'click a part to delete it' : 'click the grid to place'} · Esc to cancel</span>`;
}

function setTool(tool) {
  state.tool = tool;
  state.start = null;
  state.hoverPartId = null;
  els.board.dataset.tool = tool;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  setHint(tool === 'select' && state.parts.length === 0 ? EMPTY_HINT : TOOL_HINTS[tool]);
  renderToolBadge();
  renderParts();
  renderOverlay();
}

function selectPart(id, openTab = true) {
  state.selectedId = id;
  renderParts();
  renderProps();
  if (id !== null && openTab) showTab('props');
}

function deletePart(id) {
  if (!getPart(id)) return;
  pushHistory();
  state.parts = state.parts.filter((p) => p.id !== id);
  if (state.selectedId === id) state.selectedId = null;
  state.hoverPartId = null;
  afterEdit();
}

/* Rotate 90 degrees clockwise: a two-terminal part about its first terminal, an op-amp about
   the midpoint of its inputs */
function rotatePart(id) {
  const part = getPart(id);
  if (!part || part.type === 'ground') return;
  let next;
  if (part.type === 'opamp') {
    const mx = (part.a.x + part.b.x) / 2;
    const my = (part.a.y + part.b.y) / 2;
    const turn = (p) => ({ x: mx - (p.y - my), y: my + (p.x - mx) });
    next = { a: turn(part.a), b: turn(part.b), c: turn(part.c) };
  } else {
    next = { a: part.a, b: { x: part.a.x - (part.b.y - part.a.y), y: part.a.y + (part.b.x - part.a.x) } };
  }
  if (isOccupied(part.type, next.a, next.b, part.id, next.c)) {
    setHint('Cannot rotate here: another part already sits in that position.', true);
    return;
  }
  pushHistory();
  Object.assign(part, next);
  afterEdit();
}

/* Swap the terminals: reverses a source's polarity, or a meter's / current source's / diode's
   direction, or an op-amp's inputs */
function flipPart(id) {
  const part = getPart(id);
  if (!part || !(part.type in FLIP_LABEL)) return;
  pushHistory();
  [part.a, part.b] = [part.b, part.a];
  afterEdit();
}

/* distance from a point to a line segment (world pixels) */
function distanceToSegment(px, py, A, B) {
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : clamp(((px - A.x) * dx + (py - A.y) * dy) / lengthSq, 0, 1);
  return Math.hypot(px - (A.x + t * dx), py - (A.y + t * dy));
}

/* distance from a world point to a part (0 = on it) */
function distanceToPart(part, wx, wy) {
  const A = toPixel(part.a);
  if (part.type === 'ground') return distanceToSegment(wx, wy, A, { x: A.x, y: A.y + 24 });
  if (part.type === 'opamp') {
    const geo = geometry(part);
    const dx = wx - geo.cx;
    const dy = wy - geo.cy;
    const lx = dx * geo.ux + dy * geo.uy;                                    // the point in the op-amp's own frame
    const ly = -dx * geo.uy + dy * geo.ux;
    const { lead, half, tip, pin } = OPAMP;
    if (lx >= lead && lx <= tip && Math.abs(ly) <= half * (1 - (lx - lead) / (tip - lead))) return 0;     // inside the triangle
    const edges = [
      [{ x: 0, y: -50 }, { x: lead, y: -50 }], [{ x: 0, y: 50 }, { x: lead, y: 50 }],
      [{ x: lead, y: -half }, { x: lead, y: half }], [{ x: lead, y: -half }, { x: tip, y: 0 }],
      [{ x: lead, y: half }, { x: tip, y: 0 }], [{ x: tip, y: 0 }, { x: pin, y: 0 }],
    ];
    return Math.min(...edges.map(([P, Q]) => distanceToSegment(lx, ly, P, Q)));
  }
  return distanceToSegment(wx, wy, A, toPixel(part.b));
}

function findPartAt(wx, wy) {
  const tolerance = clamp(12 / state.view.k, 8, 24);
  let best = null;
  let bestDistance = tolerance;
  for (const part of state.parts) {
    const d = distanceToPart(part, wx, wy);
    if (d <= bestDistance) { best = part; bestDistance = d; }      // later parts win ties (drawn on top)
  }
  return best;
}

/* Is there already a part on exactly this span (or, for a ground, this point; for an op-amp, these pins)? */
function isOccupied(type, a, b, exceptId, c) {
  return state.parts.some((p) => {
    if (p.id === exceptId) return false;
    if (type === 'ground') return p.type === 'ground' && samePoint(p.a, a);
    if (type === 'opamp') return p.type === 'opamp' && samePoint(p.a, a) && samePoint(p.b, b) && samePoint(p.c, c);
    return p.type !== 'ground' && p.type !== 'opamp' &&
      ((samePoint(p.a, a) && samePoint(p.b, b)) || (samePoint(p.a, b) && samePoint(p.b, a)));
  });
}

/* --- placing parts --- */
function placeTwoTerminal(point) {
  const type = state.tool;

  if (!state.start) {                                   // first click: remember the start point
    state.start = { x: point.x, y: point.y };
    setHint(type === 'wire'
      ? 'Click the next point. Click the same point twice or press Esc to finish.'
      : 'Now click the end point (same row or column). Esc cancels.');
    renderOverlay();
    return;
  }

  const a = state.start;
  const b = { x: point.x, y: point.y };
  if (samePoint(a, b)) {                                // same point again: finish / cancel
    state.start = null;
    setHint(TOOL_HINTS[type]);
    renderOverlay();
    return;
  }
  if (!isAligned(a, b)) {
    setHint('Parts and wires must be horizontal or vertical. Pick another end point.', true);
    return;
  }

  const sameSpot = state.parts.find((p) => p.type !== 'ground' && p.type !== 'opamp' &&
    ((samePoint(p.a, a) && samePoint(p.b, b)) || (samePoint(p.a, b) && samePoint(p.b, a))));
  const replaceWire = type === 'ammeter' && sameSpot && sameSpot.type === 'wire';
  if (sameSpot && !replaceWire) {
    setHint('There is already a part or wire between those two points.', true);
    return;
  }

  pushHistory();
  if (replaceWire) state.parts = state.parts.filter((p) => p.id !== sameSpot.id);
  addPart({ type, a, b });
  state.start = type === 'wire' ? { x: b.x, y: b.y } : null;      // wires continue from their end
  setHint(type === 'wire' ? TOOL_HINTS.wire : `${TYPE_LABEL[type]} placed. Switch to Select and click it to edit it.`);
  afterEdit();
}

function placeOpamp(point) {
  const pins = opampPins(point, 0);
  if (isOccupied('opamp', pins.a, pins.b, null, pins.c)) {
    setHint('There is already an op-amp in that position.', true);
    return;
  }
  pushHistory();
  addPart({ type: 'opamp', ...pins });
  setHint('Op-amp placed. Switch to Select to edit it; Shift+R rotates it and F swaps its inputs.');
  afterEdit();
}

function placeGround(point) {
  if (isOccupied('ground', point, null)) {
    setHint('There is already a ground on that point.', true);
    return;
  }
  pushHistory();
  addPart({ type: 'ground', a: point, b: null });
  afterEdit();
}

/* --- pointer handling --- */
let drag = null;
let spaceDown = false;
let lastSwitchPress = { id: null, time: 0 };         // for double-click on a switch (the browser's own dblclick is lost when the press re-renders the part)

function onPointerDown(evt) {
  const s = screenPoint(evt);
  const w = screenToWorld(s);
  const g = worldToGrid(w);
  els.board.focus({ preventScroll: true });

  const startPan = () => {
    if (spaceDown) spaceUsedToPan = true;
    drag = { kind: 'pan', sx: s.x, sy: s.y, tx: state.view.tx, ty: state.view.ty };
    els.board.classList.add('panning');
    try { els.board.setPointerCapture(evt.pointerId); } catch (e) { /* not supported: ignore */ }
  };

  if (evt.button === 1 || (evt.button === 0 && spaceDown)) { evt.preventDefault(); startPan(); return; }
  if (evt.button !== 0) return;

  if (state.tool === 'select') {
    const hit = findPartAt(w.x, w.y);
    if (hit && hit.type === 'switch' && lastSwitchPress.id === hit.id && evt.timeStamp - lastSwitchPress.time < 450) {
      lastSwitchPress = { id: null, time: 0 };              // second press on the same switch: toggle it
      setSwitch(hit.id, !hit.closed);
      return;
    }
    lastSwitchPress = hit && hit.type === 'switch' ? { id: hit.id, time: evt.timeStamp } : { id: null, time: 0 };
    if (hit) {
      selectPart(hit.id);
      drag = {
        kind: 'part', id: hit.id, grid: g, moved: false, wasRunning: state.running,
        origin: { a: { ...hit.a }, b: hit.b ? { ...hit.b } : null, c: hit.c ? { ...hit.c } : null },
      };
      try { els.board.setPointerCapture(evt.pointerId); } catch (e) { /* ignore */ }
    } else {
      selectPart(null);
      startPan();
    }
  } else if (state.tool === 'delete') {
    const hit = findPartAt(w.x, w.y);
    if (hit) deletePart(hit.id);
  } else if (state.tool === 'ground') {
    placeGround(g);
  } else if (state.tool === 'opamp') {
    placeOpamp(g);
  } else {
    placeTwoTerminal(g);
  }
}

function onPointerMove(evt) {
  const s = screenPoint(evt);
  const w = screenToWorld(s);
  const g = worldToGrid(w);

  if (drag && drag.kind === 'pan') {
    state.view.tx = drag.tx + (s.x - drag.sx);
    state.view.ty = drag.ty + (s.y - drag.sy);
    applyView();
    return;
  }
  if (drag && drag.kind === 'part') {
    const part = getPart(drag.id);
    const dx = g.x - drag.grid.x;
    const dy = g.y - drag.grid.y;
    if (part && (dx !== 0 || dy !== 0 || drag.moved)) {
      const shift = (p) => (p ? { x: p.x + dx, y: p.y + dy } : null);
      const next = { a: shift(drag.origin.a), b: shift(drag.origin.b), c: shift(drag.origin.c) };
      if (!isOccupied(part.type, next.a, next.b, part.id, next.c)) {       // never drop a part exactly on top of another
        if (!drag.moved) { pushHistory(); drag.moved = true; invalidate(); }
        part.a = next.a;
        part.b = next.b;
        if (next.c) part.c = next.c;
        renderParts();
      }
    }
    return;
  }

  const hit = (state.tool === 'select' || state.tool === 'delete') ? findPartAt(w.x, w.y) : null;
  const hitId = hit ? hit.id : null;
  els.board.classList.toggle('over-part', state.tool === 'select' && hitId !== null);
  const moved = !state.hover || !samePoint(state.hover, g);
  if (!moved && hitId === state.hoverPartId) return;
  state.hover = g;
  if (hitId !== state.hoverPartId) { state.hoverPartId = hitId; renderParts(); }
  renderOverlay();
}

function onPointerUp(evt) {
  if (!drag) return;
  const finished = drag;
  drag = null;
  els.board.classList.remove('panning');
  try { els.board.releasePointerCapture(evt.pointerId); } catch (e) { /* ignore */ }
  if (finished.kind === 'part' && finished.moved) { state.running = finished.wasRunning; afterEdit(); }
}

const TOOL_KEYS = {
  1: 'select', 2: 'vsource', 3: 'isource', 4: 'resistor', 5: 'wire', 6: 'ground', 7: 'voltmeter', 8: 'ammeter', 9: 'delete',   // number keys: unchanged
  r: 'resistor', v: 'vsource', i: 'isource', w: 'wire', g: 'ground', s: 'switch', l: 'lamp', d: 'diode', o: 'opamp', a: 'ammeter', m: 'voltmeter',
  u: 'opamp',                                       // the earlier key for the op-amp still works
};

/* Keyboard shortcuts. They work anywhere on the page except while typing in a field, so typing a
   value such as "4.7k" never starts a tool. Ctrl+Z / Ctrl+Y are also left alone inside fields so the
   field's own undo keeps working. Ctrl+S and Ctrl+O always belong to the app (not the browser). */
let spacePressed = false;                 // Space is down and was accepted (it either pans, or toggles Run on release)
let spaceUsedToPan = false;

function isTypingTarget(el) {
  if (!el || !el.tagName) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable;
}

function toggleSimulation() {
  if (state.running) stopSimulation(); else runSolver(true);
}

function onKeyDown(evt) {
  const typing = isTypingTarget(evt.target);
  const mod = evt.ctrlKey || evt.metaKey;
  const key = evt.key.toLowerCase();

  if (evt.key === 'Escape') {
    if (!els.testsMenu.hidden) setTestsMenu(false);
    else if (!els.exportMenu.hidden) setExportMenu(false);
    else if (state.tool !== 'select') setTool('select');           // cancels a half-placed part too
    else selectPart(null);
    if (typing) evt.target.blur();
    return;
  }

  if (mod && !evt.altKey && key === 's') { evt.preventDefault(); saveCircuit(); return; }
  if (mod && !evt.altKey && key === 'o') { evt.preventDefault(); els.fileInput.click(); return; }
  if (typing) return;

  if (mod && key === 'z') { evt.preventDefault(); if (evt.shiftKey) redo(); else undo(); return; }
  if (mod && key === 'y') { evt.preventDefault(); redo(); return; }
  if (mod && evt.key === 'Enter') { evt.preventDefault(); runSolver(true); return; }
  if (mod || evt.altKey) return;

  if (evt.key === ' ') {
    evt.preventDefault();
    if (!evt.repeat) { spacePressed = true; spaceUsedToPan = false; }
    spaceDown = true;                                              // Space + drag still pans
    return;
  }
  if (evt.key === 'Delete' || evt.key === 'Backspace') {
    if (state.selectedId !== null) { evt.preventDefault(); deletePart(state.selectedId); }
    return;
  }
  if (evt.key === '+' || evt.key === '=' || evt.code === 'NumpadAdd') { evt.preventDefault(); zoomCentre(1.25); return; }
  if (evt.key === '-' || evt.key === '_' || evt.code === 'NumpadSubtract') { evt.preventDefault(); zoomCentre(0.8); return; }

  if (key === 'r' && evt.shiftKey) { if (state.selectedId !== null) rotatePart(state.selectedId); return; }      // R alone is the resistor tool
  if (key === 'f' && state.selectedId !== null) { flipPart(state.selectedId); return; }
  if (key === 't' && state.selectedId !== null) {
    const part = getPart(state.selectedId);
    if (part && part.type === 'switch') setSwitch(part.id, !part.closed);
    return;
  }
  if (key in TOOL_KEYS && !evt.repeat) setTool(TOOL_KEYS[key]);
}

function onKeyUp(evt) {
  if (evt.key !== ' ') return;
  spaceDown = false;
  if (spacePressed && !spaceUsedToPan && !isTypingTarget(evt.target)) { evt.preventDefault(); toggleSimulation(); }
  spacePressed = false;
}

/* --- save / open --- */
function saveCircuit() {
  const blob = new Blob([serializeCircuit()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'dc-circuit.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify('Circuit saved as dc-circuit.json');
}

async function openCircuitFile(file) {
  if (!file) return;
  try {
    if (file.size > 5e6) throw new Error('the file is too large.');
    const specs = parseCircuitFile(await file.text());
    pushHistory();
    replaceCircuit(specs);
    fitView();
    setHint(`Opened ${file.name}.`);
    notify(`Opened ${file.name}`);
  } catch (e) {
    notify(`Could not open ${file.name}: ${e.message}`, true);
  }
}


/* ==========================================================
   7b. EXPORT
   Circuit diagram and calculation report as PNG or PDF.
   Everything is drawn on canvases with a white, print-friendly palette, and the
   PDF file is written by a small built-in writer (no libraries). Numbers use the
   same display-unit settings as the screen.
   ========================================================== */
const EXPORT_COLORS = {
  bg: '#ffffff', panel: '#ffffff', panel2: '#f3f5f8', text: '#1c2733', muted: '#647285', border: '#d5dbe3',
  accent: '#2459d6', wire: '#334155', resistor: '#2459d6', vsource: '#c76a00', isource: '#7c3aed',
  meter: '#0f766e', ground: '#475569', switch: '#0891b2', lamp: '#a16207', lampGlow: '#fbbf24',
  diode: '#4d7c0f', opamp: '#4f46e5', flow: '#e11d48', run: '#12803f', danger: '#d12f2f',
};
const FONT = {
  sans: 'system-ui, "Segoe UI", Roboto, Helvetica, Arial, "DejaVu Sans", sans-serif',
  mono: 'ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace',
};
const PAGE_W = 1240;                 // A4 at 150 dpi
const PAGE_H = 1754;

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function strokeLine(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawText(ctx, text, x, y, { size = 13, weight = '600', color = '#000', align = 'left', family = 'sans' } = {}) {
  ctx.font = `${weight} ${size}px ${FONT[family]}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

/* --- the circuit drawing: the same shapes as the screen, painted on a canvas --- */
function paintShapes(ctx, shapes, C, color) {
  for (const s of shapes) {
    if (s.t === 'line') {
      ctx.lineWidth = s.cls === 'thick' ? 5 : 3;
      strokeLine(ctx, s.x1, s.y1, s.x2, s.y2);
    } else if (s.t === 'poly') {
      ctx.lineWidth = 3;
      ctx.beginPath();
      s.pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      if (s.close) ctx.closePath();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
      if (s.fill === 'face') { ctx.fillStyle = C.bg; ctx.fill(); ctx.lineWidth = 3; ctx.stroke(); }
      else if (s.fill === 'glow') { ctx.globalAlpha = s.opacity; ctx.fillStyle = C.lampGlow; ctx.fill(); ctx.globalAlpha = 1; }
      else { ctx.fillStyle = color; ctx.fill(); }
    }
  }
}

function paintPart(ctx, part, C, branchByPart) {
  const color = C[{ voltmeter: 'meter', ammeter: 'meter' }[part.type] || part.type];
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (part.type === 'wire') {
    const A = toPixel(part.a);
    const B = toPixel(part.b);
    strokeLine(ctx, A.x, A.y, B.x, B.y);
  } else if (part.type === 'ground') {
    groundShapes(toPixel(part.a)).forEach((s) => strokeLine(ctx, s.x1, s.y1, s.x2, s.y2));
  } else {
    const geo = geometry(part);
    ctx.save();
    ctx.translate(geo.cx, geo.cy);
    ctx.rotate((geo.angle * Math.PI) / 180);
    paintShapes(ctx, symbolShapes(part, geo, branchByPart.get(part.id)), C, color);
    ctx.restore();
    for (const t of symbolTexts(part, geo, true, branchByPart)) {
      const style = t.cls === 'label' ? { size: 13, weight: '600', color: C.text }
        : t.cls === 'letter' ? { size: 15, weight: '700', color } : { size: 17, weight: '700', color };
      drawText(ctx, t.text, t.x, t.y, { ...style, align: t.anchor || 'middle' });
    }
  }
  ctx.restore();
}

/* Draws the whole circuit (with results when there are any) on a new canvas */
function drawCircuitCanvas(opts) {
  const { parts, result = null, branchByPart = new Map(), wireFlows = new Map(), C = EXPORT_COLORS, scale = 2 } = opts;
  const solved = !!(result && result.ok);

  let { minX, minY, maxX, maxY } = partsBounds(parts) || { minX: 0, minY: 0, maxX: 200, maxY: 60 };
  const pad = 100;
  minX -= pad; minY -= pad; maxX += pad + 60; maxY += pad;
  const w = maxX - minX;
  const h = maxY - minY;
  const s = Math.min(scale, 4096 / Math.max(w, h));

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * s);
  canvas.height = Math.ceil(h * s);
  const ctx = canvas.getContext('2d');
  ctx.scale(s, s);
  ctx.translate(-minX, -minY);
  ctx.fillStyle = C.bg;
  ctx.fillRect(minX, minY, w, h);

  if (parts.length === 0) {
    drawText(ctx, 'Empty circuit', minX + w / 2, minY + h / 2, { size: 16, color: C.muted, align: 'center' });
    return canvas;
  }

  for (const part of parts) paintPart(ctx, part, C, branchByPart);

  ctx.fillStyle = C.wire;                                         // junction dots
  const dots = new Set();
  for (const part of parts) {
    if (part.type === 'ground') continue;
    for (const p of pinsOf(part)) {
      const key = pointKey(p);
      if (dots.has(key)) continue;
      dots.add(key);
      const px = toPixel(p);
      ctx.beginPath(); ctx.arc(px.x, px.y, 4, 0, Math.PI * 2); ctx.fill();
    }
  }

  if (solved) {
    for (const c of conduitsOf(parts, branchByPart, wireFlows, result.currentEpsilon)) {      // direction arrows
      if (c.len < 26) continue;
      ctx.beginPath();
      arrowPoints(c).forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = C.flow;
      ctx.strokeStyle = C.bg;
      ctx.lineWidth = 1.4;
      ctx.fill();
      ctx.stroke();
    }

    for (const node of result.nodes) {                                                         // node voltages
      if (node.id === 0 || node.points.length === 0 || node.voltage === null) continue;
      const P = toPixel(node.points[0]);
      const text = `${node.name} = ${formatSI(node.voltage, 'V')}`;
      ctx.font = `650 12px ${FONT.sans}`;
      const width = ctx.measureText(text).width + 14;
      roundRectPath(ctx, P.x + 8, P.y - 30, width, 20, 6);
      ctx.fillStyle = C.bg; ctx.fill();
      ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5; ctx.stroke();
      drawText(ctx, text, P.x + 15, P.y - 20, { size: 12, weight: '650', color: C.accent });
    }
  }
  return canvas;
}

/* --- report layout: blocks -> pages --- */
function wrapText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/).filter((x) => x !== '');
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (!line || ctx.measureText(test).width <= maxWidth) line = test;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

function layoutReport(blocks, o) {
  const { width, pageHeight, C, diagram } = o;
  const margin = 80;
  const cw = width - margin * 2;
  const bottom = pageHeight ? pageHeight - margin - 30 : Infinity;
  const mctx = document.createElement('canvas').getContext('2d');
  const font = (size, weight = '400', family = 'sans') => `${weight} ${size}px ${FONT[family]}`;
  const pages = [[]];
  let y = margin;

  const newPage = () => { pages.push([]); y = margin; };
  const ensure = (h) => { if (y + h > bottom && y > margin) newPage(); };
  const place = (h, draw) => { ensure(h); pages[pages.length - 1].push({ y, draw }); y += h; };
  const gap = (h) => { y += h; };

  function text(str, { size = 21, weight = '400', color = C.text, family = 'sans', gapAfter = 10, indent = 0 } = {}) {
    mctx.font = font(size, weight, family);
    const lines = wrapText(mctx, str, cw - indent);
    const lh = Math.round(size * 1.42);
    lines.forEach((line, i) => place(lh + (i === lines.length - 1 ? gapAfter : 0),
      (ctx, yy) => drawText(ctx, line, margin + indent, yy + lh / 2, { size, weight, color, family })));
  }

  function heading(str, depth) {
    ensure(depth === 0 ? 170 : 120);                       // never leave a heading alone at the page bottom
    if (depth === 0) {
      gap(16);
      place(54, (ctx, yy) => {
        drawText(ctx, str, margin, yy + 18, { size: 32, weight: '700', color: C.accent });
        ctx.fillStyle = C.border;
        ctx.fillRect(margin, yy + 44, cw, 2);
      });
    } else {
      text(str, { size: 24, weight: '700', gapAfter: 6 });
    }
  }

  function banner(kind, str) {
    const fill = { error: '#fdf1f1', warn: '#fdf8e8', ok: '#eef8f1', info: '#eef3fd' }[kind];
    const edge = { error: '#f0b9b9', warn: '#ecd9a6', ok: '#b7dcc4', info: '#b9c9f0' }[kind];
    const ink = { error: '#8f1f1f', warn: '#7a5a00', ok: '#12602f', info: '#1c3f9c' }[kind];
    mctx.font = font(20);
    const lines = wrapText(mctx, str, cw - 36);
    const lh = 28;
    const h = lines.length * lh + 24;
    place(h + 14, (ctx, yy) => {
      roundRectPath(ctx, margin, yy, cw, h, 10);
      ctx.fillStyle = fill; ctx.fill();
      ctx.strokeStyle = edge; ctx.lineWidth = 2; ctx.stroke();
      lines.forEach((line, i) => drawText(ctx, line, margin + 18, yy + 12 + lh * i + lh / 2, { size: 20, weight: '400', color: ink }));
    });
  }

  function kv(rows) {
    const lh = 32;
    rows.forEach((row) => place(lh, (ctx, yy) => {
      drawText(ctx, row[0], margin, yy + lh / 2, { size: 21, weight: '400', color: C.muted });
      drawText(ctx, row[1], margin + 560, yy + lh / 2, { size: 21, weight: '700', color: C.text });
    }));
    gap(10);
  }

  function mono(lines) {
    let size = 19;
    mctx.font = font(size, '400', 'mono');
    const maxW = Math.max(...lines.map((l) => mctx.measureText(l).width));
    if (maxW > cw - 24) size = Math.max(10, Math.floor((size * (cw - 24)) / maxW));
    const lh = Math.round(size * 1.55);
    gap(4);
    lines.forEach((line) => place(lh, (ctx, yy) => {
      ctx.fillStyle = C.panel2;
      ctx.fillRect(margin, yy, cw, lh);
      drawText(ctx, line, margin + 12, yy + lh / 2, { size, weight: '400', color: C.text, family: 'mono' });
    }));
    gap(14);
  }

  function table(b) {
    const size = 19;
    const pad = 10;
    const lh = 26;
    const rows = b.rows.map((r) => r.map((c) => (typeof c === 'object' && c !== null ? c : { text: String(c) })));
    const isWrap = b.head.map((_, c) => rows.some((r) => /wrap/.test(r[c].cls || '')));
    const natural = b.head.map((head, c) => {
      if (isWrap[c]) return 0;
      mctx.font = font(size, '700');
      let w = mctx.measureText(head).width;
      mctx.font = font(size);
      for (const r of rows) w = Math.max(w, mctx.measureText(r[c].text).width);
      return w + pad * 2;
    });
    const fixed = natural.reduce((s, w) => s + w, 0);
    const wrapCount = isWrap.filter(Boolean).length;
    let widths;
    if (wrapCount > 0) {
      const rest = Math.max(cw - fixed, 220 * wrapCount);
      widths = natural.map((w, c) => (isWrap[c] ? rest / wrapCount : w));
    } else {
      widths = natural.map((w) => (w * cw) / fixed);
    }
    const sum = widths.reduce((s, w) => s + w, 0);
    if (sum > cw) widths = widths.map((w) => (w * cw) / sum);
    const xs = [];
    let acc = margin;
    widths.forEach((w) => { xs.push(acc); acc += w; });

    const headCells = b.head.map((h) => ({ text: h }));
    const row = (cells, isHead) => {
      mctx.font = font(size, isHead ? '700' : '400');
      const lines = cells.map((cell, c) => (isHead ? [cell.text] : wrapText(mctx, cell.text, widths[c] - pad * 2)));
      const rh = Math.max(...lines.map((l) => l.length)) * lh + 12;
      if (!isHead && y + rh > bottom && y > margin) { newPage(); row(headCells, true); }    // repeat the header
      place(rh, (ctx, yy) => {
        if (isHead) { ctx.fillStyle = C.panel2; ctx.fillRect(margin, yy, cw, rh); }
        ctx.fillStyle = C.border;
        ctx.fillRect(margin, yy + rh - 1, cw, 1);
        cells.forEach((cell, c) => {
          const right = b.align && b.align[c] === 'r';
          const color = isHead ? C.muted : /pass|supply/.test(cell.cls || '') ? C.run : /fail/.test(cell.cls || '') ? C.danger : C.text;
          lines[c].forEach((ln, k) => drawText(ctx, ln, right ? xs[c] + widths[c] - pad : xs[c] + pad, yy + 6 + k * lh + lh / 2,
            { size, weight: isHead ? '700' : '400', color, align: right ? 'right' : 'left' }));
        });
      });
    };
    row(headCells, true);
    rows.forEach((r) => row(r, false));
    gap(16);
  }

  function graphs(b) {
    const cols = b.cols || 2;
    const gapX = 24;
    const cellW = cols === 1 ? Math.min(cw, 640) : (cw - gapX) / 2;
    for (let i = 0; i < b.items.length; i += cols) {
      const group = b.items.slice(i, i + cols).map((spec) => ({ spec, k: cellW / spec.w, h: (spec.h * cellW) / spec.w }));
      const rowH = Math.max(...group.map((g) => g.h));
      place(rowH + 16, (ctx, yy) => group.forEach((g, j) => {
        ctx.save();
        ctx.translate(margin + j * (cellW + gapX), yy);
        ctx.scale(g.k, g.k);
        drawGraph(ctx, g.spec, g.spec.w, g.spec.h, C);
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 1 / g.k;
        ctx.strokeRect(0, 0, g.spec.w, g.spec.h);
        ctx.restore();
      }));
    }
    gap(8);
  }

  function diagramBlock() {
    if (!diagram) return;
    const maxH = pageHeight ? Math.round(pageHeight * 0.42) : 900;
    const k = Math.min(cw / diagram.width, maxH / diagram.height, 1);
    const dw = Math.round(diagram.width * k);
    const dh = Math.round(diagram.height * k);
    place(dh + 24, (ctx, yy) => {
      ctx.drawImage(diagram, margin + (cw - dw) / 2, yy, dw, dh);
      ctx.strokeStyle = C.border;
      ctx.lineWidth = 2;
      ctx.strokeRect(margin + (cw - dw) / 2, yy, dw, dh);
    });
  }

  function emit(b, depth) {
    switch (b.t) {
      case 'title':
        place(70, (ctx, yy) => drawText(ctx, b.text, margin, yy + 34, { size: 46, weight: '700', color: C.text }));
        text(b.sub, { size: 21, color: C.muted, gapAfter: 14 });
        place(12, (ctx, yy) => { ctx.fillStyle = C.accent; ctx.fillRect(margin, yy, cw, 4); });
        gap(16);
        break;
      case 'diagram': diagramBlock(); break;
      case 'section': heading(b.title, depth); b.children.forEach((child) => emit(child, depth + 1)); break;
      case 'h': text(b.text, { size: 24, weight: '700', gapAfter: 6 }); break;
      case 'p': text(b.text, { size: 20, color: C.muted, gapAfter: 12 }); break;
      case 'banner': banner(b.kind, b.text); break;
      case 'kv': kv(b.rows); break;
      case 'table': table(b); break;
      case 'mono': if (b.lines.length > 0) mono(b.lines); break;
      case 'graphs': graphs(b); break;
      default: break;
    }
  }
  blocks.forEach((b) => emit(b, 0));
  return { pages, height: y + margin };
}

function paintPages(layout, o) {
  const { width, pageHeight, C } = o;
  const count = layout.pages.length;
  return layout.pages.map((ops, index) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = pageHeight || Math.ceil(layout.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const op of ops) { ctx.save(); op.draw(ctx, op.y); ctx.restore(); }
    if (pageHeight) drawText(ctx, `Page ${index + 1} of ${count}`, width / 2, pageHeight - 44, { size: 18, weight: '400', color: C.muted, align: 'center' });
    return canvas;
  });
}

/* --- PDF writer: every page is one JPEG image on a page of the same proportions --- */
function buildPdf(pages) {
  const encoder = new TextEncoder();
  const chunks = [];
  let length = 0;
  const offsets = [];
  const write = (data) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const begin = (id) => { offsets[id] = length; write(`${id} 0 obj\n`); };

  write('%PDF-1.4\n');
  write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));          // marks the file as binary
  const total = 2 + pages.length * 3;
  begin(1); write('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2); write(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`);
  pages.forEach((pg, i) => {
    const pageId = 3 + i * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const wpt = Math.round((pg.width * 72) / 150);
    const hpt = Math.round((pg.height * 72) / 150);
    const content = `q ${wpt} 0 0 ${hpt} 0 0 cm /Im0 Do Q\n`;
    begin(pageId);
    write(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wpt} ${hpt}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`);
    begin(contentId);
    write(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);
    begin(imageId);
    write(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`);
    write(pg.jpeg);
    write('\nendstream\nendobj\n');
  });
  const xrefAt = length;
  write(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= total; id++) write(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function dataUrlToBytes(url) {
  const binary = atob(url.slice(url.indexOf(',') + 1));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
const canvasBytes = (canvas, mime, quality) => dataUrlToBytes(canvas.toDataURL(mime, quality));

/* --- building the files --- */
function exportSnapshot() {
  const parts = state.parts;
  const result = state.result || solveCircuit(parts);
  let branchByPart = new Map();
  let wireFlows = new Map();
  if (result.ok) {
    branchByPart = new Map(result.branches.map((b) => [b.partId, b]));
    wireFlows = computeWireFlows(parts, result.branches);
  }
  return { parts, result, branchByPart, wireFlows };
}

function reportBlocks(snap) {
  const blocks = [
    { t: 'title', text: 'DC Circuit Simulation Report', sub: `Generated ${new Date().toLocaleString()}  ·  ${snap.parts.length} parts` },
    { t: 'diagram' },
    ...resultBlocks(snap.result),
  ];
  if (snap.result.ok) blocks.push(...analysisBlocks(analyzeCircuit(snap.result), snap.result));
  return blocks;
}

/* Circuit + Results export: the diagram and a results table on ONE portrait A4 page.
   Only values that the solver actually produced are written; a missing value is shown as "—". */
function quickResultsPage(snap, diagram, C) {
  const W = PAGE_W, H = PAGE_H, M = 80;
  const r = snap.result;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);

  const num = (v, unit) => (typeof v === 'number' && Number.isFinite(v) ? formatSI(v, unit) : '—');
  drawText(ctx, 'Circuit Results', M, 90, { size: 42, weight: '700', color: C.text });
  drawText(ctx, `Generated ${new Date().toLocaleString()}  ·  ${snap.parts.length} parts`, M, 138, { size: 20, weight: '400', color: C.muted });
  ctx.fillStyle = C.accent;
  ctx.fillRect(M, 168, W - 2 * M, 4);

  /* main simulation information */
  const sources = r.branches.filter((b) => b.type === 'vsource' || b.type === 'isource');
  const info = [];
  sources.slice(0, 4).forEach((b) => {
    info.push(b.type === 'vsource' ? [`Source voltage (${b.name})`, num(b.value, 'V')] : [`Source current (${b.name})`, num(b.value, 'A')]);
  });
  if (sources.length > 4) info.push(['More sources', `+${sources.length - 4} not listed`]);
  if (r.sourceCurrent !== null && r.sourceCurrent !== undefined) info.push(['Total circuit current', num(r.sourceCurrent, 'A')]);
  info.push(['Total power supplied', num(r.powerSupplied, 'W')]);
  info.push(['Total power absorbed', num(r.powerAbsorbed, 'W')]);

  const infoRows = Math.ceil(info.length / 2);
  const infoTop = 196;
  const infoRowH = 40;
  const colW = (W - 2 * M) / 2;
  ctx.fillStyle = C.panel2;
  ctx.fillRect(M, infoTop, W - 2 * M, infoRows * infoRowH + 16);
  ctx.strokeStyle = C.border; ctx.lineWidth = 2;
  ctx.strokeRect(M, infoTop, W - 2 * M, infoRows * infoRowH + 16);
  info.forEach(([label, value], i) => {
    const x = M + 20 + (i % 2) * colW;
    const y = infoTop + 8 + Math.floor(i / 2) * infoRowH + infoRowH / 2;
    drawText(ctx, label, x, y, { size: 22, weight: '400', color: C.muted });
    drawText(ctx, value, x + colW - 40, y, { size: 24, weight: '700', color: C.text, align: 'right' });
  });
  const top = infoTop + infoRows * infoRowH + 16 + 30;

  /* table rows: every part that has a solved branch */
  let rows = r.branches.map((b) => [b.name, TYPE_LABEL[b.type] || b.type, num(b.voltage, 'V'), num(b.current, 'A'), num(b.power, 'W')]);
  const gap = 30, bottom = 80, minDiagram = 560;
  let rowH = 40;
  while (rowH > 14 && H - bottom - top - gap - (rows.length + 1) * rowH < minDiagram) rowH -= 2;
  const maxRows = Math.max(3, Math.floor((H - bottom - top - gap - 300) / rowH) - 1);      // keep at least 300 px for the drawing
  if (rows.length > maxRows) {
    const hidden = rows.length - (maxRows - 1);
    rows = rows.slice(0, maxRows - 1);
    rows.push([`+ ${hidden} more parts not shown`, '', '', '', '']);
  }
  const tableH = (rows.length + 1) * rowH;
  const maxTableTop = H - bottom - tableH;

  /* diagram in the space above the table; the table follows right below it */
  const availW = W - 2 * M;
  const availH = maxTableTop - gap - top;
  const k = Math.min(availW / diagram.width, availH / diagram.height, 1.2);
  const dw = Math.round(diagram.width * k), dh = Math.round(diagram.height * k);
  ctx.drawImage(diagram, (W - dw) / 2, top, dw, dh);
  const tableTop = Math.min(maxTableTop, top + dh + gap);

  /* table */
  const widths = [0.2, 0.2, 0.2, 0.2, 0.2].map((f) => f * (W - 2 * M));
  const heads = ['Component', 'Type', 'Voltage', 'Current', 'Power'];
  const fs = Math.max(11, Math.round(rowH * 0.5));
  ctx.lineWidth = 1.5;
  const rowAt = (cells, y, head, shade) => {
    if (head) { ctx.fillStyle = C.accent; ctx.fillRect(M, y, W - 2 * M, rowH); }
    else if (shade) { ctx.fillStyle = C.panel2; ctx.fillRect(M, y, W - 2 * M, rowH); }
    let x = M;
    cells.forEach((cell, i) => {
      const right = i >= 2;
      drawText(ctx, cell, right ? x + widths[i] - 14 : x + 14, y + rowH / 2 + 1, {
        size: fs, weight: head || i === 0 ? '700' : '400', color: head ? '#ffffff' : C.text, align: right ? 'right' : 'left',
      });
      x += widths[i];
    });
  };
  rowAt(heads, tableTop, true, false);
  rows.forEach((row, i) => rowAt(row, tableTop + (i + 1) * rowH, false, i % 2 === 1));
  ctx.strokeStyle = C.border;
  for (let i = 0; i <= rows.length + 1; i++) { ctx.beginPath(); ctx.moveTo(M, tableTop + i * rowH); ctx.lineTo(W - M, tableTop + i * rowH); ctx.stroke(); }
  let x = M;
  for (let i = 0; i <= 5; i++) { ctx.beginPath(); ctx.moveTo(x, tableTop); ctx.lineTo(x, tableTop + tableH); ctx.stroke(); x += widths[i] || 0; }
  drawText(ctx, 'Voltage = V(a) − V(b); current flows through the part from a to b; power: + absorbed, − supplied.', M, H - 44, { size: 17, weight: '400', color: C.muted });
  return canvas;
}

async function makeExport(kind) {
  if (state.parts.length === 0) throw new Error('the grid is empty, so there is nothing to export.');
  const C = EXPORT_COLORS;
  if (kind === 'results-pdf' && !(state.result && state.result.ok)) {
    throw new Error('there are no simulation results yet. Run a successful simulation first (press Run), then try Circuit + Results again.');
  }
  const snap = exportSnapshot();
  const diagram = drawCircuitCanvas({ ...snap, C, scale: 2 });

  if (kind === 'results-pdf') {
    const page = quickResultsPage(snap, diagram, C);
    const jpeg = canvasBytes(page, 'image/jpeg', 0.93);
    return { filename: 'dc-circuit-results.pdf', mime: 'application/pdf', bytes: buildPdf([{ width: page.width, height: page.height, jpeg }]) };
  }

  if (kind === 'diagram-png') {
    return { filename: 'dc-circuit-diagram.png', mime: 'image/png', bytes: canvasBytes(diagram, 'image/png') };
  }
  const blocks = reportBlocks(snap);
  if (kind === 'report-pdf') {
    const o = { width: PAGE_W, pageHeight: PAGE_H, C, diagram };
    const canvases = paintPages(layoutReport(blocks, o), o);
    const pages = canvases.map((c) => ({ width: c.width, height: c.height, jpeg: canvasBytes(c, 'image/jpeg', 0.92) }));
    return { filename: 'dc-circuit-analysis-report.pdf', mime: 'application/pdf', bytes: buildPdf(pages) };
  }
  throw new Error(`unknown export type "${kind}".`);
}

function downloadBytes(bytes, filename, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportAs(kind) {
  try {
    notify('Preparing the export…');
    const file = await makeExport(kind);
    downloadBytes(file.bytes, file.filename, file.mime);
    notify(`Saved ${file.filename}`);
  } catch (e) {
    notify(`Could not export: ${e.message}`, true);
  }
}

function setExportMenu(open) {
  els.exportMenu.hidden = !open;
  els.exportBtn.setAttribute('aria-expanded', String(open));
}


/* ==========================================================
   8. START-UP
   The workspace always opens EMPTY: nothing is loaded from storage and no circuit is
   added. Only the theme and the display-unit choices are remembered.
   ========================================================== */
function init() {
  els = {
    board: $('board'), world: $('world'), gridBg: $('grid-bg'), gridPattern: $('grid-pattern'), gridDot: $('grid-dot'),
    hint: $('hint'), props: $('props'), results: $('results'), toast: $('toast'), empty: $('empty-state'),
    undoBtn: $('undo-btn'), redoBtn: $('redo-btn'), stopBtn: $('stop-btn'), themeSelect: $('theme-select'),
    analysis: $('analysis'), exportBtn: $('export-btn'), exportMenu: $('export-menu'),
    testsBtn: $('tests-btn'), testsMenu: $('tests-menu'), fileInput: $('file-input'), unitGrid: $('unit-grid'),
  };
  layers = { parts: $('layer-parts'), anim: $('layer-anim'), badges: $('layer-badges'), overlay: $('layer-overlay') };

  /* toolbar and palette */
  document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
  $('run-btn').addEventListener('click', () => runSolver(true));
  els.stopBtn.addEventListener('click', stopSimulation);
  els.undoBtn.addEventListener('click', undo);
  els.redoBtn.addEventListener('click', redo);
  $('clear-btn').addEventListener('click', () => {
    if (state.parts.length === 0) return;
    pushHistory();
    replaceCircuit([]);
    setHint('Grid cleared. Undo (Ctrl+Z) brings the circuit back.');
  });
  $('save-btn').addEventListener('click', saveCircuit);
  $('open-btn').addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files[0];
    els.fileInput.value = '';
    openCircuitFile(file);
  });
  els.themeSelect.innerHTML = THEMES.map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
  els.themeSelect.addEventListener('change', () => applyTheme(els.themeSelect.value));

  /* export menu */
  /* component search: hides palette entries (and empty group headings) that do not match */
  const search = $('palette-search');
  const filterPalette = () => {
    const q = search.value.trim().toLowerCase();
    let heading = null, headingHasMatch = false, any = false;
    const closeHeading = () => { if (heading) heading.hidden = q !== '' && !headingHasMatch; };
    for (const el of $('palette').children) {
      if (el.classList.contains('group-label')) {
        closeHeading();
        heading = el; headingHasMatch = false; el.hidden = false;
      } else if (el.classList.contains('tool')) {
        const name = el.querySelector('.name').textContent.toLowerCase();
        const match = q === '' || name.includes(q) || el.dataset.tool.includes(q);
        el.hidden = !match;
        if (match) { headingHasMatch = true; any = true; }
      }
    }
    closeHeading();
    $('palette-empty').hidden = any;
  };
  search.addEventListener('input', filterPalette);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {                                       // choose the first match
      const first = [...document.querySelectorAll('#palette .tool')].find((b) => !b.hidden);
      if (first) { setTool(first.dataset.tool); search.blur(); }
    } else if (e.key === 'Escape' && search.value !== '') {
      search.value = ''; filterPalette(); e.stopPropagation();
    }
  });

  els.exportBtn.addEventListener('click', (e) => { e.stopPropagation(); setTestsMenu(false); setExportMenu(els.exportMenu.hidden); });
  els.exportMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-export]');
    if (!item) return;
    setExportMenu(false);
    exportAs(item.dataset.export);
  });

  /* test circuits menu (top-right): the only way a circuit appears without being built by hand */
  els.testsBtn.addEventListener('click', (e) => { e.stopPropagation(); setExportMenu(false); setTestsMenu(els.testsMenu.hidden); });
  els.testsMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.menu-item');
    if (!item) return;
    setTestsMenu(false);
    loadTestCircuit(Number(item.dataset.index));
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('.menu')) return;
    if (!els.testsMenu.hidden) setTestsMenu(false);
    if (!els.exportMenu.hidden) setExportMenu(false);
  });

  /* options tab */
  $('opt-auto').addEventListener('change', (e) => { state.options.autoSolve = e.target.checked; });
  $('opt-labels').addEventListener('change', (e) => { state.options.nodeLabels = e.target.checked; renderBadges(); });
  $('opt-vi').addEventListener('change', (e) => { state.options.showVI = e.target.checked; renderBadges(); });
  $('opt-grid').addEventListener('change', (e) => { state.options.grid = e.target.checked; els.gridBg.style.display = e.target.checked ? '' : 'none'; });
  $('opt-fit').addEventListener('click', fitView);
  $('opt-reset-view').addEventListener('click', () => { const { w, h } = boardSize(); state.view = { tx: w / 2, ty: h / 2, k: 1 }; applyView(); });

  /* zoom buttons */
  $('zoom-in').addEventListener('click', () => zoomCentre(1.25));
  $('zoom-out').addEventListener('click', () => zoomCentre(0.8));
  $('zoom-fit').addEventListener('click', fitView);

  /* properties panel (events are delegated because the panel is rebuilt) */
  els.props.addEventListener('change', (e) => {
    if (e.target.id === 'prop-name') commitName(e.target.value);
    else if (e.target.classList.contains('prop-number')) commitProp(e.target.dataset.key, e.target.value);
  });
  els.props.addEventListener('input', () => setPropError(''));
  els.props.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]');
    if (!action || state.selectedId === null) return;
    const id = state.selectedId;
    switch (action.dataset.action) {
      case 'rotate': rotatePart(id); break;
      case 'flip': flipPart(id); break;
      case 'delete': deletePart(id); break;
      case 'switch-open': setSwitch(id, false); break;
      case 'switch-close': setSwitch(id, true); break;
      default: break;
    }
  });

  /* board */
  els.board.addEventListener('pointerdown', onPointerDown);
  els.board.addEventListener('pointermove', onPointerMove);
  els.board.addEventListener('pointerup', onPointerUp);
  els.board.addEventListener('pointercancel', onPointerUp);
  els.board.addEventListener('pointerleave', () => {
    if (drag) return;
    state.hover = null;
    state.hoverPartId = null;
    renderParts();
    renderOverlay();
  });
  els.board.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (state.start) { state.start = null; setHint(TOOL_HINTS[state.tool]); renderOverlay(); }
    else if (state.tool !== 'select') setTool('select');
  });
  els.board.addEventListener('wheel', (e) => {
    e.preventDefault();
    const s = screenPoint(e);
    const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    zoomAt(s.x, s.y, Math.exp(-delta * 0.0015));
  }, { passive: false });
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  window.addEventListener('resize', applyView);

  /* remembered choices: theme (otherwise the system setting) and display units */
  loadUnitPrefs();
  buildUnitSettings();
  applyTheme(initialTheme());

  /* empty workspace */
  fitView();
  showTab('props');
  setTool('select');
  renderAll();
  renderProps();
  renderResults();
  renderAnalysis();
  updateHistoryButtons();
  updateRunButtons();
}

if (typeof document !== 'undefined') init();

/* lets the solver and helpers be tested from Node without a browser */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    solveCircuit, computeWireFlows, solveLinearSystem, parseValue, formatSI, formatPlain, formatEdit, tokenText, setUnitPref, unitPrefs,
    parseCircuitFile, serializeCircuit, state, addPart, TEST_CIRCUITS, specFromArray, opampPins, validOpampPins,
    kclOf, kvlOf, powerOf, viSpecsOf, stepsOf, analyzeCircuit, matrixLines, fmtNum, buildPdf, THEMES,
    analysisBlocks, resultBlocks, blocksToHtml, niceCeil, viModel, geometry, symbolShapes, symbolTexts, conduitsOf, propError, defaultProps,
    PROPS, UNIT_CHOICES, ELEMENT_TYPES, ALL_TYPES,
  };
}
