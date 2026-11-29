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
  const leftover = nodeBudget - used;
  if (best && leftover > 5000000) {
    const r = solveViewWasm(bestCube, leftover, 17);
    if (r.moves) {
      const m = mapMovesBack(bestInv ? r.moves.slice().reverse().map(invMove) : r.moves, VIEWS[bestVi]);
      if (m.length < best.length) best = m;
    }
  }
  return best;
}

// ------------------------------------------------------------------------ main
const NODE_BUDGET = 60000000;
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  if (fromFacelets(facelets) === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(facelets, NODE_BUDGET) ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
