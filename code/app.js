/* ==========================================================
   DC Circuit Simulator - app.js

   1  Constants and helpers
   2  Solver            (pure maths: no DOM, can run in Node)
   2b Analysis          (pure: current division, KCL/KVL, power, V-I data, nodal steps)
   3  Test circuits     (10 built-in circuits with hand-calculated answers)
   4  State, history, save/load
   5  Drawing           (camera, SVG layers, symbols, particle animation)
   6  Panels            (properties, results, analysis, graphs, themes, menus)
   7  Interaction       (pointer, keyboard, buttons)
   7b Export            (PNG and PDF of the diagram and the report)
   8  Start-up
   ========================================================== */
'use strict';


/* ==========================================================
   1. CONSTANTS AND HELPERS
   ========================================================== */
const GRID = 50;                                   // world pixels between grid points
const ELEMENT_TYPES = ['vsource', 'isource', 'resistor', 'voltmeter', 'ammeter'];
const ALL_TYPES = [...ELEMENT_TYPES, 'wire', 'ground'];
const TWO_TERMINAL = [...ELEMENT_TYPES, 'wire'];

const TYPE_LABEL = {
  vsource: 'Voltage source', isource: 'Current source', resistor: 'Resistor',
  wire: 'Wire', ground: 'Ground', voltmeter: 'Voltmeter', ammeter: 'Ammeter',
};
const NAME_PREFIX = { vsource: 'V', isource: 'I', resistor: 'R', voltmeter: 'VM', ammeter: 'A' };
const VALUE_UNIT = { vsource: 'V', isource: 'A', resistor: 'Ω' };
const DEFAULT_VALUE = { vsource: 12, isource: 0.01, resistor: 1000 };
const FLIP_LABEL = {
  vsource: 'Reverse polarity', isource: 'Reverse direction',
  voltmeter: 'Swap + / − terminals', ammeter: 'Reverse direction',
};

const NAME_PATTERN = /^[^\s<>&"'`]{1,12}$/;
const FILE_FORMAT = 'dc-circuit-simulator';
const MAX_PARTS = 5000;
const MAX_COORD = 100000;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const samePoint = (p, q) => p.x === q.x && p.y === q.y;
const isAligned = (p, q) => p.x === q.x || p.y === q.y;
const pointKey = (p) => `${p.x},${p.y}`;

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

/* 0.006 -> "6 mA"  (for display) */
function formatSI(value, unit) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (!Number.isFinite(value)) return `${value < 0 ? '−' : ''}∞ ${unit}`;
  if (value === 0) return `0 ${unit}`;
  const [factor, prefix] = scaleSI(value);
  const text = String(parseFloat((value / factor).toPrecision(4))).replace('-', '−');
  return `${text} ${prefix}${unit}`;
}

/* 1000 -> "1k"  (for editing; parseValue reads it back) */
function formatPlain(value) {
  if (value === 0) return '0';
  const [factor, prefix] = scaleSI(value);
  return `${parseFloat((value / factor).toPrecision(6))}${prefix === 'µ' ? 'u' : prefix}`;
}

/* "4.7k", "10 mA", "2.2u", "1e3", "5 V"  ->  number (NaN if it cannot be read) */
function parseValue(text) {
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-zµμΩ]*)\s*$/.exec(String(text));
  if (!m) return NaN;
  const suffix = m[2].replace(/(ohms?|Ω|V|A)$/, '');
  if (!(suffix in SI_PARSE)) return NaN;
  const value = parseFloat(m[1]) * SI_PARSE[suffix];
  return Number.isFinite(value) ? value : NaN;
}


/* ==========================================================
   2. SOLVER
   Input : array of parts { id, type, name, value, a:{x,y}, b:{x,y} }
   Output: { ok:true, nodes, branches, ... }  or  { ok:false, error }

   Method: Modified Nodal Analysis (MNA)
     unknowns = voltage of every node except ground
              + one current for every voltage source and ammeter
     We build  A x = z  and solve it by LU decomposition.

   Sign conventions (used everywhere, including the UI):
     voltage of a part  = V(a) - V(b)
     current of a part  = current flowing THROUGH the part from a to b
     power of a part    = voltage * current  (positive = absorbs, negative = supplies)
     voltage source     : a is the + terminal
     current source     : the arrow points from a to b (it pushes current into b)
   ========================================================== */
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
    if (!(el.type in VALUE_UNIT)) continue;
    if (typeof el.value !== 'number' || !Number.isFinite(el.value)) return fail(`${el.name} has an invalid value.`);
    if (el.type === 'resistor' && !(el.value > 0)) {
      return fail(`${el.name} must have a resistance greater than 0 Ω. Use a wire for a 0 Ω connection.`);
    }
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

  // The netlist: every element with the node ids of its two terminals
  const netlist = elements.map((el) => {
    const item = { part: el, type: el.type, name: el.name, value: el.value, a: nodeIdOf(el.a), b: nodeIdOf(el.b) };
    nodes[item.a].touched.push(el.type);
    nodes[item.b].touched.push(el.type);
    return item;
  });

  // Remember which grid points belong to each node (for labels)
  const seen = new Set();
  for (const part of parts) {
    for (const p of [part.a, part.b]) {
      if (!p) continue;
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
    if (el.a !== el.b) continue;
    if (el.type === 'vsource') {
      return fail(`${el.name} is short-circuited: both terminals are on the same node.`);
    }
    if (el.type === 'resistor') warnings.push(`${el.name} is bypassed by a wire (both ends on the same node), so no current flows through it.`);
    if (el.type === 'isource') warnings.push(`${el.name} has both terminals on the same node, so it has no effect on the circuit.`);
    if (el.type === 'ammeter') warnings.push(`${el.name} is not in series with anything (both terminals on the same node), so it reads 0 A.`);
    if (el.type === 'voltmeter') warnings.push(`${el.name} has both terminals on the same node, so it reads 0 V.`);
  }

  // Loops made only of voltage sources / ammeters have no unique solution
  const vParent = nodes.map((_, i) => i);
  const vFind = (i) => {
    while (vParent[i] !== i) { vParent[i] = vParent[vParent[i]]; i = vParent[i]; }
    return i;
  };
  for (const el of netlist) {
    if ((el.type !== 'vsource' && el.type !== 'ammeter') || el.a === el.b) continue;
    const ra = vFind(el.a);
    const rb = vFind(el.b);
    if (ra === rb) {
      return fail(`${el.name} is in parallel with, or forms a loop with, other ideal voltage sources or ammeters. The currents are not uniquely defined. Add a resistor in series or remove one of them.`);
    }
    vParent[ra] = rb;
  }

  // Every node must reach ground through resistors, voltage sources or ammeters
  const adjacent = nodes.map(() => []);
  for (const el of netlist) {
    if (el.type === 'resistor' || el.type === 'vsource' || el.type === 'ammeter') {
      adjacent[el.a].push(el.b);
      adjacent[el.b].push(el.a);
    }
  }
  const reached = new Set([0]);
  const stack = [0];
  while (stack.length > 0) {
    for (const next of adjacent[stack.pop()]) {
      if (!reached.has(next)) { reached.add(next); stack.push(next); }
    }
  }
  const cutOff = nodes.filter((n) => !reached.has(n.id) && n.touched.some((t) => t !== 'voltmeter'));
  if (cutOff.length > 0) {
    const names = cutOff.map((n) => n.name).join(', ');
    return fail(`No path to ground for node ${names}. A node that is cut off from the rest of the circuit, or held only by current sources, has no defined voltage. Connect it through a resistor or voltage source.`);
  }
  for (const el of netlist) {
    if (el.type === 'voltmeter' && (!reached.has(el.a) || !reached.has(el.b))) {
      warnings.push(`${el.name} has a terminal that is not connected to the circuit, so it has no reading.`);
    }
  }

  /* --- Step 4: build the MNA system A x = z --- */
  const index = new Array(nodes.length).fill(-1);       // node id -> matrix row (-1 = ground or unused)
  let N = 0;
  nodes.forEach((n) => { if (n.id !== 0 && reached.has(n.id)) index[n.id] = N++; });

  const vDefined = netlist.filter((el) => (el.type === 'vsource' || el.type === 'ammeter') && el.a !== el.b);
  const size = N + vDefined.length;
  const A = Array.from({ length: size }, () => new Array(size).fill(0));
  const z = new Array(size).fill(0);
  const add = (r, c, v) => { if (r >= 0 && c >= 0) A[r][c] += v; };

  for (const el of netlist) {
    const ia = index[el.a];
    const ib = index[el.b];
    if (el.type === 'resistor') {                      // conductance stamp
      const g = 1 / el.value;
      add(ia, ia, g); add(ib, ib, g); add(ia, ib, -g); add(ib, ia, -g);
    } else if (el.type === 'isource') {                // takes I out of a, puts it into b
      if (ia >= 0) z[ia] -= el.value;
      if (ib >= 0) z[ib] += el.value;
    }
  }
  vDefined.forEach((el, j) => {                        // V(a) - V(b) = E, plus the branch current in KCL
    const col = N + j;
    const ia = index[el.a];
    const ib = index[el.b];
    add(ia, col, 1); add(col, ia, 1);
    add(ib, col, -1); add(col, ib, -1);
    z[col] = el.type === 'vsource' ? el.value : 0;
  });

  /* --- Step 5: solve --- */
  const x = solveLinearSystem(A, z);
  if (!x) {
    return fail('This circuit has no unique solution. Check for voltage sources in parallel, or parts of the circuit with no connection to ground.');
  }

  /* --- Step 6: unpack results --- */
  const voltage = nodes.map((n) => (n.id === 0 ? 0 : index[n.id] >= 0 ? x[index[n.id]] : NaN));
  const raw = netlist.map((el) => {
    const v = voltage[el.a] - voltage[el.b];
    let i = 0;
    if (el.type === 'resistor') i = v / el.value;                                  // Ohm's law
    else if (el.type === 'isource') i = el.value;
    else if (el.type === 'vsource' || el.type === 'ammeter') {
      i = el.a === el.b ? 0 : x[N + vDefined.indexOf(el)];
    }
    return { el, v: el.a === el.b ? 0 : v, i };
  });

  // Remove floating-point dust (relative to the biggest value in this circuit)
  const finiteV = voltage.filter(Number.isFinite).map(Math.abs);
  const maxV = Math.max(0, ...finiteV);
  const maxI = Math.max(0, ...raw.map((r) => Math.abs(r.i)));
  const cleanV = (v) => (Number.isFinite(v) ? (Math.abs(v) <= 1e-12 * maxV ? 0 : v) : null);
  const cleanI = (i) => (Math.abs(i) <= 1e-12 * maxI ? 0 : i);
  nodes.forEach((n) => { n.voltage = cleanV(voltage[n.id]); n.solved = n.id === 0 || index[n.id] >= 0; });

  const branches = raw.map(({ el, v, i }) => {
    const voltageAcross = cleanV(v);
    const current = cleanI(i);
    return {
      partId: el.part.id, type: el.type, name: el.name, value: el.value,
      a: el.a, b: el.b,
      voltage: voltageAcross,
      current,
      power: voltageAcross === null ? 0 : voltageAcross * current,   // absorbed (+) or supplied (-)
    };
  });

  // Power bookkeeping (supplied and absorbed must match)
  let powerSupplied = 0;
  let powerAbsorbed = 0;
  for (const b of branches) {
    if (b.power < 0) powerSupplied -= b.power;
    else powerAbsorbed += b.power;
  }

  // Equivalent resistance as seen by the source: only meaningful with exactly one source
  const sources = branches.filter((b) => b.type === 'vsource' || b.type === 'isource');
  let equivalentResistance = null;
  let sourceCurrent = null;
  if (sources.length === 1) {
    const s = sources[0];
    const vs = Math.abs(s.voltage);
    const is = Math.abs(s.current);
    sourceCurrent = is;
    if (is === 0) equivalentResistance = vs === 0 ? null : Infinity;
    else equivalentResistance = vs / is;
  }

  // The equations themselves, so the Analysis tab can explain the calculation
  const labels = new Array(size);
  nodes.forEach((n) => { if (index[n.id] >= 0) labels[index[n.id]] = `V(${n.name})`; });
  vDefined.forEach((el, j) => { labels[N + j] = `I(${el.name})`; });

  return {
    ok: true, nodes, branches, warnings,
    equivalentResistance, sourceCurrent, powerSupplied, powerAbsorbed,
    currentEpsilon: 1e-9 * maxI,
    mna: { A, z, x, labels, N, size },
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
    addInject(part.b, br.current);        // current leaves the part at b, into the wiring
    addInject(part.a, -br.current);       // and is drawn from the wiring at a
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
   Current division, KCL and KVL checks, power analysis,
   V-I data and the step-by-step nodal explanation.
   ========================================================== */
const percentText = (fraction) => `${(fraction * 100).toFixed(1)}%`;
const sumKey = (list, key) => list.reduce((sum, item) => sum + item[key], 0);
const CIRCUIT_TYPES = ['vsource', 'isource', 'resistor'];        // parts that shape the circuit

/* Current that LEAVES a node into a branch (negative = the branch feeds the node) */
function leavingCurrent(branch, nodeId) {
  let leaving = 0;
  if (branch.a === nodeId) leaving += branch.current;
  if (branch.b === nodeId) leaving -= branch.current;
  return leaving;
}

/* --- current division at junctions ---
   A junction is a node where at least three current-carrying branches meet.
   Every branch gets its share of the total current through the node. */
function junctionsOf(result) {
  const out = [];
  for (const node of result.nodes) {
    if (!node.solved) continue;
    const inflows = [];
    const outflows = [];
    for (const b of result.branches) {
      if (b.type === 'voltmeter' || b.a === b.b || b.current === 0 || Math.abs(b.current) <= result.currentEpsilon) continue;
      const leaving = leavingCurrent(b, node.id);
      if (leaving === 0) continue;
      (leaving > 0 ? outflows : inflows).push({ name: b.name, current: Math.abs(leaving) });
    }
    if (inflows.length + outflows.length < 3) continue;
    const through = Math.max(sumKey(inflows, 'current'), sumKey(outflows, 'current'));
    [...inflows, ...outflows].forEach((f) => { f.percent = f.current / through; });
    out.push({ node: node.id, name: node.name, total: through, inflows, outflows });
  }
  return out;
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
   of each part is taken from its own law (R x I for resistors, E for voltage
   sources, 0 for ammeters), so the check is independent of the node voltages. */
function kvlOf(result) {
  const edges = result.branches.filter((b) => b.type !== 'voltmeter' && b.a !== b.b);
  const lawDrop = (b) => {
    if (b.type === 'resistor') return b.current * b.value;
    if (b.type === 'vsource') return b.value;
    if (b.type === 'ammeter') return 0;
    return b.voltage;                                   // current source: no law, use the solved voltage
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
  let resistive = 0;
  let charging = 0;
  for (const r of rows) {
    if (r.power < 0) supplied -= r.power; else absorbed += r.power;
    if (r.type === 'resistor') resistive += r.power;
    else if (r.power > 0) charging += r.power;
  }
  for (const r of rows) {
    r.role = r.power < 0 ? 'supplies' : r.power > 0 ? 'absorbs' : 'idle';
    r.share = r.power < 0 ? (supplied ? -r.power / supplied : 0) : (absorbed ? r.power / absorbed : 0);
  }
  const imbalance = supplied - absorbed;
  return {
    rows, supplied, absorbed, resistive, charging, imbalance,
    efficiency: supplied > 0 ? resistive / supplied : null,
    balanced: Math.abs(imbalance) <= 1e-9 * Math.max(supplied, absorbed, 1e-18),
  };
}

/* --- V-I characteristics: one graph spec per component --- */
function viSpecsOf(result) {
  return result.branches
    .filter((b) => CIRCUIT_TYPES.includes(b.type))
    .map((b) => ({ kind: 'vi', name: b.name, type: b.type, value: b.value, voltage: b.voltage, current: b.current, w: 340, h: 215 }));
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

function stepsOf(result, kcl, kvl, power) {
  const { nodes, branches, mna } = result;
  const solved = nodes.filter((n) => n.solved);
  const vlabel = (id) => (id === 0 ? 'GND' : `V(${nodes[id].name})`);
  const vtext = (id) => formatSI(nodes[id].voltage, 'V');
  const real = branches.filter((b) => b.type !== 'voltmeter');
  const steps = [];

  /* 1. nodes */
  const attached = nodes.map(() => []);
  for (const b of real) { attached[b.a].push(b.name); if (b.b !== b.a) attached[b.b].push(b.name); }
  steps.push({
    title: 'Identify the nodes and choose the reference',
    text: [`Grid points joined by wires form one electrical node. This circuit has ${solved.length} nodes. GND is the 0 V reference, so ${mna.N} node voltage${mna.N === 1 ? ' is' : 's are'} unknown.`],
    mono: solved.map((n) => `${n.name.padEnd(4)} ${n.id === 0 ? '(reference, 0 V)  ' : ''}connects: ${attached[n.id].join(', ') || '-'}`),
  });

  /* 2. components */
  const compLines = branches.map((b) => {
    const ends = `${nodes[b.a].name} → ${nodes[b.b].name}`;
    switch (b.type) {
      case 'resistor': return `${b.name} = ${formatSI(b.value, 'Ω')}   (${ends})   conductance G = 1/R = ${formatSI(1 / b.value, 'S')}`;
      case 'vsource': return `${b.name} = ${formatSI(b.value, 'V')}   (+ at ${nodes[b.a].name}, − at ${nodes[b.b].name})   adds the unknown current I(${b.name})`;
      case 'isource': return `${b.name} = ${formatSI(b.value, 'A')}   (arrow from ${nodes[b.a].name} to ${nodes[b.b].name})   known current`;
      case 'ammeter': return `${b.name}   ideal ammeter, 0 V drop (${ends})   acts as a 0 V source: unknown current I(${b.name})`;
      default: return `${b.name}   ideal voltmeter between ${nodes[b.a].name} and ${nodes[b.b].name}   draws no current`;
    }
  });
  steps.push({
    title: 'List the components',
    text: ['Each resistor contributes a conductance. Voltage sources and ammeters add one unknown current each. Current sources are known values.'],
    mono: compLines,
  });

  /* 3. equations */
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
      if (b.type === 'resistor') {
        const other = side === 'a' ? b.b : b.a;
        const g = formatSI(1 / b.value, 'S');
        terms.push({ neg: false, text: other === 0 ? `${g}·${vlabel(n.id)}` : `${g}·(${vlabel(n.id)} − ${vlabel(other)})` });
      } else if (b.type === 'vsource' || b.type === 'ammeter') {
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
    if ((b.type !== 'vsource' && b.type !== 'ammeter') || b.a === b.b) continue;
    let lhs;
    if (b.a !== 0 && b.b !== 0) lhs = `${vlabel(b.a)} − ${vlabel(b.b)}`;
    else if (b.b === 0) lhs = vlabel(b.a);
    else lhs = `−${vlabel(b.b)}`;
    eq.push(`${b.name}:  ${lhs} = ${formatSI(b.type === 'vsource' ? b.value : 0, 'V')}`);
  }
  steps.push({
    title: 'Write the equations',
    text: ['At every node other than GND the currents leaving the node add up to zero (KCL). Current sources move to the right-hand side. Each voltage source or ammeter adds one voltage equation.'],
    mono: eq,
  });

  /* 4. matrix */
  steps.push({
    title: 'Put the equations in matrix form  A · x = z',
    text: mna.size <= 8
      ? ['The first rows are the KCL equations (right-hand side in amperes). The last rows are the voltage equations (volts).']
      : [`The system is ${mna.size} × ${mna.size}, which is too large to print here.`],
    mono: mna.size <= 8 ? matrixLines(mna) : [],
  });

  /* 5. solution */
  const solution = [];
  mna.labels.forEach((label, i) => {
    if (label.startsWith('V(')) {
      const node = nodes.find((n) => `V(${n.name})` === label);
      solution.push(`${label} = ${formatSI(node.voltage, 'V')}`);
    } else {
      const b = branches.find((x) => `I(${x.name})` === label);
      const note = b.type === 'vsource' ? (b.current < 0 ? '  (negative: the source delivers current from its + terminal)' : '  (positive: the source absorbs current)') : '';
      solution.push(`${label} = ${formatSI(b.current, 'A')}${note}`);
    }
  });
  steps.push({
    title: 'Solve the system',
    text: ['LU decomposition with pivoting solves the matrix equation. The solution is:'],
    mono: solution,
  });

  /* 6. branch quantities */
  const back = [];
  for (const b of branches) {
    if (b.type === 'resistor') {
      back.push(`I(${b.name}) = (${vlabel(b.a)} − ${vlabel(b.b)}) / ${b.name} = (${vtext(b.a)} − ${vtext(b.b)}) / ${formatSI(b.value, 'Ω')} = ${formatSI(b.current, 'A')}`);
    } else if (b.type === 'voltmeter') {
      back.push(`${b.name} = ${vlabel(b.a)} − ${vlabel(b.b)} = ${b.voltage === null ? 'not connected' : formatSI(b.voltage, 'V')}`);
    } else if (b.type === 'isource') {
      back.push(`V(${b.name}) = ${vlabel(b.a)} − ${vlabel(b.b)} = ${formatSI(b.voltage, 'V')}   (I = ${formatSI(b.current, 'A')} is given)`);
    } else {
      back.push(`I(${b.name}) = ${formatSI(b.current, 'A')}   (from the solution)`);
    }
  }
  steps.push({ title: 'Find the branch currents and voltages', text: ['Currents follow from Ohm\'s law and the node voltages.'], mono: back });

  /* 7. power */
  steps.push({
    title: 'Calculate the power',
    text: ['P = V × I for each part, with V = V(a) − V(b) and I flowing from a to b. Positive power is absorbed, negative power is supplied.'],
    mono: branches.filter((b) => CIRCUIT_TYPES.includes(b.type)).map((b) =>
      `P(${b.name}) = (${formatSI(b.voltage, 'V')}) × (${formatSI(b.current, 'A')}) = ${formatSI(b.power, 'W')}`),
  });

  /* 8. verification */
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
    junctions: junctionsOf(result), kcl, kvl, power,
    vi: viSpecsOf(result),
    steps: stepsOf(result, kcl, kvl, power),
  };
}


/* ==========================================================
   3. TEST CIRCUITS
   Each part is [type, x1, y1, x2, y2, value]  (ground: [type, x, y]).
   For a voltage source the first point is +, for a current source the arrow goes
   from the first point to the second. Resistors, meters and sources are named in
   the order they are listed (R1, R2, ... V1, ... ).
   ========================================================== */
const TEST_CIRCUITS = [
  {
    title: 'Series resistors',
    description: '12 V source with R1 = 1 kΩ, R2 = 2 kΩ and R3 = 3 kΩ in series.',
    expected: 'I = 2 mA in every resistor; VR1 = 2 V, VR2 = 4 V, VR3 = 6 V; Req = 6 kΩ; N1 = 12 V, N2 = 10 V, N3 = 6 V.',
    parts: [
      ['vsource', 2, 4, 2, 6, 12],
      ['wire', 2, 4, 2, 2], ['wire', 2, 2, 4, 2],
      ['resistor', 4, 2, 7, 2, 1000], ['resistor', 7, 2, 10, 2, 2000],
      ['wire', 10, 2, 12, 2], ['resistor', 12, 2, 12, 5, 3000],
      ['wire', 12, 5, 12, 6], ['wire', 12, 6, 2, 6],
      ['ground', 2, 6],
    ],
  },
  {
    title: 'Parallel resistors',
    description: '12 V source across R1 = 1 kΩ, R2 = 2 kΩ and R3 = 3 kΩ in parallel.',
    expected: 'I1 = 12 mA, I2 = 6 mA, I3 = 4 mA; total 22 mA; Req = 545.5 Ω; every resistor has 12 V across it.',
    parts: [
      ['vsource', 2, 4, 2, 6, 12],
      ['wire', 2, 4, 2, 2], ['wire', 2, 2, 4, 2], ['wire', 4, 2, 7, 2], ['wire', 7, 2, 10, 2],
      ['resistor', 4, 2, 4, 6, 1000], ['resistor', 7, 2, 7, 6, 2000], ['resistor', 10, 2, 10, 6, 3000],
      ['wire', 2, 6, 4, 6], ['wire', 4, 6, 7, 6], ['wire', 7, 6, 10, 6],
      ['ground', 2, 6],
    ],
  },
  {
    title: 'Series-parallel',
    description: '12 V source, R1 = 1 kΩ in series with R2 = 2 kΩ in parallel with R3 = 2 kΩ.',
    expected: 'Req = 2 kΩ; total current 6 mA; VR1 = 6 V; the parallel pair has 6 V across it and carries 3 mA in each resistor.',
    parts: [
      ['vsource', 2, 4, 2, 6, 12],
      ['wire', 2, 4, 2, 2], ['wire', 2, 2, 4, 2],
      ['resistor', 4, 2, 7, 2, 1000],
      ['wire', 7, 2, 9, 2], ['wire', 9, 2, 11, 2],
      ['resistor', 9, 2, 9, 6, 2000], ['resistor', 11, 2, 11, 6, 2000],
      ['wire', 2, 6, 9, 6], ['wire', 9, 6, 11, 6],
      ['ground', 2, 6],
    ],
  },
  {
    title: 'Wheatstone bridge (balanced)',
    description: '10 V bridge: R1 = 1 kΩ, R2 = 2 kΩ (left arm), R3 = 2 kΩ, R4 = 4 kΩ (right arm), bridge R5 = 1 kΩ.',
    expected: 'Both middle nodes are at 6.667 V, so the bridge current I(R5) = 0; total current 5 mA; Req = 2 kΩ.',
    parts: [
      ['vsource', 2, 4, 2, 6, 10],
      ['wire', 2, 4, 2, 2], ['wire', 2, 2, 5, 2], ['wire', 5, 2, 11, 2],
      ['wire', 2, 6, 2, 8], ['wire', 2, 8, 5, 8], ['wire', 5, 8, 11, 8],
      ['resistor', 5, 2, 5, 5, 1000], ['resistor', 5, 5, 5, 8, 2000],
      ['resistor', 11, 2, 11, 5, 2000], ['resistor', 11, 5, 11, 8, 4000],
      ['resistor', 5, 5, 11, 5, 1000],
      ['ground', 2, 8],
    ],
  },
  {
    title: 'Wheatstone bridge (unbalanced)',
    description: '10 V bridge: R1 = 1 kΩ, R2 = 2 kΩ (left arm), R3 = 3 kΩ, R4 = 4 kΩ (right arm), bridge R5 = 2 kΩ.',
    expected: 'Left middle node 6.522 V, right middle node 6.087 V; I(R5) = 0.2174 mA (left to right); total current 4.783 mA; Req = 2.091 kΩ.',
    parts: [
      ['vsource', 2, 4, 2, 6, 10],
      ['wire', 2, 4, 2, 2], ['wire', 2, 2, 5, 2], ['wire', 5, 2, 11, 2],
      ['wire', 2, 6, 2, 8], ['wire', 2, 8, 5, 8], ['wire', 5, 8, 11, 8],
      ['resistor', 5, 2, 5, 5, 1000], ['resistor', 5, 5, 5, 8, 2000],
      ['resistor', 11, 2, 11, 5, 3000], ['resistor', 11, 5, 11, 8, 4000],
      ['resistor', 5, 5, 11, 5, 2000],
      ['ground', 2, 8],
    ],
  },
  {
    title: 'Two voltage sources',
    description: 'V1 = 12 V through R1 = 1 kΩ and V2 = 6 V through R2 = 2 kΩ feed one node, which goes to ground through R3 = 3 kΩ.',
    expected: 'Middle node = 8.182 V; I(R1) = 3.818 mA, I(R2) = 1.091 mA flowing INTO V2, I(R3) = 2.727 mA.',
    parts: [
      ['vsource', 2, 4, 2, 6, 12], ['vsource', 12, 4, 12, 6, 6],
      ['wire', 2, 4, 2, 2], ['resistor', 2, 2, 5, 2, 1000],
      ['wire', 5, 2, 7, 2], ['wire', 7, 2, 9, 2], ['resistor', 12, 2, 9, 2, 2000],
      ['wire', 12, 4, 12, 2],
      ['resistor', 7, 2, 7, 6, 3000],
      ['wire', 2, 6, 7, 6], ['wire', 7, 6, 12, 6],
      ['ground', 7, 6],
    ],
  },
  {
    title: 'Current source with parallel resistors',
    description: '10 mA current source driving R1 = 1 kΩ in parallel with R2 = 4 kΩ.',
    expected: 'Node voltage = 8 V; I(R1) = 8 mA, I(R2) = 2 mA; powers 64 mW and 16 mW; the source supplies 80 mW.',
    parts: [
      ['isource', 2, 6, 2, 4, 0.01],
      ['wire', 2, 4, 2, 2], ['wire', 2, 2, 6, 2], ['wire', 6, 2, 10, 2],
      ['resistor', 6, 2, 6, 6, 1000], ['resistor', 10, 2, 10, 6, 4000],
      ['wire', 2, 6, 6, 6], ['wire', 6, 6, 10, 6],
      ['ground', 2, 6],
    ],
  },
  {
    title: 'Voltage and current source together',
    description: '12 V source and R1 = 1 kΩ feed a node; a 2 mA current source also pushes current into it; R2 = 2 kΩ goes to ground.',
    expected: 'Node voltage = 9.333 V; I(R1) = 2.667 mA; I(R2) = 4.667 mA (2.667 mA + 2 mA).',
    parts: [
      ['vsource', 2, 4, 2, 6, 12],
      ['wire', 2, 4, 2, 2], ['resistor', 2, 2, 5, 2, 1000], ['wire', 5, 2, 8, 2],
      ['resistor', 8, 2, 8, 6, 2000],
      ['isource', 11, 6, 11, 4, 0.002], ['wire', 11, 4, 11, 2], ['wire', 11, 2, 8, 2],
      ['wire', 2, 6, 8, 6], ['wire', 8, 6, 11, 6],
      ['ground', 2, 6],
    ],
  },
  {
    title: 'Two-stage ladder network',
    description: '10 V source, series R1 = 1 kΩ and R2 = 1 kΩ, shunt R3 = 2 kΩ and R4 = 2 kΩ to ground.',
    expected: 'Req = 2.2 kΩ; total current 4.545 mA; N1 = 5.455 V, N2 = 3.636 V; I(R2) = 1.818 mA, I(R3) = 2.727 mA.',
    parts: [
      ['vsource', 2, 4, 2, 6, 10],
      ['wire', 2, 4, 2, 2], ['resistor', 2, 2, 5, 2, 1000], ['wire', 5, 2, 7, 2],
      ['resistor', 7, 2, 10, 2, 1000],
      ['resistor', 7, 2, 7, 6, 2000], ['resistor', 10, 2, 10, 6, 2000],
      ['wire', 2, 6, 7, 6], ['wire', 7, 6, 10, 6],
      ['ground', 2, 6],
    ],
  },
  {
    title: 'Ammeter and voltmeter',
    description: '9 V source, R1 = 1 kΩ and R2 = 2 kΩ in series. Ammeter A1 is in series; voltmeter VM1 is across R2.',
    expected: 'A1 reads 3 mA; VM1 reads 6 V; VR1 = 3 V; Req = 3 kΩ.',
    parts: [
      ['vsource', 2, 4, 2, 6, 9],
      ['wire', 2, 4, 2, 2], ['resistor', 2, 2, 5, 2, 1000], ['ammeter', 5, 2, 7, 2], ['wire', 7, 2, 9, 2],
      ['resistor', 9, 2, 9, 6, 2000], ['wire', 9, 2, 11, 2], ['voltmeter', 11, 2, 11, 6],
      ['wire', 9, 6, 11, 6], ['wire', 2, 6, 9, 6],
      ['ground', 2, 6],
    ],
  },
];

/* The circuit shown when the app opens: 12 V source and two 1 kΩ resistors in series */
const START_CIRCUIT = [
  ['vsource', 3, 3, 3, 5, 12],
  ['wire', 3, 3, 3, 2], ['wire', 3, 2, 5, 2],
  ['resistor', 5, 2, 8, 2, 1000],
  ['wire', 8, 2, 11, 2], ['wire', 11, 2, 11, 3],
  ['resistor', 11, 3, 11, 5, 1000],
  ['wire', 11, 5, 11, 6], ['wire', 11, 6, 3, 6], ['wire', 3, 6, 3, 5],
  ['ground', 3, 6],
];

function specFromArray(item) {
  const [type, x1, y1, x2, y2, value] = item;
  if (type === 'ground') return { type, a: { x: x1, y: y1 }, b: null };
  return { type, a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, value };
}


/* ==========================================================
   4. STATE, HISTORY, SAVE / LOAD
   ========================================================== */
const state = {
  parts: [],                       // { id, type, name, value, a:{x,y}, b:{x,y}|null }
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
  options: { autoSolve: false, nodeLabels: true, grid: true, junctions: false },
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

function addPart({ type, a, b, value, name }) {
  const part = { id: state.nextId++, type, a: { x: a.x, y: a.y }, b: b ? { x: b.x, y: b.y } : null };
  if (type in VALUE_UNIT) part.value = value;
  if (type in NAME_PREFIX) part.name = name || nextName(type);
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
  const parts = state.parts.map(({ type, name, value, a, b }) => {
    const out = { type, a };
    if (b) out.b = b;
    if (name !== undefined) out.name = name;
    if (value !== undefined) out.value = value;
    return out;
  });
  return JSON.stringify({ format: FILE_FORMAT, version: 2, parts }, null, 2);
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
  const pairs = new Set();
  return data.parts.map((p, i) => {
    const where = `Part ${i + 1}`;
    if (!p || !ALL_TYPES.includes(p.type)) throw new Error(`${where} has an unknown type.`);
    const a = readPoint(p.a, where);
    let b = null;
    if (p.type !== 'ground') {
      b = readPoint(p.b, where);
      if (samePoint(a, b)) throw new Error(`${where} has both ends on the same point.`);
      if (!isAligned(a, b)) throw new Error(`${where} is not horizontal or vertical.`);
      const pair = [pointKey(a), pointKey(b)].sort().join('|');
      if (pairs.has(pair)) throw new Error(`${where} duplicates another part between the same two points.`);
      pairs.add(pair);
    }
    let value;
    if (p.type in VALUE_UNIT) {
      value = p.value;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${where} has an invalid value.`);
      if (p.type === 'resistor' && !(value > 0)) throw new Error(`${where} is a resistor with a resistance that is not above 0.`);
    }
    let name;
    if (p.type in NAME_PREFIX) {
      name = typeof p.name === 'string' ? p.name.trim() : '';
      if (!NAME_PATTERN.test(name)) throw new Error(`${where} has an invalid name.`);
      if (names.has(name.toLowerCase())) throw new Error(`The name "${name}" is used twice.`);
      names.add(name.toLowerCase());
    }
    return { type: p.type, a, b, value, name };
  });
}

/* Replace the whole circuit (used by Reset, test circuits and Open) */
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

function zoomAt(sx, sy, factor) {
  const v = state.view;
  const k = clamp(v.k * factor, 0.3, 3);
  const ratio = k / v.k;
  v.tx = sx - (sx - v.tx) * ratio;
  v.ty = sy - (sy - v.ty) * ratio;
  v.k = k;
  applyView();
}

function fitView() {
  const { w, h } = boardSize();
  if (state.parts.length === 0) {
    state.view = { tx: w / 2, ty: h / 2, k: 1 };
    applyView();
    return;
  }
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const part of state.parts) {
    for (const p of [part.a, part.b]) {
      if (!p) continue;
      const px = toPixel(p);
      minX = Math.min(minX, px.x); maxX = Math.max(maxX, px.x);
      minY = Math.min(minY, px.y); maxY = Math.max(maxY, px.y + (part.type === 'ground' ? 30 : 0));
    }
  }
  const pad = 90;
  const k = clamp(Math.min(w / (maxX - minX + 2 * pad), h / (maxY - minY + 2 * pad)), 0.4, 1.3);
  state.view = { k, tx: w / 2 - ((minX + maxX) / 2) * k, ty: h / 2 - ((minY + maxY) / 2) * k };
  applyView();
}

/* --- geometry and labels --- */
function geometry(part) {
  const A = toPixel(part.a);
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

/* half-length of the symbol body along the part (the rest is lead wire) */
function bodyHalf(type, len) {
  if (type === 'resistor') return Math.min(60, len - 16) / 2;
  if (type === 'vsource') return 5;
  return 15;
}

function partLabel(part, branchByPart = state.branchByPart) {
  const br = branchByPart.get(part.id);
  if (part.type === 'voltmeter') return br ? `${part.name} = ${formatSI(br.voltage, 'V')}` : part.name;
  if (part.type === 'ammeter') return br ? `${part.name} = ${formatSI(br.current, 'A')}` : part.name;
  return `${part.name} = ${formatSI(part.value, VALUE_UNIT[part.type])}`;
}

function drawGroundSymbol(g, P) {
  svgEl('line', { x1: P.x, y1: P.y, x2: P.x, y2: P.y + 12 }, g);
  svgEl('line', { x1: P.x - 14, y1: P.y + 12, x2: P.x + 14, y2: P.y + 12 }, g);
  svgEl('line', { x1: P.x - 9, y1: P.y + 18, x2: P.x + 9, y2: P.y + 18 }, g);
  svgEl('line', { x1: P.x - 4, y1: P.y + 24, x2: P.x + 4, y2: P.y + 24 }, g);
}

/* Symbols are drawn horizontally inside a rotated group, so one code path covers all directions */
function drawTwoTerminal(g, part, ghost) {
  const geo = geometry(part);
  const { len, cx, cy, ux, uy, horizontal } = geo;
  const half = len / 2;
  const h = bodyHalf(part.type, len);
  const body = svgEl('g', { transform: `translate(${cx} ${cy}) rotate(${geo.angle})` }, g);

  svgEl('line', { x1: -half, y1: 0, x2: -h, y2: 0 }, body);
  svgEl('line', { x1: h, y1: 0, x2: half, y2: 0 }, body);

  if (part.type === 'resistor') {
    const pts = [[-h, 0]];
    const steps = 6;
    for (let i = 0; i < steps; i++) pts.push([-h + ((2 * h) * (i + 0.5)) / steps, i % 2 === 0 ? -9 : 9]);
    pts.push([h, 0]);
    svgEl('polyline', { points: pts.map((p) => p.join(',')).join(' ') }, body);
  } else if (part.type === 'vsource') {
    svgEl('line', { x1: -5, y1: -15, x2: -5, y2: 15 }, body);                         // long plate = +
    svgEl('line', { x1: 5, y1: -8, x2: 5, y2: 8, class: 'plate-short' }, body);       // short plate = -
  } else {
    svgEl('circle', { cx: 0, cy: 0, r: 15, class: 'sym' }, body);
    if (part.type === 'isource') {
      svgEl('line', { x1: -9, y1: 0, x2: 9, y2: 0 }, body);
      svgEl('polyline', { points: '3,-5 9,0 3,5' }, body);                            // arrow a -> b
    } else {
      const letter = svgEl('text', { x: cx, y: cy, class: 'meter-letter', 'text-anchor': 'middle' }, g);
      letter.textContent = part.type === 'voltmeter' ? 'V' : 'A';
    }
  }

  // polarity signs (drawn unrotated, beside the symbol)
  if (part.type === 'vsource' || part.type === 'voltmeter' || part.type === 'ammeter') {
    const along = part.type === 'vsource' ? 14 : 24;
    const side = part.type === 'vsource' ? 24 : 20;
    const off = horizontal ? { x: 0, y: side } : { x: -side, y: 0 };
    const plus = svgEl('text', { x: cx - ux * along + off.x, y: cy - uy * along + off.y, class: 'sign', 'text-anchor': 'middle' }, g);
    plus.textContent = '+';
    if (part.type === 'vsource') {
      const minus = svgEl('text', { x: cx + ux * along + off.x, y: cy + uy * along + off.y, class: 'sign', 'text-anchor': 'middle' }, g);
      minus.textContent = '\u2212';
    }
  }

  if (!ghost && part.name) {
    const label = svgEl('text', horizontal
      ? { x: cx, y: cy - 28, class: 'label', 'text-anchor': 'middle' }
      : { x: cx + 26, y: cy, class: 'label', 'text-anchor': 'start' }, g);
    label.textContent = partLabel(part);
  }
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
    drawGroundSymbol(g, toPixel(part.a));
  } else {
    drawTwoTerminal(g, part, ghost);
  }
}

function drawHalo(parent, part) {
  const A = toPixel(part.a);
  if (part.type === 'ground') {
    svgEl('circle', { cx: A.x, cy: A.y + 12, r: 24, class: 'halo' }, parent);
  } else {
    const B = toPixel(part.b);
    svgEl('line', { x1: A.x, y1: A.y, x2: B.x, y2: B.y, class: 'halo' }, parent);
  }
}

function renderParts() {
  const layer = layers.parts;
  layer.replaceChildren();
  const selected = getPart(state.selectedId);
  if (selected) drawHalo(layer, selected);
  for (const part of state.parts) drawPart(layer, part);

  // dots where parts end, so connections are easy to see
  const done = new Set();
  for (const part of state.parts) {
    if (part.type === 'ground') continue;
    for (const p of [part.a, part.b]) {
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
      const h = bodyHalf(part.type, geo.len);
      add(geo.A, { x: geo.cx - geo.ux * h, y: geo.cy - geo.uy * h }, br.current);     // lead at a
      add({ x: geo.cx + geo.ux * h, y: geo.cy + geo.uy * h }, geo.B, br.current);     // lead at b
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

function drawArrow(layer, conduit) {
  const mx = (conduit.P.x + conduit.Q.x) / 2;
  const my = (conduit.P.y + conduit.Q.y) / 2;
  const { ux, uy } = conduit;
  const nx = -uy;
  const ny = ux;
  const pts = [
    [mx + ux * 7, my + uy * 7],                                   // tip
    [mx - ux * 5 + nx * 6, my - uy * 5 + ny * 6],
    [mx - ux * 2, my - uy * 2],                                   // notch
    [mx - ux * 5 - nx * 6, my - uy * 5 - ny * 6],
  ];
  svgEl('polygon', { points: pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '), class: 'flow-arrow' }, layer);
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

/* --- node voltage badges and junction (current division) labels --- */
function junctionAnchor(node, parts) {
  const degree = new Map();
  for (const p of parts) {
    if (p.type === 'ground') continue;
    for (const pt of [p.a, p.b]) degree.set(pointKey(pt), (degree.get(pointKey(pt)) || 0) + 1);
  }
  let best = node.points[0];
  let bestDegree = -1;
  for (const pt of node.points) {
    const d = degree.get(pointKey(pt)) || 0;
    if (d > bestDegree) { best = pt; bestDegree = d; }
  }
  return best;
}

function junctionLines(j) {
  const line = (arrow) => (f) => `${arrow} ${f.name}  ${formatSI(f.current, 'A')}  ${percentText(f.percent)}`;
  return [`${j.name}: ${formatSI(j.total, 'A')} through`, ...j.inflows.map(line('←')), ...j.outflows.map(line('→'))];
}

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
      svgEl('rect', { x: P.x + 8, y: P.y - 30, width, height: 20, rx: 6, class: 'badge-bg' }, layer);
      const t = svgEl('text', { x: P.x + 14, y: P.y - 20, class: 'badge-text', 'text-anchor': 'start' }, layer);
      t.textContent = text;
    }
  }

  if (state.options.junctions) {
    for (const j of junctionsOf(r)) {
      const P = toPixel(junctionAnchor(r.nodes[j.node], state.parts));
      const lines = junctionLines(j);
      const width = Math.max(...lines.map((l) => l.length)) * 6.4 + 16;
      svgEl('rect', { x: P.x + 10, y: P.y + 12, width, height: lines.length * 15 + 8, rx: 6, class: 'junction-bg' }, layer);
      lines.forEach((line, i) => {
        const t = svgEl('text', { x: P.x + 18, y: P.y + 12 + 12 + i * 15, class: i === 0 ? 'junction-head' : 'junction-text', 'text-anchor': 'start' }, layer);
        t.textContent = line;
      });
    }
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
    drawGroundSymbol(g, hp);
    return;
  }
  if (state.start) {
    const sp = toPixel(state.start);
    svgEl('circle', { cx: sp.x, cy: sp.y, r: 5, class: 'start-dot' }, layer);
    if (!samePoint(state.start, state.hover)) {
      if (isAligned(state.start, state.hover)) {
        const temp = { type: state.tool, a: state.start, b: state.hover, value: DEFAULT_VALUE[state.tool], name: '' };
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
  select: 'Click a component to select and edit it. Drag it to move it. Drag empty space to pan.',
  vsource: 'Voltage source: click the + terminal, then the − terminal. Esc cancels.',
  isource: 'Current source: click where the current starts, then where the arrow points. Esc cancels.',
  resistor: 'Resistor: click one end, then the other end (same row or column). Esc cancels.',
  wire: 'Wire: click the start, then each corner. Click the same point twice or press Esc to finish.',
  ground: 'Ground: click a grid point to place the 0 V reference.',
  voltmeter: 'Voltmeter: click the + point, then the − point. It measures the voltage between them.',
  ammeter: 'Ammeter: place it in series, or on top of a wire to replace it. First click is the + terminal.',
  delete: 'Delete: click a part to remove it.',
};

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
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
}

function updateHistoryButtons() {
  if (!els.undoBtn) return;
  els.undoBtn.disabled = state.undo.length === 0;
  els.redoBtn.disabled = state.redo.length === 0;
}

/* --- Properties tab --- */
const VALUE_NAME = { vsource: 'Voltage (V)', isource: 'Current (A)', resistor: 'Resistance (Ω)' };
const VALUE_EXAMPLE = { vsource: '12, 5m, 1.5', isource: '10m, 250u, 2', resistor: '1k, 4.7k, 2.2M' };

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
  if (part.type in VALUE_UNIT) {
    html += `<label class="field">${VALUE_NAME[part.type]}
      <input id="prop-value" value="${formatPlain(part.value)}" autocomplete="off" spellcheck="false">
      <small>For example ${VALUE_EXAMPLE[part.type]}</small></label>`;
  }
  html += '<p class="form-error" id="prop-error" role="alert"></p>';

  html += '<div class="button-row">';
  if (part.type !== 'ground') html += '<button class="btn" data-action="rotate" title="Rotate 90° (R)">Rotate</button>';
  if (part.type in FLIP_LABEL) html += `<button class="btn" data-action="flip" title="F">${FLIP_LABEL[part.type]}</button>`;
  html += '<button class="btn danger" data-action="delete" title="Delete">Delete</button></div>';

  // results for the selected part
  const r = state.result;
  if (r && r.ok) {
    const br = state.branchByPart.get(part.id);
    if (br) {
      const rows = [];
      if (part.type === 'voltmeter') rows.push(['Reading', formatSI(br.voltage, 'V')]);
      else if (part.type === 'ammeter') rows.push(['Reading', formatSI(br.current, 'A')]);
      else {
        if (part.type === 'resistor') rows.push(['Resistance', formatSI(part.value, 'Ω')]);
        rows.push(['Voltage', formatSI(br.voltage, 'V')], ['Current', formatSI(br.current, 'A')], ['Power', formatSI(br.power, 'W')]);
      }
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

function commitValue(text) {
  const part = getPart(state.selectedId);
  if (!part) return;
  const value = parseValue(text);
  if (Number.isNaN(value)) { setPropError('Enter a number such as 12, 4.7k, 10m or 2.2u.'); return; }
  if (part.type === 'resistor' && !(value > 0)) { setPropError('Resistance must be greater than 0 Ω. Use a wire for 0 Ω.'); return; }
  if (Math.abs(value) > 1e12) { setPropError('That value is too large.'); return; }
  if (value === part.value) { setPropError(''); return; }
  pushHistory();
  part.value = value;
  afterEdit();
}

/* --- Results tab --- */
function describeFlow(b, nodes) {
  if (b.current === 0) return 'no current';
  return b.current > 0 ? `${nodes[b.a].name} → ${nodes[b.b].name}` : `${nodes[b.b].name} → ${nodes[b.a].name}`;
}

function renderResults() {
  const r = state.result;
  let html = '';

  if (state.testInfo) {
    html += `<div class="info-box"><strong>Test circuit: ${escapeHtml(state.testInfo.title)}</strong>
      <br>Hand calculation: ${escapeHtml(state.testInfo.expected)}</div>`;
  }

  if (!r) {
    html += '<p class="muted">Press <strong>Run</strong> to solve the circuit.</p>';
  } else if (!r.ok) {
    html += `<div class="error-box"><strong>This circuit cannot be solved</strong><br>${escapeHtml(r.error)}</div>`;
  } else {
    const circuit = r.branches.filter((b) => b.type === 'vsource' || b.type === 'isource' || b.type === 'resistor');
    const meters = r.branches.filter((b) => b.type === 'voltmeter' || b.type === 'ammeter');

    html += `<dl class="summary">
      <div><dt>Equivalent resistance</dt><dd>${r.equivalentResistance === null ? 'n/a' : formatSI(r.equivalentResistance, 'Ω')}</dd></div>
      <div><dt>Source current</dt><dd>${r.sourceCurrent === null ? 'n/a' : formatSI(r.sourceCurrent, 'A')}</dd></div>
      <div><dt>Power supplied</dt><dd>${formatSI(r.powerSupplied, 'W')}</dd></div>
      <div><dt>Power absorbed</dt><dd>${formatSI(r.powerAbsorbed, 'W')}</dd></div>
    </dl>`;
    if (r.equivalentResistance === null && r.sourceCurrent === null) {
      html += '<p class="note">Equivalent resistance and source current are shown only when the circuit has exactly one source.</p>';
    }
    if (r.warnings.length > 0) {
      html += `<div class="warning-box">${r.warnings.map(escapeHtml).join('<br>')}</div>`;
    }

    html += `<h3>Node voltages</h3><div class="table-wrap"><table>
      <tr><th>Node</th><th class="num">Voltage (vs GND)</th></tr>
      ${r.nodes.map((n) => `<tr><td>${n.name}</td><td class="num">${formatSI(n.voltage, 'V')}</td></tr>`).join('')}
    </table></div>`;

    html += `<h3>Components</h3><div class="table-wrap"><table>
      <tr><th>Part</th><th class="num">R</th><th class="num">Voltage</th><th class="num">Current</th><th class="num">Power</th></tr>
      ${circuit.map((b) => `<tr>
        <td>${escapeHtml(b.name)}</td>
        <td class="num">${b.type === 'resistor' ? formatSI(b.value, 'Ω') : '—'}</td>
        <td class="num">${formatSI(b.voltage, 'V')}</td>
        <td class="num">${formatSI(b.current, 'A')}</td>
        <td class="num ${b.power < 0 ? 'supply' : ''}">${formatSI(b.power, 'W')}</td></tr>`).join('')}
    </table></div>
    <p class="note">Power: positive = absorbed, negative (green) = supplied.</p>`;

    html += `<h3>Branch currents</h3><div class="table-wrap"><table>
      <tr><th>Part</th><th class="num">Current</th><th>Flows through the part</th></tr>
      ${circuit.map((b) => `<tr><td>${escapeHtml(b.name)}</td>
        <td class="num">${formatSI(Math.abs(b.current), 'A')}</td><td>${describeFlow(b, r.nodes)}</td></tr>`).join('')}
    </table></div>`;

    if (meters.length > 0) {
      html += `<h3>Meters</h3><div class="table-wrap"><table>
        <tr><th>Meter</th><th class="num">Reading</th></tr>
        ${meters.map((b) => `<tr><td>${escapeHtml(b.name)}</td><td class="num">${
          b.type === 'voltmeter' ? formatSI(b.voltage, 'V') : formatSI(b.current, 'A')}</td></tr>`).join('')}
      </table></div>`;
    }
    html += `<p class="note">Voltages are relative to GND. Directions show conventional current through each part
      (inside a source it runs from − to +). Wires are ideal, so they carry whatever current the circuit needs.</p>`;
  }
  els.results.innerHTML = html;
}

/* --- graphs (drawn on a canvas, so the screen and the exports share one implementation) --- */
function niceCeil(x) {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const exp = Math.floor(Math.log10(x));
  const f = x / Math.pow(10, exp);
  return (f <= 1.0000001 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * Math.pow(10, exp);
}

/* V-I characteristic of one component with its operating point */
function drawViGraph(ctx, spec, w, h, C) {
  const m = { l: 62, r: 16, t: 40, b: 28 };
  const pw = w - m.l - m.r;
  const ph = h - m.t - m.b;
  const V = spec.voltage;
  const I = spec.current;
  let vmax;
  let imax;
  if (spec.type === 'resistor') { vmax = niceCeil(Math.abs(V) * 1.3 || 1); imax = vmax / spec.value; }
  else if (spec.type === 'vsource') { vmax = niceCeil(Math.abs(spec.value) * 1.3 || 1); imax = niceCeil(Math.abs(I) * 1.5 || 1e-3); }
  else { imax = niceCeil(Math.abs(spec.value) * 1.5 || 1e-3); vmax = niceCeil(Math.abs(V) * 1.3 || 1); }
  const X = (v) => m.l + ((v + vmax) / (2 * vmax)) * pw;
  const Y = (i) => m.t + ((imax - i) / (2 * imax)) * ph;

  ctx.save();
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = C.border;
  ctx.lineWidth = 1;
  for (const f of [-1, -0.5, 0.5, 1]) {
    ctx.beginPath(); ctx.moveTo(X(f * vmax), m.t); ctx.lineTo(X(f * vmax), m.t + ph); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(m.l, Y(f * imax)); ctx.lineTo(m.l + pw, Y(f * imax)); ctx.stroke();
  }
  ctx.strokeStyle = C.muted;
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(X(0), m.t); ctx.lineTo(X(0), m.t + ph); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(m.l, Y(0)); ctx.lineTo(m.l + pw, Y(0)); ctx.stroke();

  ctx.fillStyle = C.muted;
  ctx.font = `10px ${FONT.sans}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (const f of [-1, -0.5, 0.5, 1]) ctx.fillText(formatSI(f * vmax, 'V'), X(f * vmax), h - m.b + 13);
  ctx.textAlign = 'right';
  for (const f of [-1, -0.5, 0.5, 1]) ctx.fillText(formatSI(f * imax, 'A'), m.l - 5, Y(f * imax));
  ctx.textAlign = 'left';
  ctx.font = `600 11px ${FONT.sans}`;
  ctx.fillText('I', X(0) + 6, m.t + 8);
  ctx.textAlign = 'right';
  ctx.fillText('V', m.l + pw - 4, Y(0) - 9);

  ctx.textAlign = 'left';
  ctx.fillStyle = C.text;
  ctx.font = `600 12px ${FONT.sans}`;
  ctx.fillText(`${spec.name} · ${TYPE_LABEL[spec.type]}`, 8, 12);
  ctx.fillStyle = C.muted;
  ctx.font = `11px ${FONT.sans}`;
  const law = spec.type === 'resistor' ? `I = V / ${formatSI(spec.value, 'Ω')}`
    : spec.type === 'vsource' ? `V = ${formatSI(spec.value, 'V')} for any current`
      : `I = ${formatSI(spec.value, 'A')} for any voltage`;
  ctx.fillText(law, 8, 28);

  ctx.save();                                           // the characteristic
  ctx.beginPath(); ctx.rect(m.l, m.t, pw, ph); ctx.clip();
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  if (spec.type === 'resistor') { ctx.moveTo(X(-vmax), Y(-imax)); ctx.lineTo(X(vmax), Y(imax)); }
  else if (spec.type === 'vsource') { ctx.moveTo(X(spec.value), Y(imax)); ctx.lineTo(X(spec.value), Y(-imax)); }
  else { ctx.moveTo(X(-vmax), Y(spec.value)); ctx.lineTo(X(vmax), Y(spec.value)); }
  ctx.stroke();
  ctx.restore();

  const px = X(V);                                      // operating point
  const py = Y(I);
  ctx.fillStyle = C.flow;
  ctx.strokeStyle = C.bg;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  const text = `(${formatSI(V, 'V')}, ${formatSI(I, 'A')})`;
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

/* --- content blocks: one description of the results, shown on screen and written to reports ---
   { t:'section', title, key, open, children }  { t:'h', text }  { t:'p', text }
   { t:'banner', kind:'error'|'warn'|'ok'|'info', text }  { t:'kv', rows:[[k,v]] }
   { t:'table', head, rows, align }  { t:'mono', lines }  { t:'graphs', items, cols } */
const residualText = (value, unit) => (Math.abs(value) < 1e-15 ? `0 ${unit}` : formatSI(value, unit));
const signedText = (value, unit) => `${value >= 0 ? '+' : ''}${formatSI(value, unit)}`;

function resultBlocks(r) {
  if (!r.ok) return [{ t: 'banner', kind: 'error', text: `This circuit cannot be solved. ${r.error}` }];
  const circuit = r.branches.filter((b) => CIRCUIT_TYPES.includes(b.type));
  const meters = r.branches.filter((b) => b.type === 'voltmeter' || b.type === 'ammeter');
  const blocks = [];
  if (r.warnings.length > 0) blocks.push({ t: 'banner', kind: 'warn', text: r.warnings.join(' ') });
  blocks.push({
    t: 'section', title: 'Summary', key: 'summary', open: true, children: [{
      t: 'kv', rows: [
        ['Equivalent resistance', r.equivalentResistance === null ? 'n/a (needs exactly one source)' : formatSI(r.equivalentResistance, 'Ω')],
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
        rows: circuit.map((b) => [b.name, b.type === 'resistor' ? formatSI(b.value, 'Ω') : '—', formatSI(b.voltage, 'V'), formatSI(b.current, 'A'),
          { text: formatSI(b.power, 'W'), cls: b.power < 0 ? 'supply' : '' }]),
      },
      { t: 'p', text: 'Voltage = V(a) − V(b), current flows through the part from a to b. Power: positive = absorbed, negative = supplied.' },
    ],
  });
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

function analysisBlocks(a, r, opts = {}) {
  const blocks = [];
  const fm = formatSI;

  const vi = a.vi.slice(0, 12);
  blocks.push({
    t: 'section', title: 'V–I characteristics', key: 'vi', open: true, children: [
      { t: 'p', text: 'Each graph is the law of one component with this circuit\'s operating point marked. A resistor is a straight line through the origin, an ideal voltage source is a vertical line and an ideal current source is a horizontal line. V = V(a) − V(b) and I flows through the part from a to b, so a source that delivers power has a negative current.' },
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
          ['Dissipated in resistors', fm(pw.resistive, 'W')],
          ['Absorbed by sources (charging)', fm(pw.charging, 'W')],
          ['Efficiency (resistors ÷ supplied)', pw.efficiency === null ? 'n/a' : percentText(pw.efficiency)],
        ],
      },
      { t: 'banner', kind: pw.balanced ? 'ok' : 'error', text: pw.balanced ? 'Power balance verified: the power supplied equals the power absorbed.' : 'The power does not balance.' },
      {
        t: 'table', head: ['Part', 'Role', 'Power', 'Share'], align: ['l', 'l', 'r', 'r'],
        rows: pw.rows.map((row) => [row.name, row.role, { text: fm(row.power, 'W'), cls: row.power < 0 ? 'supply' : '' }, row.role === 'idle' ? '—' : percentText(row.share)]),
      },
      { t: 'p', text: 'Share = the part\'s percentage of the total power supplied (sources) or absorbed (everything else).' },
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
      { t: 'p', text: 'Kirchhoff\'s voltage law: the voltage drops around a closed loop add up to zero. Each part uses its own law (R × I for a resistor, E for a voltage source), so this checks the currents independently of the node voltages.' },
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

  if (opts.junctions) {
    const rows = [];
    for (const j of a.junctions) {
      for (const f of j.inflows) rows.push([j.name, 'in', f.name, fm(f.current, 'A'), percentText(f.percent)]);
      for (const f of j.outflows) rows.push([j.name, 'out', f.name, fm(f.current, 'A'), percentText(f.percent)]);
    }
    blocks.push({
      t: 'section', title: 'Current division at junctions', key: 'junctions', open: true, children: rows.length === 0
        ? [{ t: 'p', text: 'No node in this circuit joins three or more current-carrying branches.' }]
        : [
          { t: 'p', text: 'At a junction the current entering the node splits among the branches that leave it (or several branches merge into one). The percentage is each branch\'s share of the total current through the node.' },
          { t: 'table', head: ['Junction', 'Flow', 'Branch', 'Current', 'Share'], align: ['l', 'l', 'l', 'r', 'r'], rows },
        ],
    });
  } else if (!opts.forReport) {
    blocks.push({ t: 'section', title: 'Current division at junctions', key: 'junctions', open: false, children: [{ t: 'p', text: 'Switch on "Show current division at junctions" in the Options tab to see how the current splits at each junction, on the grid and in a table here.' }] });
  }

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

/* --- Analysis tab --- */
function renderAnalysis() {
  const box = els.analysis;
  if (!box) return;
  const r = state.result;
  if (!r) {
    box.innerHTML = '<p class="muted">Press <strong>Run</strong> to solve the circuit. This tab then shows V–I graphs, power analysis, KCL and KVL checks, current division and the step-by-step nodal analysis.</p>';
    return;
  }
  if (!r.ok) {
    box.innerHTML = `<div class="error-box"><strong>This circuit cannot be solved</strong><br>${escapeHtml(r.error)}</div>`;
    return;
  }

  const wasOpen = new Map([...box.querySelectorAll('details.section')].map((d) => [d.dataset.key, d.open]));
  const graphs = [];
  box.innerHTML = blocksToHtml(analysisBlocks(analyzeCircuit(r), r, { junctions: state.options.junctions }), graphs);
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

/* --- themes --- */
const THEMES = [
  { id: 'light', label: 'Light' }, { id: 'midnight', label: 'Midnight' }, { id: 'graphite', label: 'Graphite' },
  { id: 'lavender', label: 'Lavender' }, { id: 'retro', label: 'Retro' }, { id: 'sand', label: 'Warm Sand' },
];

function applyTheme(theme) {
  if (!THEMES.some((t) => t.id === theme)) theme = 'light';
  document.documentElement.dataset.theme = theme;
  if (els.themeSelect) els.themeSelect.value = theme;
  try { localStorage.setItem('dcsim-theme', theme); } catch (e) { /* storage blocked: ignore */ }
  renderAnalysis();                                    // graphs use the theme colours
}

function initialTheme() {
  let saved = '';
  try { saved = localStorage.getItem('dcsim-theme') || ''; } catch (e) { saved = ''; }
  if (saved === 'dark') saved = 'midnight';           // earlier versions stored "dark"
  if (THEMES.some((t) => t.id === saved)) return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'midnight' : 'light';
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
      <span class="expected">Expected: ${escapeHtml(t.expected)}</span>
    </button>`).join('');
}

function setTestsMenu(open) {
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

function setTool(tool) {
  state.tool = tool;
  state.start = null;
  state.hoverPartId = null;
  els.board.dataset.tool = tool;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  setHint(TOOL_HINTS[tool]);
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

/* Rotate 90 degrees clockwise around the first terminal */
function rotatePart(id) {
  const part = getPart(id);
  if (!part || !part.b) return;
  const dx = part.b.x - part.a.x;
  const dy = part.b.y - part.a.y;
  const rotated = { x: part.a.x - dy, y: part.a.y + dx };
  if (isOccupied(part.type, part.a, rotated, part.id)) {
    setHint('Cannot rotate here: another part already sits in that position.', true);
    return;
  }
  pushHistory();
  part.b = rotated;
  afterEdit();
}

/* Swap the terminals: reverses a source's polarity, or a meter's / current source's direction */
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

function findPartAt(wx, wy) {
  const tolerance = clamp(12 / state.view.k, 8, 24);
  let best = null;
  let bestDistance = tolerance;
  for (const part of state.parts) {
    const A = toPixel(part.a);
    const B = part.type === 'ground' ? { x: A.x, y: A.y + 24 } : toPixel(part.b);
    const d = distanceToSegment(wx, wy, A, B);
    if (d <= bestDistance) { best = part; bestDistance = d; }      // later parts win ties (drawn on top)
  }
  return best;
}

/* Is there already a part on exactly this span (or, for a ground, this point)? */
function isOccupied(type, a, b, exceptId) {
  return state.parts.some((p) => {
    if (p.id === exceptId) return false;
    if (type === 'ground') return p.type === 'ground' && samePoint(p.a, a);
    return p.type !== 'ground' &&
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

  const sameSpot = state.parts.find((p) => p.type !== 'ground' &&
    ((samePoint(p.a, a) && samePoint(p.b, b)) || (samePoint(p.a, b) && samePoint(p.b, a))));
  const replaceWire = type === 'ammeter' && sameSpot && sameSpot.type === 'wire';
  if (sameSpot && !replaceWire) {
    setHint('There is already a part or wire between those two points.', true);
    return;
  }

  pushHistory();
  if (replaceWire) state.parts = state.parts.filter((p) => p.id !== sameSpot.id);
  addPart({ type, a, b, value: DEFAULT_VALUE[type] });
  state.start = type === 'wire' ? { x: b.x, y: b.y } : null;      // wires continue from their end
  setHint(type === 'wire' ? TOOL_HINTS.wire : `${TYPE_LABEL[type]} placed. Switch to Select and click it to edit it.`);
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

function onPointerDown(evt) {
  const s = screenPoint(evt);
  const w = screenToWorld(s);
  const g = worldToGrid(w);
  els.board.focus({ preventScroll: true });

  const startPan = () => {
    drag = { kind: 'pan', sx: s.x, sy: s.y, tx: state.view.tx, ty: state.view.ty };
    els.board.classList.add('panning');
    try { els.board.setPointerCapture(evt.pointerId); } catch (e) { /* not supported: ignore */ }
  };

  if (evt.button === 1 || (evt.button === 0 && spaceDown)) { evt.preventDefault(); startPan(); return; }
  if (evt.button !== 0) return;

  if (state.tool === 'select') {
    const hit = findPartAt(w.x, w.y);
    if (hit) {
      selectPart(hit.id);
      drag = { kind: 'part', id: hit.id, grid: g, a: { ...hit.a }, b: hit.b ? { ...hit.b } : null, moved: false, wasRunning: state.running };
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
      const a = { x: drag.a.x + dx, y: drag.a.y + dy };
      const b = drag.b ? { x: drag.b.x + dx, y: drag.b.y + dy } : null;
      if (!isOccupied(part.type, a, b, part.id)) {            // never drop a part exactly on top of another
        if (!drag.moved) { pushHistory(); drag.moved = true; invalidate(); }
        part.a = a;
        part.b = b;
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

function onKeyDown(evt) {
  const tag = evt.target.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (evt.key === 'Escape') {
    if (!els.testsMenu.hidden) setTestsMenu(false);
    else if (!els.exportMenu.hidden) setExportMenu(false);
    else if (state.start) { state.start = null; setHint(TOOL_HINTS[state.tool]); renderOverlay(); }
    else if (state.tool !== 'select') setTool('select');
    else selectPart(null);
    if (typing) evt.target.blur();
    return;
  }
  if (typing) return;

  const mod = evt.ctrlKey || evt.metaKey;
  const key = evt.key.toLowerCase();
  if (mod && key === 'z') { evt.preventDefault(); if (evt.shiftKey) redo(); else undo(); return; }
  if (mod && key === 'y') { evt.preventDefault(); redo(); return; }
  if (mod && evt.key === 'Enter') { evt.preventDefault(); runSolver(true); return; }
  if (mod || evt.altKey) return;

  if (evt.key === ' ') { spaceDown = true; evt.preventDefault(); return; }
  if (evt.key === 'Delete' || evt.key === 'Backspace') {
    if (state.selectedId !== null) { evt.preventDefault(); deletePart(state.selectedId); }
    return;
  }
  if (key === 'r' && state.selectedId !== null) { rotatePart(state.selectedId); return; }
  if (key === 'f' && state.selectedId !== null) { flipPart(state.selectedId); return; }

  const tools = ['select', 'vsource', 'isource', 'resistor', 'wire', 'ground', 'voltmeter', 'ammeter', 'delete'];
  if (/^[1-9]$/.test(evt.key)) setTool(tools[Number(evt.key) - 1]);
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
   PDF file is written by a small built-in writer (no libraries).
   ========================================================== */
const EXPORT_COLORS = {
  bg: '#ffffff', panel: '#ffffff', panel2: '#f3f5f8', text: '#1c2733', muted: '#647285', border: '#d5dbe3',
  accent: '#2459d6', wire: '#334155', resistor: '#2459d6', vsource: '#c76a00', isource: '#7c3aed',
  meter: '#0f766e', ground: '#475569', flow: '#e11d48', run: '#12803f', danger: '#d12f2f',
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

/* --- the circuit drawing (mirrors the on-screen symbols) --- */
function paintPart(ctx, part, C, branchByPart) {
  const colors = { wire: C.wire, resistor: C.resistor, vsource: C.vsource, isource: C.isource, voltmeter: C.meter, ammeter: C.meter, ground: C.ground };
  const color = colors[part.type];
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
    const P = toPixel(part.a);
    strokeLine(ctx, P.x, P.y, P.x, P.y + 12);
    strokeLine(ctx, P.x - 14, P.y + 12, P.x + 14, P.y + 12);
    strokeLine(ctx, P.x - 9, P.y + 18, P.x + 9, P.y + 18);
    strokeLine(ctx, P.x - 4, P.y + 24, P.x + 4, P.y + 24);
  } else {
    const geo = geometry(part);
    const half = geo.len / 2;
    const h = bodyHalf(part.type, geo.len);
    ctx.save();
    ctx.translate(geo.cx, geo.cy);
    ctx.rotate(Math.atan2(geo.B.y - geo.A.y, geo.B.x - geo.A.x));
    strokeLine(ctx, -half, 0, -h, 0);
    strokeLine(ctx, h, 0, half, 0);
    if (part.type === 'resistor') {
      ctx.beginPath();
      ctx.moveTo(-h, 0);
      const steps = 6;
      for (let i = 0; i < steps; i++) ctx.lineTo(-h + ((2 * h) * (i + 0.5)) / steps, i % 2 === 0 ? -9 : 9);
      ctx.lineTo(h, 0);
      ctx.stroke();
    } else if (part.type === 'vsource') {
      strokeLine(ctx, -5, -15, -5, 15);
      ctx.lineWidth = 5;
      strokeLine(ctx, 5, -8, 5, 8);
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fillStyle = C.bg;
      ctx.fill();
      ctx.stroke();
      if (part.type === 'isource') {
        strokeLine(ctx, -9, 0, 9, 0);
        ctx.beginPath();
        ctx.moveTo(3, -5); ctx.lineTo(9, 0); ctx.lineTo(3, 5);
        ctx.stroke();
      }
    }
    ctx.restore();

    if (part.type === 'voltmeter' || part.type === 'ammeter') {
      drawText(ctx, part.type === 'voltmeter' ? 'V' : 'A', geo.cx, geo.cy, { size: 15, weight: '700', color, align: 'center' });
    }
    if (part.type === 'vsource' || part.type === 'voltmeter' || part.type === 'ammeter') {
      const along = part.type === 'vsource' ? 14 : 24;
      const side = part.type === 'vsource' ? 24 : 20;
      const off = geo.horizontal ? { x: 0, y: side } : { x: -side, y: 0 };
      drawText(ctx, '+', geo.cx - geo.ux * along + off.x, geo.cy - geo.uy * along + off.y, { size: 17, weight: '700', color, align: 'center' });
      if (part.type === 'vsource') drawText(ctx, '\u2212', geo.cx + geo.ux * along + off.x, geo.cy + geo.uy * along + off.y, { size: 17, weight: '700', color, align: 'center' });
    }
    if (part.name) {
      const label = partLabel(part, branchByPart);
      if (geo.horizontal) drawText(ctx, label, geo.cx, geo.cy - 28, { size: 13, color: C.text, align: 'center' });
      else drawText(ctx, label, geo.cx + 26, geo.cy, { size: 13, color: C.text, align: 'left' });
    }
  }
  ctx.restore();
}

/* Draws the whole circuit (with results when there are any) on a new canvas */
function drawCircuitCanvas(opts) {
  const { parts, result = null, branchByPart = new Map(), wireFlows = new Map(), C = EXPORT_COLORS, scale = 2, junctions = false } = opts;
  const solved = !!(result && result.ok);

  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const part of parts) {
    for (const p of [part.a, part.b]) {
      if (!p) continue;
      const px = toPixel(p);
      minX = Math.min(minX, px.x); maxX = Math.max(maxX, px.x);
      minY = Math.min(minY, px.y); maxY = Math.max(maxY, px.y + (part.type === 'ground' ? 30 : 0));
    }
  }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 200; maxY = 60; }
  const pad = 100;
  minX -= pad; minY -= pad; maxX += pad + 60; maxY += pad + (junctions ? 40 : 0);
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
    for (const p of [part.a, part.b]) {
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
      const mx = (c.P.x + c.Q.x) / 2;
      const my = (c.P.y + c.Q.y) / 2;
      const nx = -c.uy;
      const ny = c.ux;
      ctx.beginPath();
      ctx.moveTo(mx + c.ux * 7, my + c.uy * 7);
      ctx.lineTo(mx - c.ux * 5 + nx * 6, my - c.uy * 5 + ny * 6);
      ctx.lineTo(mx - c.ux * 2, my - c.uy * 2);
      ctx.lineTo(mx - c.ux * 5 - nx * 6, my - c.uy * 5 - ny * 6);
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

    if (junctions) {
      for (const j of junctionsOf(result)) {
        const P = toPixel(junctionAnchor(result.nodes[j.node], parts));
        const lines = junctionLines(j);
        ctx.font = `600 11px ${FONT.sans}`;
        const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16;
        roundRectPath(ctx, P.x + 10, P.y + 12, width, lines.length * 15 + 8, 6);
        ctx.fillStyle = C.bg; ctx.fill();
        ctx.strokeStyle = C.flow; ctx.lineWidth = 1.3; ctx.stroke();
        lines.forEach((line, i) => drawText(ctx, line, P.x + 18, P.y + 24 + i * 15, { size: 11, weight: i === 0 ? '700' : '600', color: i === 0 ? C.flow : C.text }));
      }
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

function reportBlocks(snap, junctionsOn) {
  const blocks = [
    { t: 'title', text: 'DC Circuit Simulation Report', sub: `Generated ${new Date().toLocaleString()}  ·  ${snap.parts.length} parts` },
    { t: 'diagram' },
    ...resultBlocks(snap.result),
  ];
  if (snap.result.ok) blocks.push(...analysisBlocks(analyzeCircuit(snap.result), snap.result, { junctions: junctionsOn, forReport: true }));
  return blocks;
}

/* a diagram on a single A4 page, landscape or portrait to suit its shape */
function diagramPage(diagram, C) {
  const landscape = diagram.width >= diagram.height;
  const w = landscape ? PAGE_H : PAGE_W;
  const h = landscape ? PAGE_W : PAGE_H;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  drawText(ctx, 'Circuit diagram', 80, 90, { size: 42, weight: '700', color: C.text });
  drawText(ctx, `Generated ${new Date().toLocaleString()}`, 80, 138, { size: 20, weight: '400', color: C.muted });
  ctx.fillStyle = C.accent;
  ctx.fillRect(80, 168, w - 160, 4);
  const availW = w - 160;
  const availH = h - 168 - 80 - 40;
  const k = Math.min(availW / diagram.width, availH / diagram.height, 1.2);
  const dw = Math.round(diagram.width * k);
  const dh = Math.round(diagram.height * k);
  ctx.drawImage(diagram, (w - dw) / 2, 168 + 40 + (availH - dh) / 2, dw, dh);
  return canvas;
}

async function makeExport(kind) {
  if (state.parts.length === 0) throw new Error('the grid is empty, so there is nothing to export.');
  const C = EXPORT_COLORS;
  const snap = exportSnapshot();
  const junctionsOn = state.options.junctions && snap.result.ok;
  const diagram = drawCircuitCanvas({ ...snap, C, scale: 2, junctions: junctionsOn });

  if (kind === 'diagram-png') {
    return { filename: 'dc-circuit-diagram.png', mime: 'image/png', bytes: canvasBytes(diagram, 'image/png') };
  }
  if (kind === 'diagram-pdf') {
    const page = diagramPage(diagram, C);
    const jpeg = canvasBytes(page, 'image/jpeg', 0.93);
    return { filename: 'dc-circuit-diagram.pdf', mime: 'application/pdf', bytes: buildPdf([{ width: page.width, height: page.height, jpeg }]) };
  }

  const blocks = reportBlocks(snap, junctionsOn);
  if (kind === 'report-png') {
    const o = { width: PAGE_W, pageHeight: null, C, diagram };
    const layout = layoutReport(blocks, o);
    if (layout.height > 30000) throw new Error('the report is too long for one image. Use the PDF export instead.');
    const [canvas] = paintPages(layout, o);
    return { filename: 'dc-circuit-report.png', mime: 'image/png', bytes: canvasBytes(canvas, 'image/png') };
  }
  if (kind === 'report-pdf') {
    const o = { width: PAGE_W, pageHeight: PAGE_H, C, diagram };
    const canvases = paintPages(layoutReport(blocks, o), o);
    const pages = canvases.map((c) => ({ width: c.width, height: c.height, jpeg: canvasBytes(c, 'image/jpeg', 0.92) }));
    return { filename: 'dc-circuit-report.pdf', mime: 'application/pdf', bytes: buildPdf(pages) };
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
   ========================================================== */
function init() {
  els = {
    board: $('board'), world: $('world'), gridBg: $('grid-bg'), gridPattern: $('grid-pattern'), gridDot: $('grid-dot'),
    hint: $('hint'), props: $('props'), results: $('results'), toast: $('toast'),
    undoBtn: $('undo-btn'), redoBtn: $('redo-btn'), stopBtn: $('stop-btn'), themeSelect: $('theme-select'),
    analysis: $('analysis'), exportBtn: $('export-btn'), exportMenu: $('export-menu'),
    testsBtn: $('tests-btn'), testsMenu: $('tests-menu'), fileInput: $('file-input'),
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
  els.themeSelect.addEventListener('change', () => applyTheme(els.themeSelect.value));

  /* export menu */
  els.exportBtn.addEventListener('click', (e) => { e.stopPropagation(); setTestsMenu(false); setExportMenu(els.exportMenu.hidden); });
  els.exportMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-export]');
    if (!item) return;
    setExportMenu(false);
    exportAs(item.dataset.export);
  });

  /* test circuits menu (top-right) */
  buildTestsMenu();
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
  $('opt-junctions').addEventListener('change', (e) => {
    state.options.junctions = e.target.checked;
    renderBadges();
    renderAnalysis();
  });
  $('opt-labels').addEventListener('change', (e) => { state.options.nodeLabels = e.target.checked; renderBadges(); });
  $('opt-grid').addEventListener('change', (e) => { state.options.grid = e.target.checked; els.gridBg.style.display = e.target.checked ? '' : 'none'; });
  $('opt-fit').addEventListener('click', fitView);
  $('opt-reset-view').addEventListener('click', () => { const { w, h } = boardSize(); state.view = { tx: w / 2, ty: h / 2, k: 1 }; applyView(); });
  $('opt-example').addEventListener('click', () => {
    pushHistory();
    replaceCircuit(START_CIRCUIT.map(specFromArray));
    fitView();
    setHint('Example circuit restored.');
  });

  /* zoom buttons */
  const zoomCentre = (factor) => { const { w, h } = boardSize(); zoomAt(w / 2, h / 2, factor); };
  $('zoom-in').addEventListener('click', () => zoomCentre(1.25));
  $('zoom-out').addEventListener('click', () => zoomCentre(0.8));
  $('zoom-fit').addEventListener('click', fitView);

  /* properties panel (events are delegated because the panel is rebuilt) */
  els.props.addEventListener('change', (e) => {
    if (e.target.id === 'prop-name') commitName(e.target.value);
    if (e.target.id === 'prop-value') commitValue(e.target.value);
  });
  els.props.addEventListener('input', () => setPropError(''));
  els.props.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]');
    if (!action || state.selectedId === null) return;
    if (action.dataset.action === 'rotate') rotatePart(state.selectedId);
    if (action.dataset.action === 'flip') flipPart(state.selectedId);
    if (action.dataset.action === 'delete') deletePart(state.selectedId);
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
  document.addEventListener('keyup', (e) => { if (e.key === ' ') spaceDown = false; });
  window.addEventListener('resize', applyView);

  /* theme: saved choice, otherwise the system setting */
  applyTheme(initialTheme());

  /* starting circuit: 12 V source and two 1 kΩ resistors in series */
  START_CIRCUIT.map(specFromArray).forEach(addPart);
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
    solveCircuit, computeWireFlows, solveLinearSystem, parseValue, formatSI, formatPlain,
    parseCircuitFile, TEST_CIRCUITS, START_CIRCUIT, specFromArray,
    junctionsOf, kclOf, kvlOf, powerOf, viSpecsOf, stepsOf, analyzeCircuit, matrixLines, fmtNum, buildPdf, THEMES,
    analysisBlocks, resultBlocks, blocksToHtml, niceCeil,
  };
}
