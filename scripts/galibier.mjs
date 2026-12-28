// One-off build of worlds/routes/galibier/ from IGN open data (Licence Ouverte 2.0): the D902 from Valloire to the
// summit (BD TOPO), its heights and the terrain around it (LiDAR HD, RGE ALTI where LiDAR has none), aerial photos of
// that terrain (ORTHO-EXPRESS) and what stands on it (BD TOPO buildings, forest, place names, the tunnel).
// Run: node scripts/galibier.mjs (`--scenery` keeps the road and heights on disk and rebuilds only the photos and
// scenery; these need sharp, which is not a dependency of the app: npm i --no-save sharp. `--heights` keeps the road,
// photos and scenery on disk and rebuilds only the heights. `--detail` keeps all of that and rebuilds only the detail:
// the mid-distance grid, the sharp photo tiles beside the road and the trees; `--detail=mid`, `=tiles` or `=trees` for one)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const OUT = new URL('../worlds/routes/galibier/', import.meta.url);
const START = [6.43185, 45.16515]; // the roundabout in Valloire's centre
const BOX = [45.04, 6.37, 45.18, 6.47]; // lat/lon box holding the climb
const R = 6371008.8;

// --- road: D902 pieces, chained from Valloire to the highest point (tunnel excluded: closed to bikes) ---------------
const wfs = new URL('https://data.geopf.fr/wfs/ows');
Object.entries({
  SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: 'BDTOPO_V3:troncon_de_route', OUTPUTFORMAT: 'application/json', COUNT: '2000',
  CQL_FILTER: `cpx_numero='D902' AND BBOX(geometrie,${BOX.join(',')},'urn:ogc:def:crs:EPSG::4326')`,
}).forEach(([k, v]) => wfs.searchParams.set(k, v));
const { features } = await (await fetch(wfs)).json();
const pieces = features.filter((f) => +f.properties.position_par_rapport_au_sol >= 0).map((f) => f.geometry.coordinates);

const key = ([lon, lat]) => `${lon.toFixed(7)},${lat.toFixed(7)}`;
const lon0 = (BOX[1] + BOX[3]) / 2, lat0 = (BOX[0] + BOX[2]) / 2, kx = (Math.PI / 180) * R * Math.cos((lat0 * Math.PI) / 180), kz = (Math.PI / 180) * R;
const local = ([lon, lat]) => [(lon - lon0) * kx, -(lat - lat0) * kz]; // x east, z south (metres)
const len = (c) => c.slice(1).reduce((s, p, i) => s + Math.hypot(...local(p).map((v, j) => v - local(c[i])[j])), 0);

const edges = new Map(); // node → [{ to, w, coords }]
const node = new Map(); // key → coordinate
for (const c of pieces) {
  const a = key(c[0]), b = key(c.at(-1)), w = len(c);
  node.set(a, c[0]); node.set(b, c.at(-1));
  (edges.get(a) ?? edges.set(a, []).get(a)).push({ to: b, w, coords: c });
  (edges.get(b) ?? edges.set(b, []).get(b)).push({ to: a, w, coords: [...c].reverse() });
}
const nearest = (p) => [...node].reduce((best, [k, c]) => (Math.hypot(...local(c).map((v, j) => v - local(p)[j])) < best.d ? { k, d: Math.hypot(...local(c).map((v, j) => v - local(p)[j])) } : best), { k: '', d: Infinity }).k;
const from = nearest(START), to = [...node].reduce((a, b) => (b[1][2] > a[1][2] ? b : a))[0];

// Dijkstra (a few hundred nodes: a plain scan is enough)
const dist = new Map([[from, 0]]), prev = new Map(), done = new Set();
while (true) {
  let u, du = Infinity;
  for (const [k, d] of dist) if (!done.has(k) && d < du) { u = k; du = d; }
  if (!u || u === to) break;
  done.add(u);
  for (const e of edges.get(u) ?? []) if (du + e.w < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, du + e.w); prev.set(e.to, { from: u, e }); }
}
const path = [];
for (let k = to; k !== from; k = prev.get(k).from) path.unshift(...prev.get(k).e.coords.slice(1));
path.unshift(node.get(from));

// resample every 10 m along the road (x, z, surveyed height)
const pts = path.map((c) => [...local(c), c[2]]);
const acc = [0];
for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
const L = acc.at(-1);
const at = (d) => {
  let i = acc.findIndex((a) => a >= d);
  if (i <= 0) i = 1;
  const t = (d - acc[i - 1]) / (acc[i] - acc[i - 1] || 1);
  return pts[i - 1].map((v, j) => v + (pts[i][j] - v) * t);
};
const line = Array.from({ length: Math.floor(L / 10) + 1 }, (_, i) => at(Math.min(L, i * 10)));
line[line.length - 1] = at(L);

// heights: LiDAR HD's bare ground, RGE ALTI where LiDAR has none (−99999). Within 0.3 m of each other here, but both
// a few metres off BD TOPO's own road heights in places.
const ALTI = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';
async function heights(xz, resource = 'ign_lidar_hd_mnt_mono_wld') {
  const body = JSON.stringify({
    lon: xz.map(([x]) => (lon0 + x / kx).toFixed(7)).join('|'), lat: xz.map(([, z]) => (lat0 - z / kz).toFixed(7)).join('|'),
    resource, zonly: 'true', delimiter: '|',
  });
  for (let tries = 0; ; tries++) {
    try {
      const r = await fetch(ALTI, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (r.ok) {
        const h = (await r.json()).elevations, gaps = xz.filter((_, i) => h[i] < -100);
        if (gaps.length && resource !== 'ign_rge_alti_wld') {
          const fill = await heights(gaps, 'ign_rge_alti_wld');
          let k = 0;
          h.forEach((v, i) => { if (v < -100) h[i] = fill[k++]; });
        }
        return h;
      }
      if (tries > 4) throw new Error(`altimetry ${r.status}`);
    } catch (err) { if (tries > 4) throw err; }
    await new Promise((res) => setTimeout(res, 1000 * (tries + 1)));
  }
}
async function many(xz, label) { // 5000 points a request, 3 at a time: the API allows 5 a second
  const out = new Float64Array(xz.length), BATCH = 5000, n = Math.ceil(xz.length / BATCH);
  for (let b = 0; b < n; b += 3) {
    await Promise.all(Array.from({ length: Math.min(3, n - b) }, async (_, k) => {
      out.set(await heights(xz.slice((b + k) * BATCH, (b + k + 1) * BATCH)), (b + k) * BATCH);
    }));
    process.stdout.write(`\r${label} ${Math.min(100, Math.round(((b + 3) / n) * 100))} %`);
  }
  process.stdout.write('\n');
  return out;
}

// the road's height every 10 m from LiDAR. On a bridge LiDAR has the stream bed under it (the deck isn't ground), so
// bridges (BD TOPO pieces above the ground) take a straight line between the heights at their two ends.
const kept = process.argv.some((a) => /^--(scenery|heights|detail)/.test(a)) ? JSON.parse(readFileSync(new URL('route.json', OUT))) : null;
const road = kept?.line ?? line.map(([x, z]) => [+x.toFixed(1), +z.toFixed(1)]);
const bridges = features.filter((f) => +f.properties.position_par_rapport_au_sol > 0).map((f) => f.geometry.coordinates.map(local));
const offSegment = ([x, z], [ax, az], [bx, bz]) => {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - t * dx, z - az - t * dz);
};
const onBridge = road.map((p) => bridges.some((c) => c.slice(1).some((b, i) => offSegment(p, c[i], b) < 2)));
const roadH = Array.from(await many(road, 'road'));
for (let i = 0; i < road.length; i++) {
  if (!onBridge[i]) continue;
  let j = i;
  while (j < road.length && onBridge[j]) j++;
  const a = Math.max(0, i - 1), b = Math.min(road.length - 1, j);
  for (let k = i; k < j; k++) roadH[k] = roadH[a] + ((roadH[b] - roadH[a]) * (k - a)) / (b - a || 1);
  i = j;
}
console.log(`${onBridge.filter(Boolean).length} road points on ${bridges.length} bridges`);
const along = [0];
for (let i = 1; i < road.length; i++) along.push(along[i - 1] + Math.hypot(road[i][0] - road[i - 1][0], road[i][1] - road[i - 1][1]));
const roadL = along.at(-1);
const hAt = (d) => { const i = Math.max(1, along.findIndex((a) => a >= d)), t = (d - along[i - 1]) / (along[i] - along[i - 1] || 1); return roadH[i - 1] + (roadH[i] - roadH[i - 1]) * t; };

// heights every 20 m, smoothed over ~100 m (Gaussian, σ 40 m) so the trainer's resistance doesn't jerk; past each end
// the road is mirrored through the end point, so the start and summit keep their real height and gradient
const raw = Array.from({ length: Math.round(roadL / 20) + 1 }, (_, i) => hAt((i / Math.round(roadL / 20)) * roadL));
const step = roadL / (raw.length - 1), sigma = 40 / step, n = raw.length - 1;
const pad = (j) => (j < 0 ? 2 * raw[0] - raw[-j] : j > n ? 2 * raw[n] - raw[2 * n - j] : raw[j]);
const elevation = raw.map((_, i) => {
  let s = 0, w = 0;
  for (let j = i - Math.ceil(3 * sigma); j <= i + Math.ceil(3 * sigma); j++) {
    const k = Math.exp(-(((j - i) / sigma) ** 2) / 2);
    s += pad(j) * k; w += k;
  }
  return +(s / w).toFixed(1);
});

// --- check against the published climb -------------------------------------------------------------------------
const e = (d) => { const t = d / step, i = Math.min(elevation.length - 2, Math.floor(t)); return elevation[i] + (elevation[i + 1] - elevation[i]) * (t - i); };
let up = 0, maxKm = 0, maxGrade = 0;
for (let i = 1; i < elevation.length; i++) up += Math.max(0, elevation[i] - elevation[i - 1]);
for (let d = 0; d + 100 <= roadL; d += 20) maxGrade = Math.max(maxGrade, (e(d + 100) - e(d)));
console.log(`length ${(roadL / 1000).toFixed(2)} km · ${elevation[0]} → ${elevation.at(-1)} m · up ${up.toFixed(0)} m · avg ${(((elevation.at(-1) - elevation[0]) / roadL) * 100).toFixed(2)} % · steepest 100 m ${maxGrade.toFixed(1)} %`);
for (let k = 0; k < roadL / 1000; k++) {
  const a = k * 1000, b = Math.min(roadL, a + 1000), g = ((e(b) - e(a)) / (b - a)) * 100;
  maxKm = Math.max(maxKm, g);
  console.log(`km ${String(k + 1).padStart(2)}  ${e(a).toFixed(0)} m  ${g.toFixed(1)} %`);
}
console.log(`steepest km ${maxKm.toFixed(1)} %`);

if (process.argv.includes('--road')) process.exit(0);

// --- terrain: heights on a fine grid round the road and a coarse one out to the far peaks, plus a 5 m one beside the
// road for the strip there (`sparse`: only cells within ROADSIDE m of the road). Stored as Uint16 decimetres, row by
// row (z), west → east (x); a sparse grid's rows are [number of runs, then per run: first column, length, heights].
async function grid(file, x0, z0, nx, nz, cell, keep) {
  const xz = [], at = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (!keep || keep[j * nx + i]) { xz.push([x0 + i * cell, z0 + j * cell]); at.push(j * nx + i); }
  const h = await many(xz, file), full = new Uint16Array(nx * nz);
  let missing = 0;
  h.forEach((v, k) => { if (v < -100) missing++; full[at[k]] = Math.max(0, Math.round(v * 10)); });
  let out = full;
  if (keep) {
    const rows = [];
    for (let j = 0; j < nz; j++) {
      const runs = [];
      for (let i = 0; i < nx; i++) if (keep[j * nx + i] && (i === 0 || !keep[j * nx + i - 1])) runs.push(i);
      rows.push(runs.length);
      for (const i0 of runs) {
        let n = 0;
        while (i0 + n < nx && keep[j * nx + i0 + n]) n++;
        rows.push(i0, n, ...full.subarray(j * nx + i0, j * nx + i0 + n));
      }
    }
    out = Uint16Array.from(rows);
  }
  console.log(`${file}  ${nx}×${nz} @ ${cell} m, ${xz.length} points, ${missing} missing, ${(out.byteLength / 1024).toFixed(0)} KB`);
  writeFileSync(new URL(file, OUT), out);
  return { file, x0, z0, nx, nz, cell, ...(keep && { sparse: true }) };
}
mkdirSync(OUT, { recursive: true });
// --scenery: the road and heights on disk stay as they are (IGN's data moves a little from one edition to the next)
const only = process.argv.find((a) => a.startsWith('--detail')), DETAIL = !!only, part = (name) => !only?.includes('=') || only.endsWith(`=${name}`), keepHeights = DETAIL || process.argv.includes('--scenery');
const xs = road.map(([x]) => x), zs = road.map(([, z]) => z), snap = (v, c) => Math.floor(v / c) * c;
const FINE = 15, M = 600, fx = snap(Math.min(...xs) - M, FINE), fz = snap(Math.min(...zs) - M, FINE);
const fine = keepHeights ? kept.terrain[0] : await grid('fine.bin', fx, fz, Math.ceil((Math.max(...xs) + M - fx) / FINE) + 1, Math.ceil((Math.max(...zs) + M - fz) / FINE) + 1, FINE);
const COARSE = 100, H = 18000, cx = snap((Math.min(...xs) + Math.max(...xs)) / 2 - H, COARSE), cz = snap((Math.min(...zs) + Math.max(...zs)) / 2 - H, COARSE);
const coarse = keepHeights ? kept.terrain.find((g) => g.file === 'coarse.bin') : await grid('coarse.bin', cx, cz, (2 * H) / COARSE + 1, (2 * H) / COARSE + 1, COARSE);
const ROAD = 5, ROADSIDE = 130, rx = snap(Math.min(...xs) - ROADSIDE, ROAD), rz = snap(Math.min(...zs) - ROADSIDE, ROAD);
const rnx = Math.ceil((Math.max(...xs) + ROADSIDE - rx) / ROAD) + 1, rnz = Math.ceil((Math.max(...zs) + ROADSIDE - rz) / ROAD) + 1;
const near = new Uint8Array(rnx * rnz), reach = Math.ceil(ROADSIDE / ROAD); // a disc round every road point (10 m apart)
for (const [x, z] of road) {
  const ci = Math.round((x - rx) / ROAD), cj = Math.round((z - rz) / ROAD);
  for (let j = Math.max(0, cj - reach); j <= Math.min(rnz - 1, cj + reach); j++) for (let i = Math.max(0, ci - reach); i <= Math.min(rnx - 1, ci + reach); i++) {
    if (Math.hypot(rx + i * ROAD - x, rz + j * ROAD - z) <= ROADSIDE) near[j * rnx + i] = 1;
  }
}
const roadside = keepHeights ? kept.terrain.find((g) => g.sparse) : await grid('roadside.bin', rx, rz, rnx, rnz, ROAD, near);
// mountains 0.6–4 km away: the coarse grid's 100 m cells and 20 m pixels are too rough for those (built with the detail)
const MID = 40, MM = 4000, mx = snap(Math.min(...xs) - MM, MID), mz = snap(Math.min(...zs) - MM, MID);
const mid = { file: 'mid.bin', x0: mx, z0: mz, nx: Math.ceil((Math.max(...xs) + MM - mx) / MID) + 1, nz: Math.ceil((Math.max(...zs) + MM - mz) / MID) + 1, cell: MID, near: true, photo: 'mid.webp' };
const TILE = 256, tiles = { x0: rx, z0: rz, size: TILE };
const save = () => writeFileSync(new URL('route.json', OUT), JSON.stringify({
  name: 'Col du Galibier', oneWay: true, skin: 'le-col',
  licence: 'Licence Ouverte 2.0 (Etalab)', credit: 'Contains IGN data: BD TOPO®, LiDAR HD, RGE ALTI®, ORTHO-EXPRESS (2026)',
  terrain: [fine, mid, coarse, roadside], scenery: 'scenery.json', tiles, trees: 'trees.bin',
  line: road, elevation: keepHeights ? kept.elevation : elevation,
}));
if (process.argv.includes('--heights')) { // photos and scenery stay: they hang on the road and grid rectangles, not on heights
  [fine.photo, coarse.photo] = ['fine.webp', 'coarse.webp'];
  save();
  process.exit(0);
}

// --- photos: an aerial photo of each grid's rectangle, north up ---------------------------------------------------
// ORTHO-EXPRESS is one flight per département, so one light and one season across the whole climb (the yearly
// mosaic changes tone in patches). Savoie's 2024 flight comes first; the Hautes-Alpes side is the 2025 one, its
// colours pulled to the 2024 ones (same mean and spread where the two overlap) and faded in over the last FADE px.
const sharp = (await import('sharp')).default;
const FLIGHTS = ['ORTHOIMAGERY.ORTHOPHOTOS.ORTHO-EXPRESS.2024', 'ORTHOIMAGERY.ORTHOPHOTOS.ORTHO-EXPRESS.2025'], FADE = 12;
const pool = async (list, size, job) => { const q = [...list]; await Promise.all(Array.from({ length: size }, async () => { while (q.length) await job(q.shift()); })); };
const again = async (job) => { for (let k = 0; ; k++) try { return await job(); } catch (err) { if (k > 4) throw err; await new Promise((r) => setTimeout(r, 1500 * (k + 1))); } };
async function wms(layer, format, x0, z0, x1, z1, W, H) { // one picture of a rectangle (metres), north up
  const u = new URL('https://data.geopf.fr/wms-r');
  Object.entries({
    SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetMap', LAYERS: layer, STYLES: '', CRS: 'EPSG:4326', FORMAT: format, WIDTH: W, HEIGHT: H,
    BBOX: [lat0 - z1 / kz, lon0 + x0 / kx, lat0 - z0 / kz, lon0 + x1 / kx].map((v) => v.toFixed(7)).join(','),
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  return again(async () => {
    const r = await fetch(u, { signal: AbortSignal.timeout(40000) });
    if (!r.ok || !r.headers.get('content-type').startsWith('image/')) throw new Error(`${layer} ${r.status} ${await r.text()}`);
    return Buffer.from(await r.arrayBuffer());
  });
}
async function flight(layer, g, W, Hpx) { // in pieces: the service gives up on one big picture
  const mx = ((g.nx - 1) * g.cell) / W, mz = ((g.nz - 1) * g.cell) / Hpx, P = 1024, out = Buffer.alloc(W * Hpx * 3), pieces = [];
  for (let y = 0; y < Hpx; y += P) for (let x = 0; x < W; x += P) pieces.push([x, y, Math.min(P, W - x), Math.min(P, Hpx - y)]);
  await pool(pieces, 6, async ([x, y, w, h]) => {
    const png = await wms(layer, 'image/png', g.x0 + x * mx, g.z0 + y * mz, g.x0 + (x + w) * mx, g.z0 + (y + h) * mz, w, h);
    const px = await sharp(png).removeAlpha().raw().toBuffer();
    for (let r = 0; r < h; r++) px.copy(out, ((y + r) * W + x) * 3, r * w * 3, (r + 1) * w * 3);
  });
  return out;
}
async function matched(g, W) { // both flights over a grid's rectangle, and how to blend them
  const Hpx = Math.round((W * (g.nz - 1)) / (g.nx - 1)), n = W * Hpx;
  const [a, b] = await Promise.all(FLIGHTS.map((l) => flight(l, g, W, Hpx)));
  // where a flight has nothing the service answers white; its last 3 px are a blend with that white, so they go too
  const cover = async (p) => {
    const m = Buffer.alloc(n);
    for (let i = 0; i < n; i++) m[i] = p[i * 3] + p[i * 3 + 1] + p[i * 3 + 2] < 765 ? 255 : 0;
    return [(await sharp(m, { raw: { width: W, height: Hpx, channels: 1 } }).blur(1.5).extractChannel(0).raw().toBuffer()).map((v) => (v > 252 ? 255 : 0)), m];
  };
  const [[ca], [cb, any]] = [await cover(a), await cover(b)];
  const gain = [1, 1, 1], lift = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let k = 0, sa = 0, sb = 0, qa = 0, qb = 0;
    for (let i = 0; i < n; i++) if (ca[i] && cb[i]) { const va = a[i * 3 + c], vb = b[i * 3 + c]; k++; sa += va; sb += vb; qa += va * va; qb += vb * vb; }
    if (k < 1000) continue;
    gain[c] = Math.sqrt((qa / k - (sa / k) ** 2) / (qb / k - (sb / k) ** 2));
    lift[c] = sa / k - gain[c] * (sb / k);
  }
  const soft = await sharp(Buffer.from(ca), { raw: { width: W, height: Hpx, channels: 1 } }).blur(FADE / 2).extractChannel(0).raw().toBuffer();
  // 2024's share: all of it inside its cover, none at its edge
  const share = Float32Array.from(ca, (v, i) => (!v ? 0 : !cb[i] ? 1 : Math.min(1, Math.max(0, (soft[i] / 255 - 0.5) * 2))));
  return { a, b, any, gain, lift, share, W, Hpx };
}
const TONE = Array.from({ length: 256 }, (_, v) => Math.round(12 + 243 * (v / 255) ** 0.8)); // the flights are dark, their shadows near black: lift both
const blend = (wa, va, vb) => TONE[Math.max(0, Math.min(255, Math.round(wa * va + (1 - wa) * vb)))];
async function photo(file, g, W) { // W ≤ 4096 either way: the largest texture every phone takes
  const { a, b, any, gain, lift, share, Hpx } = await matched(g, W), n = W * Hpx, out = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = blend(share[i], a[i * 3 + c], any[i] ? gain[c] * b[i * 3 + c] + lift[c] : 255);
  await sharp(out, { raw: { width: W, height: Hpx, channels: 3 } }).webp({ quality: 80 }).toFile(new URL(file, OUT).pathname);
  console.log(`${file}  ${W}×${Hpx}, ${((g.nx - 1) * g.cell / W).toFixed(1)} m a pixel, 2025 colours ×${gain.map((v) => v.toFixed(2))} +${lift.map((v) => v.toFixed(0))}`);
  return file;
}
const FINE_W = Math.floor((4096 * (fine.nx - 1)) / (fine.nz - 1));
if (!DETAIL) {
  fine.photo = await photo('fine.webp', fine, FINE_W);
  coarse.photo = await photo('coarse.webp', coarse, 1800);
}

// --- scenery: what BD TOPO has standing beside the road -----------------------------------------------------------
async function topo(type, where = '') {
  const all = [];
  for (let start = 0; ; start += 5000) {
    const u = new URL(wfs);
    u.searchParams.set('TYPENAMES', `BDTOPO_V3:${type}`); u.searchParams.set('COUNT', '5000'); u.searchParams.set('STARTINDEX', start);
    u.searchParams.set('CQL_FILTER', `${where}BBOX(geometrie,${BOX.join(',')},'urn:ogc:def:crs:EPSG::4326')`);
    const got = (await (await fetch(u)).json()).features;
    all.push(...got);
    if (got.length < 5000) return all;
  }
}
const rings = (f) => f.geometry.coordinates.map((poly) => poly.map((ring) => ring.map(local))); // MultiPolygon → polygons of rings, in metres
const nearRoad = (x, z) => road.reduce((best, [rx, rz], i) => { const d = Math.hypot(rx - x, rz - z); return d < best.dist ? { dist: d, at: i * 10 } : best; }, { dist: Infinity, at: 0 });
const middle = (ring) => ring.reduce((s, [x, z]) => [s[0] + x / ring.length, s[1] + z / ring.length], [0, 0]);

if (!DETAIL) {
  // buildings within 700 m of the road: the smallest rectangle round each footprint [x, z, short side, long side,
  // turn about the vertical (°, three.js y rotation: the short side is local x), height, 1 = church or chapel]
  const buildings = [];
  for (const f of await topo('batiment')) {
    if (f.properties.construction_legere || f.properties.etat_de_l_objet !== 'En service') continue;
    const ring = rings(f)[0][0];
    let best;
    for (let i = 1; i < ring.length; i++) {
      const t = Math.atan2(ring[i][1] - ring[i - 1][1], ring[i][0] - ring[i - 1][0]), c = Math.cos(t), s = Math.sin(t);
      const u = ring.map(([x, z]) => x * c + z * s), v = ring.map(([x, z]) => z * c - x * s);
      const u0 = Math.min(...u), u1 = Math.max(...u), v0 = Math.min(...v), v1 = Math.max(...v);
      if (!best || (u1 - u0) * (v1 - v0) < best.w * best.d) best = { t, w: u1 - u0, d: v1 - v0, x: ((u0 + u1) / 2) * c - ((v0 + v1) / 2) * s, z: ((u0 + u1) / 2) * s + ((v0 + v1) / 2) * c };
    }
    if (!best || best.w * best.d < 30 || nearRoad(best.x, best.z).dist > 700) continue;
    let { t, w, d } = best;
    if (w > d) { [w, d] = [d, w]; t += Math.PI / 2; } // d = the long side, where the roof ridge runs
    buildings.push([Math.round(best.x), Math.round(best.z), +w.toFixed(1), +d.toFixed(1), Math.round(((-t * 180) / Math.PI + 360) % 180), +(f.properties.hauteur ?? 5).toFixed(1), +/Eglise|Chapelle/.test(f.properties.nature)]);
  }

  // forest: one bit per cell of the fine grid, set where a wood or forest covers the cell's centre
  const forest = new Uint8Array(Math.ceil((fine.nx * fine.nz) / 8));
  let wooded = 0;
  for (const f of await topo('zone_de_vegetation')) {
    if (!/^(Forêt|Bois)/.test(f.properties.nature)) continue;
    for (const poly of rings(f)) {
      const zr = poly[0].map(([, z]) => z), j0 = Math.max(0, Math.ceil((Math.min(...zr) - fine.z0) / fine.cell)), j1 = Math.min(fine.nz - 1, Math.floor((Math.max(...zr) - fine.z0) / fine.cell));
      for (let j = j0; j <= j1; j++) {
        const z = fine.z0 + j * fine.cell, cuts = []; // where this row crosses the polygon's rings (holes included: even-odd)
        for (const ring of poly) for (let i = 1; i < ring.length; i++) {
          const [x1, z1] = ring[i - 1], [x2, z2] = ring[i];
          if ((z1 <= z) !== (z2 <= z)) cuts.push(x1 + ((z - z1) / (z2 - z1)) * (x2 - x1));
        }
        cuts.sort((p, q) => p - q);
        for (let k = 0; k + 1 < cuts.length; k += 2) {
          for (let i = Math.max(0, Math.ceil((cuts[k] - fine.x0) / fine.cell)); i <= Math.min(fine.nx - 1, Math.floor((cuts[k + 1] - fine.x0) / fine.cell)); i++) {
            const bit = j * fine.nx + i;
            if (!(forest[bit >> 3] & (1 << (bit & 7)))) wooded++;
            forest[bit >> 3] |= 1 << (bit & 7);
          }
        }
      }
    }
  }

  // the places every profile of the climb names: [m along the road, name]
  const PLACES = ['les Verneys', 'Bonnenuit', 'Plan Lachat', 'Granges du Galibier'];
  const places = (await topo('zone_d_habitation')).filter((f) => PLACES.includes(f.properties.toponyme))
    .map((f) => [nearRoad(...middle(rings(f)[0][0])).at, f.properties.toponyme]).sort((p, q) => p[0] - q[0]);

  // the tunnel under the col: its mouth beside the road [x, z, heading into the hill (°)]. The tunnel's pieces are
  // chained end to end; the road passes beside the northern mouth and 90 m above the rest
  const pieces902b = (await topo('troncon_de_route', "cpx_numero='D902B' AND position_par_rapport_au_sol='-1' AND ")).map((f) => f.geometry.coordinates.map(local));
  const ends = pieces902b.flatMap((c) => [c, [...c].reverse()]).filter((c) => pieces902b.flat().filter((q) => Math.hypot(q[0] - c[0][0], q[1] - c[0][1]) < 1).length === 1);
  const bore = ends.reduce((best, c) => (nearRoad(...c[0]).dist < nearRoad(...best[0]).dist ? c : best));
  const tunnel = [Math.round(bore[0][0]), Math.round(bore[0][1]), Math.round((Math.atan2(bore[1][0] - bore[0][0], bore[1][1] - bore[0][1]) * 180) / Math.PI)];

  writeFileSync(new URL('scenery.json', OUT), JSON.stringify({ buildings, places, tunnel, forest: Buffer.from(forest).toString('base64') }));
  console.log(`scenery  ${buildings.length} buildings, ${wooded} wooded cells, tunnel ${nearRoad(tunnel[0], tunnel[1]).dist.toFixed(0)} m off the road at ${nearRoad(tunnel[0], tunnel[1]).at} m, places:`, places);
}

// --- detail: what the rider sees up close, only for skins with `photo` ---------------------------------------------

if (part('mid')) {
  await grid(mid.file, mid.x0, mid.z0, mid.nx, mid.nz, mid.cell);
  await photo(mid.photo, mid, Math.floor((4096 * (mid.nx - 1)) / (mid.nz - 1)));
}

// distance to the road's centre line, from the road points around (10 m apart)
const cellsOf = new Map(), CELL = 100;
road.forEach(([x, z], i) => { const k = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`; (cellsOf.get(k) ?? cellsOf.set(k, []).get(k)).push(i); });
function roadDist(x, z, max) {
  let best = max;
  const r = Math.ceil(max / CELL), cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
  for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (const k of cellsOf.get(`${cx + i},${cz + j}`) ?? []) if (k) best = Math.min(best, offSegment([x, z], road[k - 1], road[k]));
  return best;
}

// photo tiles at 25 cm a pixel, with the fine photo's colours. Past SHARP m from the road a tile is only a blur of
// itself (skins fade to the fine photo before that), which costs next to nothing to store
const SHARP = 110, PX = 1024;
if (part('tiles')) {
  const m = await matched(fine, FINE_W), fw = (fine.nx - 1) * fine.cell, fd = (fine.nz - 1) * fine.cell, list = [];
  const at = (x, z) => Math.min(m.Hpx - 1, Math.max(0, Math.floor(((z - fine.z0) / fd) * m.Hpx))) * m.W + Math.min(m.W - 1, Math.max(0, Math.floor(((x - fine.x0) / fw) * m.W)));
  for (let j = 0; j * TILE < (rnz - 1) * ROAD; j++) for (let i = 0; i * TILE < (rnx - 1) * ROAD; i++) {
    let hit = false;
    for (let u = 0; u <= 8 && !hit; u++) for (let v = 0; v <= 8 && !hit; v++) hit = roadDist(rx + (i + u / 8) * TILE, rz + (j + v / 8) * TILE, SHARP) < SHARP;
    if (hit) list.push([i, j]);
  }
  rmSync(new URL('tiles/', OUT), { recursive: true, force: true });
  mkdirSync(new URL('tiles/', OUT));
  let bytes = 0;
  await pool(list, 10, async ([i, j]) => {
    const x0 = rx + i * TILE, z0 = rz + j * TILE, g = { x0, z0, nx: 2, nz: 2, cell: TILE }, wa = new Float32Array(64 * 64), keep = new Float32Array(257 * 257);
    for (let v = 0; v < 64; v++) for (let u = 0; u < 64; u++) wa[v * 64 + u] = m.share[at(x0 + (u + 0.5) * 4, z0 + (v + 0.5) * 4)];
    for (let v = 0; v < 257; v++) for (let u = 0; u < 257; u++) keep[v * 257 + u] = Math.min(1, Math.max(0, (SHARP + 4 - roadDist(x0 + u, z0 + v, SHARP + 8)) / 8));
    const [a, b] = await Promise.all(FLIGHTS.map((l, k) => (wa.some((w) => (k ? w < 1 : w > 0)) ? flight(l, g, PX, PX) : null)));
    const raw = Buffer.alloc(PX * PX * 3);
    for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
      const p = (y * PX + x) * 3, w = wa[(y >> 4) * 64 + (x >> 4)];
      for (let c = 0; c < 3; c++) raw[p + c] = blend(b ? w : 1, a?.[p + c] ?? 0, b ? m.gain[c] * b[p + c] + m.lift[c] : 0);
    }
    const src = { raw: { width: PX, height: PX, channels: 3 } }, blur = await sharp(raw, src).blur(24).raw().toBuffer();
    for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
      const k = keep[(y >> 2) * 257 + (x >> 2)], p = (y * PX + x) * 3;
      if (k < 1) for (let c = 0; c < 3; c++) raw[p + c] = raw[p + c] * k + blur[p + c] * (1 - k);
    }
    const out = await sharp(raw, src).webp({ quality: 66, effort: 6 }).toBuffer();
    bytes += out.length;
    writeFileSync(new URL(`tiles/${i}-${j}.webp`, OUT), out);
  });
  console.log(`tiles  ${list.length} of ${TILE} m, ${(bytes / 1e6).toFixed(1)} MB`);
}

// trees: the tops in LiDAR HD's height above ground (1 m a pixel) within TREES m of the road, away from buildings and
// off the road. Every tree near the road, fewer with distance. [x, z] in 0.25 m from the fine grid's corner (Uint16),
// then the heights in 0.2 m (Uint8); nearest tile order, so a viewer can take them in blocks
if (part('trees')) {
  const TREES = 650, B = 512, PAD = 6;
  const roofs = new Set();
  for (const f of await topo('batiment')) for (const poly of rings(f)) {
    const X = poly[0].map(([x]) => x), Z = poly[0].map(([, z]) => z);
    for (let x = Math.floor(Math.min(...X)) - 2; x <= Math.max(...X) + 2; x++) for (let z = Math.floor(Math.min(...Z)) - 2; z <= Math.max(...Z) + 2; z++) roofs.add(x * 100003 + z);
  }
  const blocks = [], found = [];
  for (let z = fine.z0; z < fine.z0 + (fine.nz - 1) * fine.cell; z += B) for (let x = fine.x0; x < fine.x0 + (fine.nx - 1) * fine.cell; x += B) if (roadDist(x + B / 2, z + B / 2, TREES + 400) < TREES + 362) blocks.push([x, z]);
  const chance = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
  await pool(blocks, 10, async ([x0, z0]) => {
    const N = B + 2 * PAD, bil = await wms('IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.WGS84G', 'image/x-bil;bits=32', x0 - PAD, z0 - PAD, x0 + B + PAD, z0 + B + PAD, N, N);
    const h = new Float32Array(bil.buffer.slice(bil.byteOffset, bil.byteOffset + bil.length));
    for (let j = PAD; j < N - PAD; j++) for (let i = PAD; i < N - PAD; i++) {
      const v = h[j * N + i];
      if (!(v > 2.5 && v < 45)) continue;
      const r = Math.min(4, Math.round(1.4 + v * 0.07)); // a crown's width grows with its height
      let top = true, sum = 0, n = 0;
      for (let dj = -r; dj <= r && top; dj++) for (let di = -r; di <= r; di++) {
        const w = h[(j + dj) * N + i + di];
        if (w > v || (w === v && (dj < 0 || (dj === 0 && di < 0)))) { top = false; break; }
        if (Math.abs(di) < 2 && Math.abs(dj) < 2) { sum += w; n++; }
      }
      if (!top || sum / n < v * 0.45) continue; // thin and tall: a cable or a pole, not a crown
      const x = x0 + i - PAD + 0.5, z = z0 + j - PAD + 0.5, d = roadDist(x, z, TREES);
      if (d < 5 || d >= TREES || roofs.has(Math.floor(x) * 100003 + Math.floor(z))) continue;
      if (chance(x, z) > Math.max(0.22, 1 - (d - 120) / 380)) continue;
      found.push([x, z, v]);
    }
  });
  found.sort((p, q) => Math.floor((p[1] - fine.z0) / 128) - Math.floor((q[1] - fine.z0) / 128) || p[0] - q[0]);
  const treeXZ = new Uint16Array(found.flatMap(([x, z]) => [Math.round((x - fine.x0) * 4), Math.round((z - fine.z0) * 4)]));
  writeFileSync(new URL('trees.bin', OUT), Buffer.concat([Buffer.from(treeXZ.buffer), Buffer.from(found.map(([, , v]) => Math.round(v * 5)))]));
  console.log(`trees  ${found.length}, ${((found.length * 5) / 1024).toFixed(0)} KB, median ${found.map((t) => t[2]).sort((p, q) => p - q)[found.length >> 1].toFixed(1)} m`);
}

save();
