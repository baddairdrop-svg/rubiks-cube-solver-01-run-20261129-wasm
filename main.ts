// Rubik's Cube solver for rubiks-cube-solver-01-run-20261129 (WASM edition).
// The search core is solver.c compiled to WebAssembly (source committed
// alongside); this file parses facelets, builds rotated views, and drives
// the WASM solver with a fixed node budget (never the clock), so two runs
// on the same input write the same bytes.
//
// Input:  /input/<id>/cube.txt   54-letter facelet string, Kociemba order
// Output: /output/<id>/solution.txt   moves in the half-turn metric
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- cubie cube
// Corners: URF UFL ULB UBR DFR DLF DBL DRB. Edges: UR UF UL UB DR DF DL DB FR FL BL BR.
const ID = () => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
const FACE = 'URFDLB';
const moveName = (m) => FACE[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m) => ((m / 3) | 0) * 3 + (2 - (m % 3));
// Cubie moves, for the pre-scramble stage and solution verification.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = b.cp[i]; cp[i] = a.cp[f]; co[i] = (a.co[f] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = b.ep[i]; ep[i] = a.ep[f]; eo[i] = (a.eo[f] + b.eo[i]) & 1; }
  return { cp, co, ep, eo };
}
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = ID();
  for (let p = 0; p < 3; p++) { m = compose(m, BASIC[f]); MOVES.push(m); }
}
const applyMove = (c, m) => compose(c, m);
function solvesCube(cube, moves) {
  let v = cube;
  for (const m of moves) v = applyMove(v, MOVES[m]);
  return v.cp.every((x, i) => x === i) && v.co.every((x) => x === 0)
    && v.ep.every((x, i) => x === i) && v.eo.every((x) => x === 0);
}
function inverseCube(c) {
  const r = ID();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}

// ------------------------------------------------------------ facelet parsing
const fIdx = (face, n) => 9 * FACE.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function fromFacelets(s) {
  const c = ID();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i].map((k) => s[k]);
    let ori = 0;
    while (fl[ori] !== 'U' && fl[ori] !== 'D') ori++;
    const key = [fl[ori], fl[(ori + 1) % 3], fl[(ori + 2) % 3]].join('');
    let cub = -1;
    for (let j = 0; j < 8; j++) {
      const cc = CORNER_COLOR[j];
      if (cc[0] === key[0] && ((cc[1] === key[1] && cc[2] === key[2]) || (cc[1] === key[2] && cc[2] === key[1]))) { cub = j; break; }
    }
    if (cub < 0) return null;
    c.cp[i] = cub; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i].map((k) => s[k]);
    let cub = -1;
    for (let j = 0; j < 12; j++) {
      const ec = EDGE_COLOR[j];
      if ((ec[0] === fl[0] && ec[1] === fl[1]) || (ec[0] === fl[1] && ec[1] === fl[0])) { cub = j; break; }
    }
    if (cub < 0) return null;
    const prim = cub < 8 ? (EDGE_COLOR[cub][0] === 'U' || EDGE_COLOR[cub][0] === 'D' ? EDGE_COLOR[cub][0] : EDGE_COLOR[cub][1])
      : (EDGE_COLOR[cub][0] === 'F' || EDGE_COLOR[cub][0] === 'B' ? EDGE_COLOR[cub][0] : EDGE_COLOR[cub][1]);
    c.ep[i] = cub; c.eo[i] = fl[0] === prim ? 0 : 1;
  }
  return c;
}

// ------------------------------------------------------------- rotated views
const CORNER_POS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EDGE_POS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B
const geoKey = (p, n) => p.join(',') + '|' + n.join(',');
const geoIndex = new Map();
{
  const put = (idx, pos) => geoIndex.set(geoKey(pos, FACE_NORMAL[(idx / 9) | 0]), idx);
  for (let f = 0; f < 6; f++) put(f * 9 + 4, FACE_NORMAL[f]);
  for (let i = 0; i < 8; i++) for (const idx of CORNER_FACELET[i]) put(idx, CORNER_POS[i]);
  for (let i = 0; i < 12; i++) for (const idx of EDGE_FACELET[i]) put(idx, EDGE_POS[i]);
}
function makeView(rot) {
  const perm = new Array(54), rename = {}, invRename = {};
  const byIdx = new Array(54);
  for (const [k, idx] of geoIndex) {
    const [p, n] = k.split('|');
    byIdx[idx] = { pos: p.split(',').map(Number), normal: n.split(',').map(Number) };
  }
  for (let i = 0; i < 54; i++) perm[i] = geoIndex.get(geoKey(rot(byIdx[i].pos), rot(byIdx[i].normal)));
  for (let f = 0; f < 6; f++) {
    const n2 = rot(FACE_NORMAL[f]).join(',');
    const f2 = FACE_NORMAL.findIndex((n) => n.join(',') === n2);
    rename[FACE[f]] = FACE[f2]; invRename[FACE[f2]] = FACE[f];
  }
  return { perm, rename, invRename };
}
const VIEWS = [
  makeView((v) => v.slice()),
  makeView(([x, y, z]) => [x, z, -y]), // around R/L axis: U/D axis becomes F/B
  makeView(([x, y, z]) => [-y, x, z]), // around F/B axis: U/D axis becomes R/L
  makeView(([x, y, z]) => [x, -y, -z]), // 180 around R/L axis: U/D flipped
  makeView(([x, y, z]) => [-x, -y, z]), // 180 around F/B axis: U/D flipped
];
// Stage 16: all 24 whole-cube rotations, originals first. The 19 extra
// rotations are only used by the tail stage for cubes stuck at 20+ moves
// (measured: fresh-set 20-move cubes improve to 16-19 in extra rotations
// at deep budget, e.g. 20->17 and 20->16 on the seed-20261201 set).
function allRotations() {
  const mats = [];
  for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) for (const c of [0, 1, 2]) {
    if (a === b || b === c || a === c) continue;
    for (const sa of [1, -1]) for (const sb of [1, -1]) for (const sc of [1, -1]) {
      const perm = [a, b, c]; let inv = 0;
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (perm[i] > perm[j]) inv++;
      if (sa * sb * sc * (inv % 2 ? -1 : 1) !== 1) continue;
      mats.push((v) => [sa * v[a], sb * v[b], sc * v[c]]);
    }
  }
  return mats;
}
const rotKey = (rot) => [rot([1, 0, 0]), rot([0, 1, 0]), rot([0, 0, 1])].flat().join(',');
const ORIG_ROTS = [
  (v) => v.slice(),
  ([x, y, z]) => [x, z, -y],
  ([x, y, z]) => [-y, x, z],
  ([x, y, z]) => [x, -y, -z],
  ([x, y, z]) => [-x, -y, z],
];
const ALLVIEWS = (() => {
  const seen = new Set(ORIG_ROTS.map(rotKey));
  const extra = allRotations().filter((r) => !seen.has(rotKey(r)));
  return [...VIEWS, ...extra.map(makeView)];
})();
function transformFacelets(s, view) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[view.perm[i]] = view.rename[s[i]];
  return out.join('');
}
const mapMovesBack = (moves, view) => moves.map((m) => FACE.indexOf(view.invRename[FACE[(m / 3) | 0]]) * 3 + (m % 3));

// ------------------------------------------------------------------ WASM core
const here = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(join(here, 'solver.wasm'));
const { instance } = await WebAssembly.instantiate(wasmBytes, {});
const W = instance.exports;
if (W.init() !== 0) throw new Error('solver init failed');
const scratch = W.scratchPtr();
function solveViewWasm(cube, nodeBudget, maxD) {
  const mem = new Uint8Array(W.memory.buffer);
  mem.set(cube.cp, scratch);
  mem.set(cube.co, scratch + 8);
  mem.set(cube.ep, scratch + 16);
  mem.set(cube.eo, scratch + 28);
  const len = W.solve(scratch, nodeBudget, maxD, scratch + 64);
  const used = W.nodesUsed();
  totalNodesUsed += used;
  if (len < 0) return { moves: null, nodesUsed: used };
  const moves = Array.from(new Uint8Array(W.memory.buffer).slice(scratch + 64, scratch + 64 + len));
  return { moves, nodesUsed: used };
}
function solveCube(facelets, nodeBudget) {
  // Stage 1: every view with a phase-1 collection to depth 14 (the tree is
  // finite there, so views finish on their own). Stage 2: whatever budget
  // remains goes to a deeper collection (to 17) in the best view.
  const perView = Math.floor(nodeBudget / (VIEWS.length * 2));
  let best = null, used = 0, bestCube = null, bestVi = 0, bestInv = false;
  const cubes = VIEWS.map((v) => fromFacelets(transformFacelets(facelets, v)));
  for (let vi = 0; vi < VIEWS.length; vi++) {
    for (const inv of [false, true]) {
      const c = inv ? inverseCube(cubes[vi]) : cubes[vi];
      const r = solveViewWasm(c, perView, 14);
      used += r.nodesUsed;
      if (r.moves) {
        const m = mapMovesBack(inv ? r.moves.slice().reverse().map(invMove) : r.moves, VIEWS[vi]);
        if (!best || m.length < best.length) { best = m; bestCube = c; bestVi = vi; bestInv = inv; }
      }
    }
  }
  let leftover = nodeBudget - used;
  // Stage 2 (single-best-view deep pass) disabled in stage 7: stage 6's
  // all-views deep pass covers the same cubes (verified on practice:
  // i007/i009 keep 19 without it), and its budget funds stage 6 instead.
  if (false && best && leftover > 20000000) {
    const r = solveViewWasm(bestCube, Math.floor(leftover * 0.65), 17);
    used += r.nodesUsed;
    leftover = nodeBudget - used;
    if (r.moves) {
      const m = mapMovesBack(bestInv ? r.moves.slice().reverse().map(invMove) : r.moves, VIEWS[bestVi]);
      if (m.length < best.length) best = m;
    }
  }
  // Stage 3: pre-scramble (the fewest-moves technique min2phase documents):
  // prepend one move, solve the shifted cube two-phase, and keep the total
  // when the shifted decomposition is shorter. Every candidate is verified
  // against the original cube before it can replace the best solution.
  if (best && best.length >= 19 && leftover > 10000000 && totalNodesUsed < TOTAL_NODE_CAP) {
    const perPre = 3000000;
    for (let p = 0; p < 18 && leftover > perPre && totalNodesUsed < TOTAL_NODE_CAP; p++) {
      const shifted = applyMove(cubes[0], MOVES[p]);
      for (const inv of [false, true]) {
        const cc = inv ? inverseCube(shifted) : shifted;
        const r = solveViewWasm(cc, perPre, 14);
        used += r.nodesUsed;
        leftover = nodeBudget - used;
        if (!r.moves) continue;
        const rest = inv ? r.moves.slice().reverse().map(invMove) : r.moves;
        const cand = [p, ...rest];
        if (cand.length < best.length && solvesCube(cubes[0], cand)) best = cand;
      }
    }
  }
  // Stage 4: two-move pre-scramble for cubes still at 20+ moves. Two passes:
  // a cheap screen (small budget, shallow phase 1) catches shifted cubes that
  // solve short, then a deeper pass for cubes the screen did not help. Own
  // node cap; every candidate is verified before it can replace the best.
  if (best && best.length >= 20) {
    let stage4Used = 0;
    const stage4Cap = Math.min(185000000, STAGE4_GLOBAL_CAP - stage4GlobalUsed);
    const passes = [
      { budget: 120000, maxD: 11, stopAt: 15 },
      { budget: 500000, maxD: 13, stopAt: 19 },
    ];
    for (const pass of passes) {
      if (best.length < 20 || stage4Used > stage4Cap || totalNodesUsed >= TOTAL_NODE_CAP) break;
      for (let p1 = 0; p1 < 18 && best.length > pass.stopAt && stage4Used <= stage4Cap && totalNodesUsed < TOTAL_NODE_CAP; p1++) {
        const c1 = applyMove(cubes[0], MOVES[p1]);
        for (let p2 = 0; p2 < 18 && best.length > pass.stopAt && stage4Used <= stage4Cap && totalNodesUsed < TOTAL_NODE_CAP; p2++) {
          if (((p2 / 3) | 0) === ((p1 / 3) | 0)) continue;
          const c2 = applyMove(c1, MOVES[p2]);
          for (const inv of [false, true]) {
            const cc = inv ? inverseCube(c2) : c2;
            const r = solveViewWasm(cc, pass.budget, pass.maxD);
            stage4Used += r.nodesUsed;
            stage4GlobalUsed += r.nodesUsed;
            if (!r.moves) continue;
            const rest = inv ? r.moves.slice().reverse().map(invMove) : r.moves;
            const cand = [p1, p2, ...rest];
            if (cand.length < best.length && solvesCube(cubes[0], cand)) best = cand;
          }
        }
      }
    }
  }
  // Stage 6: deep all-views pass for cubes still at 18+ moves. Stage 2 only
  // deepens the single best view; some cubes only reach their short
  // two-phase decomposition in a different view at phase-1 depth 17 with a
  // large collection budget (measured on the practice set: i003 18->16 in
  // view 2 forward using 14M nodes, i006 19->16 in views 3/4 inverse).
  // Views run in fixed order, stop early at 16 moves, and share a
  // whole-set node cap so a sealed set full of hard cubes cannot push the
  // run over the wall. Every candidate is verified before replacing best.
  if (best && best.length >= 18) {
    const perView6 = 70000000;
    let stage6Used = 0;
    const stage6CubeCap = 320000000;
    outer6:
    for (const inv of [true, false]) {
      for (let vi = 0; vi < VIEWS.length; vi++) {
        if (best.length <= 16 || stage6GlobalUsed >= STAGE6_GLOBAL_CAP || stage6Used >= stage6CubeCap || totalNodesUsed >= STAGE6_TOTAL_LIMIT) break outer6;
        const c = inv ? inverseCube(cubes[vi]) : cubes[vi];
        const r = solveViewWasm(c, perView6, 17);
        stage6Used += r.nodesUsed;
        stage6GlobalUsed += r.nodesUsed;
        if (!r.moves) continue;
        const m = mapMovesBack(inv ? r.moves.slice().reverse().map(invMove) : r.moves, VIEWS[vi]);
        if (m.length < best.length && solvesCube(cubes[0], m)) best = m;
      }
    }
  }
  // Stage 16 tail: cubes still at 20+ moves after stage 6 get the 19 extra
  // rotations at deep budget. Only ~3% of fresh cubes reach this stage, so
  // the extra spend is bounded; measured wins on fresh 20-move cubes were
  // 20->17 and 20->16 in extra rotations. Per-cube cap and the whole-set
  // TOTAL_NODE_CAP keep the run inside the wall.
  if (best && best.length >= 20) {
    const perViewT = 70000000;
    let tailUsed = 0;
    const tailCubeCap = 350000000;
    outerT:
    for (const inv of [true, false]) {
      for (let vi = VIEWS.length; vi < ALLVIEWS.length; vi++) {
        if (best.length <= 18 || tailUsed >= tailCubeCap || totalNodesUsed >= TOTAL_NODE_CAP) break outerT;
        const vc = fromFacelets(transformFacelets(facelets, ALLVIEWS[vi]));
        const c = inv ? inverseCube(vc) : vc;
        const r = solveViewWasm(c, perViewT, 17);
        tailUsed += r.nodesUsed;
        if (!r.moves) continue;
        const m = mapMovesBack(inv ? r.moves.slice().reverse().map(invMove) : r.moves, ALLVIEWS[vi]);
        if (m.length < best.length && solvesCube(cubes[0], m)) best = m;
      }
    }
  }
  return best;
}

// ------------------------------------------------------------------------ main
const NODE_BUDGET = 75000000;
// Whole-set cap for the two-move pre-scramble stage, so a sealed set with
// many hard cubes cannot push the run over the 60-second wall.
const STAGE4_GLOBAL_CAP = 260000000;
let stage4GlobalUsed = 0;
// Whole-set cap for the deep all-views stage (stage 6), counted in WASM
// nodes actually used.
const STAGE6_GLOBAL_CAP = 400000000;
let stage6GlobalUsed = 0;
// Whole-set node budget across every stage (stage 7 runtime safety):
// optional improvement stages (3a, 4, 6) stop once the set has spent this
// many WASM nodes, so a sealed set full of hard cubes cannot push the run
// over the 60-second wall regardless of grader CPU speed. Stage 1 always
// runs, so every cube keeps a valid answer. Sized from measured practice
// totals: baseline 2a2013b spends ~876M nodes for ~42s locally.
const TOTAL_NODE_CAP = 1300000000;
let totalNodesUsed = 0;
// Stage 6 stops earlier than the other optional stages so later cubes
// keep budget for their stage 3a/4 searches (which hold proven gains,
// e.g. i009's 20->19 from stage 4 pass 2 on the practice set).
const STAGE6_TOTAL_LIMIT = 950000000;
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  if (fromFacelets(facelets) === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(facelets, NODE_BUDGET) ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
