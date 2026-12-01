// Rubik's Cube solver core (C -> WebAssembly) for rubiks-cube-solver-01-run-20261129.
// Same two-phase design as the JavaScript entry (own implementation of
// Kociemba's algorithm), ported to C for speed so the phase-1 collection can
// run deeper (to 16-17 moves) inside the same 60-second wall. Deterministic:
// the search is cut off by a fixed node budget, never by the clock.
//
// Interface (all pointers into exported linear memory):
//   init()                                    build tables once
//   solve(in, budget, maxD, out) -> length    in: 40 bytes cp[8] co[8] ep[12] eo[12]
//                                             out: solution moves (0..17), max 32
#include <stdint.h>
#include <stddef.h>
#ifdef __wasm__
void* memcpy(void* dst, const void* src, size_t n) { uint8_t* d = dst; const uint8_t* s = src; for (size_t i = 0; i < n; i++) d[i] = s[i]; return dst; }
void* memset(void* dst, int v, size_t n) { uint8_t* d = dst; for (size_t i = 0; i < n; i++) d[i] = v; return dst; }
#endif

typedef struct { uint8_t cp[8], co[8], ep[12], eo[12]; } Cubie;

static const Cubie BASIC[6] = {
  {{3,0,1,2,4,5,6,7},{0,0,0,0,0,0,0,0},{3,0,1,2,4,5,6,7,8,9,10,11},{0,0,0,0,0,0,0,0,0,0,0,0}}, // U
  {{4,1,2,0,7,5,6,3},{2,0,0,1,1,0,0,2},{8,1,2,3,11,5,6,7,4,9,10,0},{0,0,0,0,0,0,0,0,0,0,0,0}}, // R
  {{1,5,2,3,0,4,6,7},{1,2,0,0,2,1,0,0},{0,9,2,3,4,8,6,7,1,5,10,11},{0,1,0,0,0,1,0,0,1,1,0,0}}, // F
  {{0,1,2,3,5,6,7,4},{0,0,0,0,0,0,0,0},{0,1,2,3,5,6,7,4,8,9,10,11},{0,0,0,0,0,0,0,0,0,0,0,0}}, // D
  {{0,2,6,3,4,1,5,7},{0,1,2,0,0,2,1,0},{0,1,10,3,4,5,9,7,8,2,6,11},{0,0,0,0,0,0,0,0,0,0,0,0}}, // L
  {{0,1,3,7,4,5,2,6},{0,0,1,2,0,0,2,1},{0,1,2,11,4,5,6,10,8,9,3,7},{0,0,0,1,0,0,0,1,0,0,1,1}}, // B
};
static Cubie MOVES[18];
static void compose(const Cubie* a, const Cubie* b, Cubie* r) {
  for (int i = 0; i < 8; i++) { int f = b->cp[i]; r->cp[i] = a->cp[f]; r->co[i] = (a->co[f] + b->co[i]) % 3; }
  for (int i = 0; i < 12; i++) { int f = b->ep[i]; r->ep[i] = a->ep[f]; r->eo[i] = (a->eo[f] + b->eo[i]) & 1; }
}
static void identity(Cubie* c) {
  for (int i = 0; i < 8; i++) { c->cp[i] = i; c->co[i] = 0; }
  for (int i = 0; i < 12; i++) { c->ep[i] = i; c->eo[i] = 0; }
}

// ---------------------------------------------------------------- coordinates
static int Cnk(int n, int k) { if (k < 0 || k > n) return 0; int r = 1; for (int i = 0; i < k; i++) r = r * (n - i) / (i + 1); return r; }
static int twistCoord(const Cubie* c) { int x = 0; for (int i = 0; i < 7; i++) x = x * 3 + c->co[i]; return x; }
static int flipCoord(const Cubie* c) { int x = 0; for (int i = 0; i < 11; i++) x = x * 2 + c->eo[i]; return x; }
static int sliceCoord(const Cubie* c) { int x = 0, k = 0; for (int i = 0; i < 12; i++) if (c->ep[i] >= 8) x += Cnk(i, ++k); return x; }
static int permCoord(const uint8_t* p, int n) {
  int x = 0;
  for (int i = 0; i < n; i++) { int cnt = 0; for (int j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++; x = x * (n - i) + cnt; }
  return x;
}
static int cornerCoord(const Cubie* c) { return permCoord(c->cp, 8); }
static int udEdgeCoord(const Cubie* c) { return permCoord(c->ep, 8); }
static int slicePermCoord(const Cubie* c) { uint8_t t[4]; for (int i = 0; i < 4; i++) t[i] = c->ep[8 + i] - 8; return permCoord(t, 4); }
static void permFromCoord(int x, int n, uint8_t* p) {
  int fact[13]; fact[0] = 1; for (int i = 1; i <= n; i++) fact[i] = fact[i - 1] * i;
  int used[12] = {0};
  for (int i = 0; i < n; i++) {
    int k = x / fact[n - 1 - i]; x -= k * fact[n - 1 - i];
    for (int v = 0; v < n; v++) if (!used[v]) { if (k == 0) { p[i] = v; used[v] = 1; break; } k--; }
  }
}
static const int COORD_SIZE[6] = {2187, 2048, 495, 40320, 40320, 24};
static int coordOf(int kind, const Cubie* c) {
  switch (kind) {
    case 0: return twistCoord(c); case 1: return flipCoord(c); case 2: return sliceCoord(c);
    case 3: return cornerCoord(c); case 4: return udEdgeCoord(c); default: return slicePermCoord(c);
  }
}
static void cubieFor(int kind, int x, Cubie* c) {
  identity(c);
  if (kind == 0) { int s = 0; for (int i = 6; i >= 0; i--) { c->co[i] = x % 3; s += c->co[i]; x /= 3; } c->co[7] = (3 - s % 3) % 3; }
  else if (kind == 1) { int s = 0; for (int i = 10; i >= 0; i--) { c->eo[i] = x & 1; s += c->eo[i]; x >>= 1; } c->eo[11] = s & 1; }
  else if (kind == 2) {
    int pos[4], np = 0, xx = x;
    for (int i = 11, k = 4; k > 0; i--) { int v = Cnk(i, k); if (xx >= v) { xx -= v; pos[np++] = i; k--; } }
    int isSlicePos[12] = {0}; for (int i = 0; i < 4; i++) isSlicePos[pos[i]] = 1;
    int ud = 0, sl = 8;
    for (int i = 0; i < 12; i++) c->ep[i] = isSlicePos[i] ? sl++ : ud++;
  }
  else if (kind == 3) permFromCoord(x, 8, c->cp);
  else if (kind == 4) permFromCoord(x, 8, c->ep);
  else { uint8_t t[4]; permFromCoord(x, 4, t); for (int i = 0; i < 4; i++) c->ep[8 + i] = t[i] + 8; }
}

// --------------------------------------------------------------------- tables
static int32_t moveTable[6][40320 * 18];
static int8_t pruneTS[2187 * 495], pruneFS[2048 * 495], pruneTF[2187 * 2048];
static int8_t pruneCS[40320 * 24], pruneES[40320 * 24];
static int32_t bfsQueue[2187 * 2048];
static void bfsPrune(int sizeA, int sizeB, int startA, int startB, const int32_t* tA, const int32_t* tB, const int* moves, int nmoves, int8_t* out) {
  int total = sizeA * sizeB;
  for (int i = 0; i < total; i++) out[i] = -1;
  int head = 0, tail = 0;
  int s = startA * sizeB + startB;
  out[s] = 0; bfsQueue[tail++] = s;
  while (head < tail) {
    int cur = bfsQueue[head++];
    int a = cur / sizeB, b = cur % sizeB;
    int8_t d = out[cur] + 1;
    for (int i = 0; i < nmoves; i++) {
      int m = moves[i];
      int na = tA[a * 18 + m], nb = tB[b * 18 + m];
      int nidx = na * sizeB + nb;
      if (out[nidx] < 0) { out[nidx] = d; bfsQueue[tail++] = nidx; }
    }
  }
}
static int P2_MOVES[10], P2_N = 0;
static int ALL_MOVES[18];
static int allowedAfter(int prevFace, const int* moves, int nmoves, int* out) {
  int n = 0;
  for (int i = 0; i < nmoves; i++) {
    int m = moves[i], f = m / 3;
    if (prevFace < 0) { out[n++] = m; continue; }
    if (f == prevFace) continue;
    // opposite faces only in U<D, R<L, F<B order: face pairs (0,3),(1,4),(2,5)
    if (f % 3 == prevFace % 3 && f < prevFace) continue;
    out[n++] = m;
  }
  return n;
}
static int P1_ALLOWED[7][18], P1_ALLOWED_N[7];
static int P2_ALLOWED[7][10], P2_ALLOWED_N[7];

static void buildMitm(void);
__attribute__((export_name("init")))
int init(void) {
  for (int f = 0; f < 6; f++) {
    Cubie m; identity(&m);
    for (int p = 0; p < 3; p++) { Cubie t; compose(&m, &BASIC[f], &t); m = t; MOVES[f * 3 + p] = m; }
  }
  for (int i = 0; i < 18; i++) ALL_MOVES[i] = i;
  for (int m = 0; m < 18; m++) { int f = m / 3; if (f == 0 || f == 3 || m % 3 == 1) P2_MOVES[P2_N++] = m; }
  for (int pf = -1; pf < 6; pf++) {
    P1_ALLOWED_N[pf + 1] = allowedAfter(pf, ALL_MOVES, 18, P1_ALLOWED[pf + 1]);
    P2_ALLOWED_N[pf + 1] = allowedAfter(pf, P2_MOVES, P2_N, P2_ALLOWED[pf + 1]);
  }
  // self-check coordinate representatives
  for (int kind = 0; kind < 6; kind++)
    for (int x = 0; x < COORD_SIZE[kind]; x++) {
      Cubie c; cubieFor(kind, x, &c);
      if (coordOf(kind, &c) != x) return -(kind * 100000 + x) - 1;
    }
  for (int kind = 0; kind < 6; kind++)
    for (int x = 0; x < COORD_SIZE[kind]; x++) {
      Cubie c; cubieFor(kind, x, &c);
      for (int m = 0; m < 18; m++) { Cubie r; compose(&c, &MOVES[m], &r); moveTable[kind][x * 18 + m] = coordOf(kind, &r); }
    }
  bfsPrune(2187, 495, 0, 494, moveTable[0], moveTable[2], ALL_MOVES, 18, pruneTS);
  bfsPrune(2048, 495, 0, 494, moveTable[1], moveTable[2], ALL_MOVES, 18, pruneFS);
  bfsPrune(2187, 2048, 0, 0, moveTable[0], moveTable[1], ALL_MOVES, 18, pruneTF);
  bfsPrune(40320, 24, 0, 0, moveTable[3], moveTable[5], P2_MOVES, P2_N, pruneCS);
  bfsPrune(40320, 24, 0, 0, moveTable[4], moveTable[5], P2_MOVES, P2_N, pruneES);
  return 0;
}

// --------------------------------------------------------------------- search
static long long nodes, budget;
static int aborted;
static uint8_t p1Path[20], p2Path[20];
static Cubie rootCube;
// phase-2 failure memo (open addressing)
#define P2_HASH_SIZE (1 << 22)
#define P2_HASH_MASK (P2_HASH_SIZE - 1)
static int64_t p2HashKeys[P2_HASH_SIZE];
static int8_t p2HashVals[P2_HASH_SIZE];
static int p2HashCount;
static int p2HashGet(int64_t key) {
  uint32_t h = (uint32_t)(key * 2654435761ULL) >> 10 & P2_HASH_MASK;
  while (1) {
    int64_t k = p2HashKeys[h];
    if (k == 0) return -1;
    if (k == key + 1) return p2HashVals[h];
    h = (h + 1) & P2_HASH_MASK;
  }
}
static void p2HashSet(int64_t key, int val) {
  if (p2HashCount > 3000000) { for (int i = 0; i < P2_HASH_SIZE; i++) p2HashKeys[i] = 0; p2HashCount = 0; }
  uint32_t h = (uint32_t)(key * 2654435761ULL) >> 10 & P2_HASH_MASK;
  while (1) {
    int64_t k = p2HashKeys[h];
    if (k == 0) { p2HashKeys[h] = key + 1; p2HashVals[h] = val; p2HashCount++; return; }
    if (k == key + 1) { if (val > p2HashVals[h]) p2HashVals[h] = val; return; }
    h = (h + 1) & P2_HASH_MASK;
  }
}
static int p2OrdMoves[20][10], p2OrdDist[20][10];
static int phase2DFS(int cp, int ep, int sp, int rem, int prevFace, int depth) {
  if (aborted) return 0;
  if (++nodes > budget) { aborted = 1; return 0; }
  int d = pruneCS[cp * 24 + sp] > pruneES[ep * 24 + sp] ? pruneCS[cp * 24 + sp] : pruneES[ep * 24 + sp];
  if (d > rem) return 0;
  if (rem == 0) return cp == 0 && ep == 0 && sp == 0;
  int64_t key = (((int64_t)cp * 40320 + ep) * 24 + sp) * 7 + prevFace + 1;
  int seen = p2HashGet(key);
  if (seen >= rem) return 0;
  int* om = p2OrdMoves[depth]; int* od = p2OrdDist[depth]; int on = 0;
  for (int i = 0; i < P2_ALLOWED_N[prevFace + 1]; i++) {
    int m = P2_ALLOWED[prevFace + 1][i];
    int ncp = moveTable[3][cp * 18 + m], nep = moveTable[4][ep * 18 + m], nsp = moveTable[5][sp * 18 + m];
    int nd = pruneCS[ncp * 24 + nsp] > pruneES[nep * 24 + nsp] ? pruneCS[ncp * 24 + nsp] : pruneES[nep * 24 + nsp];
    int j = on++;
    while (j > 0 && od[j - 1] > nd) { om[j] = om[j - 1]; od[j] = od[j - 1]; j--; }
    om[j] = m; od[j] = nd;
  }
  for (int oi = 0; oi < on; oi++) {
    int m = om[oi];
    p2Path[depth] = m;
    if (phase2DFS(moveTable[3][cp * 18 + m], moveTable[4][ep * 18 + m], moveTable[5][sp * 18 + m], rem - 1, m / 3, depth + 1)) return 1;
    if (aborted) return 0;
  }
  if (!aborted) p2HashSet(key, rem);
  return 0;
}
static int tryPhase2Coords(int cp, int ep, int sp, int bound, uint8_t* out) {
  int lb = pruneCS[cp * 24 + sp] > pruneES[ep * 24 + sp] ? pruneCS[cp * 24 + sp] : pruneES[ep * 24 + sp];
  for (int b = lb; b <= bound; b++) {
    if (phase2DFS(cp, ep, sp, b, -1, 0)) { for (int i = 0; i < b; i++) out[i] = p2Path[i]; return b; }
    if (aborted) return -1;
  }
  return -1;
}
// G1 state collection
#define MAX_G1 200000
typedef struct { uint8_t path[18]; uint8_t depth; int32_t cp, ep, sp; int16_t score; } G1State;
static G1State g1States[MAX_G1];
static int g1Count;
#define G1_HASH_SIZE (1 << 19)
#define G1_HASH_MASK (G1_HASH_SIZE - 1)
static int64_t g1HashKeys[G1_HASH_SIZE];
static int g1HashHas(int64_t key) {
  uint32_t h = (uint32_t)(key * 2654435761ULL) >> 13 & G1_HASH_MASK;
  while (1) { int64_t k = g1HashKeys[h]; if (k == 0) return 0; if (k == key + 1) return 1; h = (h + 1) & G1_HASH_MASK; }
}
static void g1HashAdd(int64_t key) {
  uint32_t h = (uint32_t)(key * 2654435761ULL) >> 13 & G1_HASH_MASK;
  while (1) { int64_t k = g1HashKeys[h]; if (k == 0) { g1HashKeys[h] = key + 1; return; } if (k == key + 1) return; h = (h + 1) & G1_HASH_MASK; }
}
static long long collectBudget;
static int collectDone;
static int ordMoves[20][18], ordDist[20][18];
static void collectDFS(int twist, int flip, int slice, int depth, int maxDepth, int prevFace) {
  if (collectDone) return;
  if (++nodes > collectBudget) { collectDone = 1; return; }
  int d = pruneTS[twist * 495 + slice];
  if (pruneFS[flip * 495 + slice] > d) d = pruneFS[flip * 495 + slice];
  if (pruneTF[twist * 2048 + flip] > d) d = pruneTF[twist * 2048 + flip];
  if (d > maxDepth - depth) return;
  if (twist == 0 && flip == 0 && slice == 494) {
    Cubie cube = rootCube;
    for (int i = 0; i < depth; i++) { Cubie t; compose(&cube, &MOVES[p1Path[i]], &t); cube = t; }
    int cp = cornerCoord(&cube), ep = udEdgeCoord(&cube), sp = slicePermCoord(&cube);
    int64_t key = ((int64_t)cp * 40320 + ep) * 24 + sp;
    if (!g1HashHas(key)) {
      g1HashAdd(key);
      int lb2 = pruneCS[cp * 24 + sp] > pruneES[ep * 24 + sp] ? pruneCS[cp * 24 + sp] : pruneES[ep * 24 + sp];
      G1State* st = &g1States[g1Count++];
      for (int i = 0; i < depth; i++) st->path[i] = p1Path[i];
      st->depth = depth; st->cp = cp; st->ep = ep; st->sp = sp; st->score = depth + lb2;
      if (g1Count >= MAX_G1) { collectDone = 1; return; }
    }
  }
  if (depth == maxDepth) return;
  int* om = ordMoves[depth]; int* od = ordDist[depth]; int on = 0;
  for (int i = 0; i < P1_ALLOWED_N[prevFace + 1]; i++) {
    int m = P1_ALLOWED[prevFace + 1][i];
    int nt = moveTable[0][twist * 18 + m], nf = moveTable[1][flip * 18 + m], ns = moveTable[2][slice * 18 + m];
    int nd = pruneTS[nt * 495 + ns];
    if (pruneFS[nf * 495 + ns] > nd) nd = pruneFS[nf * 495 + ns];
    if (pruneTF[nt * 2048 + nf] > nd) nd = pruneTF[nt * 2048 + nf];
    int j = on++;
    while (j > 0 && od[j - 1] > nd) { om[j] = om[j - 1]; od[j] = od[j - 1]; j--; }
    om[j] = m; od[j] = nd;
  }
  for (int oi = 0; oi < on; oi++) {
    int m = om[oi];
    p1Path[depth] = m;
    collectDFS(moveTable[0][twist * 18 + m], moveTable[1][flip * 18 + m], moveTable[2][slice * 18 + m], depth + 1, maxDepth, m / 3);
    if (collectDone) return;
  }
}
static void sortG1(int lo, int hi) { // quicksort by (score, depth)
  if (lo >= hi) return;
  G1State piv = g1States[(lo + hi) / 2];
  int i = lo, j = hi;
  while (i <= j) {
    while (g1States[i].score < piv.score || (g1States[i].score == piv.score && g1States[i].depth < piv.depth)) i++;
    while (g1States[j].score > piv.score || (g1States[j].score == piv.score && g1States[j].depth > piv.depth)) j--;
    if (i <= j) { G1State t = g1States[i]; g1States[i] = g1States[j]; g1States[j] = t; i++; j--; }
  }
  sortG1(lo, j); sortG1(i, hi);
}
__attribute__((export_name("solve")))
int solve(const uint8_t* in, int nodeBudget, int maxD, uint8_t* out) {
  Cubie cube;
  for (int i = 0; i < 8; i++) { cube.cp[i] = in[i]; cube.co[i] = in[8 + i]; }
  for (int i = 0; i < 12; i++) { cube.ep[i] = in[16 + i]; cube.eo[i] = in[28 + i]; }
  rootCube = cube;
  nodes = 0; budget = nodeBudget; aborted = 0;
  int twist = twistCoord(&cube), flip = flipCoord(&cube), slice = sliceCoord(&cube);
  int lb1 = pruneTS[twist * 495 + slice];
  if (pruneFS[flip * 495 + slice] > lb1) lb1 = pruneFS[flip * 495 + slice];
  if (pruneTF[twist * 2048 + flip] > lb1) lb1 = pruneTF[twist * 2048 + flip];
  g1Count = 0;
  for (int i = 0; i < G1_HASH_SIZE; i++) g1HashKeys[i] = 0;
  collectBudget = nodeBudget / 2; collectDone = 0;
  for (int d1 = lb1; d1 <= maxD && !collectDone; d1++) collectDFS(twist, flip, slice, 0, d1, -1);
  sortG1(0, g1Count - 1);
  int bestLen = -1;
  uint8_t best[32];
  for (int i = 0; i < g1Count; i++) {
    if (aborted) break;
    G1State* st = &g1States[i];
    if (bestLen > 0 && st->score >= bestLen) break;
    int bound = (bestLen > 0 ? bestLen - 1 : 26) - st->depth;
    uint8_t rest[32];
    int rl = tryPhase2Coords(st->cp, st->ep, st->sp, bound, rest);
    if (rl >= 0) {
      bestLen = st->depth + rl;
      for (int k = 0; k < st->depth; k++) best[k] = st->path[k];
      for (int k = 0; k < rl; k++) best[st->depth + k] = rest[k];
    }
  }
  if (bestLen < 0) return -1;
  for (int i = 0; i < bestLen; i++) out[i] = best[i];
  return bestLen;
}
__attribute__((export_name("nodesUsed")))
int nodesUsed(void) { return (int)nodes; }
// Stage 14: minimum G1 score (depth + phase-2 lower bound) seen by the last
// solve() collection; -1 when no G1 state was collected. Used by the
// wrapper to rank views by G1-native potential.
__attribute__((export_name("lastMinScore")))
int lastMinScore(void) { return g1Count > 0 ? g1States[0].score : -1; }
static uint8_t scratch[256];
__attribute__((export_name("scratchPtr")))
uint8_t* scratchPtr(void) { return scratch; }

// ------------------------------------------------- meet-in-the-middle table
// All cube states within 5 moves of solved, for window shortening below.
#define MITM_SIZE (1 << 21)
#define MITM_MASK (MITM_SIZE - 1)
typedef struct { uint64_t lo; uint32_t hi; int8_t dist; uint8_t used; } MitmEntry;
static MitmEntry mitm[MITM_SIZE];
static void encodeCubie(const Cubie* c, uint64_t* lo, uint32_t* hi) {
  int cp = cornerCoord(c), co = twistCoord(c), eo = flipCoord(c);
  // full edge permutation coordinate (12! < 2^29)
  int ep = 0;
  for (int i = 0; i < 12; i++) { int cnt = 0; for (int j = i + 1; j < 12; j++) if (c->ep[j] < c->ep[i]) cnt++; ep = ep * (12 - i) + cnt; }
  *lo = (uint64_t)cp | ((uint64_t)co << 16) | ((uint64_t)eo << 28);
  *hi = (uint32_t)ep;
}
static int mitmGet(const Cubie* c) {
  uint64_t lo; uint32_t hi; encodeCubie(c, &lo, &hi);
  uint32_t h = (uint32_t)((lo * 2654435761ULL) ^ (hi * 40503ULL)) >> 11 & MITM_MASK;
  while (1) {
    MitmEntry* e = &mitm[h];
    if (!e->used) return -1;
    if (e->lo == lo && e->hi == hi) return e->dist;
    h = (h + 1) & MITM_MASK;
  }
}
static void mitmPut(const Cubie* c, int dist) {
  uint64_t lo; uint32_t hi; encodeCubie(c, &lo, &hi);
  uint32_t h = (uint32_t)((lo * 2654435761ULL) ^ (hi * 40503ULL)) >> 11 & MITM_MASK;
  while (1) {
    MitmEntry* e = &mitm[h];
    if (!e->used) { e->used = 1; e->lo = lo; e->hi = hi; e->dist = dist; return; }
    if (e->lo == lo && e->hi == hi) return;
    h = (h + 1) & MITM_MASK;
  }
}
static Cubie mitmQueue[600000];
static void buildMitm(void) {
  Cubie id; identity(&id);
  mitmPut(&id, 0);
  int head = 0, tail = 0;
  mitmQueue[tail++] = id;
  int levelStart = 0, levelEnd = 1;
  for (int d = 1; d <= 5; d++) {
    for (int i = levelStart; i < levelEnd; i++) {
      for (int m = 0; m < 18; m++) {
        Cubie r; compose(&mitmQueue[i], &MOVES[m], &r);
        if (mitmGet(&r) < 0) { mitmPut(&r, d); if (tail < 600000) mitmQueue[tail++] = r; }
      }
    }
    levelStart = levelEnd; levelEnd = tail;
  }
}
// ------------------------------------------------------- window shortening
// Try to replace a window of the solution with a shorter move sequence
// connecting the same two cube states, via IDA* guided by the phase-1
// distance and finished through the meet-in-the-middle table.
static long long wNodes, wBudget;
static int wAborted;
static uint8_t wPath[24];
static int wFoundLen;
static int wDFS(const Cubie* c, int depth, int bound, int prevFace, const Cubie* targetInv) {
  if (wAborted) return 0;
  if (++wNodes > wBudget) { wAborted = 1; return 0; }
  // state relative to target: solve c * targetInv? We search for moves M with
  // c*M == target, i.e. M solves (target^-1 * c)^-1 ... use rel = targetInv ∘ c:
  // rel == identity iff c == target. Applying move m to c: rel' = targetInv ∘ (c∘m).
  // We track rel directly: rel' = rel ∘ m is wrong; instead track c and test
  // mitm on (c^-1 * target) is costly. Simpler: caller passes the sub-cube
  // S = A^-1 * B and we solve S to identity; here c is the current sub-state.
  int md = mitmGet(c);
  if (md >= 0 && depth + md <= bound) {
    // reconstruct greedily through the table
    Cubie cur = *c;
    int d = md, pos = depth;
    while (d > 0) {
      int advanced = 0;
      for (int m = 0; m < 18; m++) {
        Cubie r; compose(&cur, &MOVES[m], &r);
        if (mitmGet(&r) == d - 1) { wPath[pos++] = m; cur = r; d--; advanced = 1; break; }
      }
      if (!advanced) return 0;
    }
    wFoundLen = pos;
    return 1;
  }
  int tw = twistCoord(c), fl = flipCoord(c), sl = sliceCoord(c);
  int h = pruneTS[tw * 495 + sl];
  if (pruneFS[fl * 495 + sl] > h) h = pruneFS[fl * 495 + sl];
  if (pruneTF[tw * 2048 + fl] > h) h = pruneTF[tw * 2048 + fl];
  if (depth + h > bound) return 0;
  if (depth == bound) return 0;
  for (int i = 0; i < P1_ALLOWED_N[prevFace + 1]; i++) {
    int m = P1_ALLOWED[prevFace + 1][i];
    Cubie r; compose(c, &MOVES[m], &r);
    wPath[depth] = m;
    if (wDFS(&r, depth + 1, bound, m / 3, targetInv)) return 1;
    if (wAborted) return 0;
  }
  return 0;
}
static void inverseCubie(const Cubie* c, Cubie* r) {
  identity(r);
  for (int i = 0; i < 8; i++) { r->cp[c->cp[i]] = i; r->co[c->cp[i]] = (3 - c->co[i]) % 3; }
  for (int i = 0; i < 12; i++) { r->ep[c->ep[i]] = i; r->eo[c->ep[i]] = c->eo[i]; }
}
// Experiment (not wired into the entry): window shortening via IDA* +
// meet-in-the-middle. Tested 2026-11-30: no improvement on practice cubes
// within 20M nodes/cube, so the entry does not call it.
static int shorten(const uint8_t* in, const uint8_t* movesIn, int len, int nodeBudget, uint8_t* out) {
  Cubie start;
  for (int i = 0; i < 8; i++) { start.cp[i] = in[i]; start.co[i] = in[8 + i]; }
  for (int i = 0; i < 12; i++) { start.ep[i] = in[16 + i]; start.eo[i] = in[28 + i]; }
  uint8_t cur[32];
  for (int i = 0; i < len; i++) cur[i] = movesIn[i];
  int curLen = len;
  wNodes = 0; wBudget = nodeBudget; wAborted = 0;
  // states along the current solution
  for (int win = 10; win >= 6 && !wAborted; win--) {
    for (int s = 0; s + win <= curLen && !wAborted; s++) {
      Cubie a = start;
      for (int i = 0; i < s; i++) { Cubie t; compose(&a, &MOVES[cur[i]], &t); a = t; }
      Cubie b = a;
      for (int i = s; i < s + win; i++) { Cubie t; compose(&b, &MOVES[cur[i]], &t); b = t; }
      // sub-cube S = A^-1 * B: solving S with moves M gives A*M = B
      Cubie aInv; inverseCubie(&a, &aInv);
      Cubie sub; compose(&aInv, &b, &sub);
      // IDA* from sub to identity with bound win-1: search moves applied to
      // sub that reach identity == moves M with sub*M = id, i.e. A^-1*B*M=id
      // => B*M = A. Wrong direction: we need M with A*M = B, i.e. M solves
      // B^-1*A... Use sub2 = B^-1 * A: sub2 * M = id  <=>  M = A^-1 * B. Yes.
      Cubie bInv; inverseCubie(&b, &bInv);
      Cubie sub2; compose(&bInv, &a, &sub2);
      wFoundLen = -1;
      if (wDFS(&sub2, 0, win - 1, -1, NULL) && wFoundLen >= 0 && wFoundLen < win) {
        // verify: A * wPath == B
        Cubie chk = a;
        for (int i = 0; i < wFoundLen; i++) { Cubie t; compose(&chk, &MOVES[wPath[i]], &t); chk = t; }
        int same = 1;
        for (int i = 0; i < 8; i++) if (chk.cp[i] != b.cp[i] || chk.co[i] != b.co[i]) same = 0;
        for (int i = 0; i < 12; i++) if (chk.ep[i] != b.ep[i] || chk.eo[i] != b.eo[i]) same = 0;
        if (same) {
          uint8_t next[32]; int n = 0;
          for (int i = 0; i < s; i++) next[n++] = cur[i];
          for (int i = 0; i < wFoundLen; i++) next[n++] = wPath[i];
          for (int i = s + win; i < curLen; i++) next[n++] = cur[i];
          for (int i = 0; i < n; i++) cur[i] = next[i];
          curLen = n;
          s = -1; // restart scan at this window size
        }
      }
    }
  }
  for (int i = 0; i < curLen; i++) out[i] = cur[i];
  return curLen;
}
