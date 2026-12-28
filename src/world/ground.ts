// The ground of a `photo` skin: the route's real heights wearing its aerial photos. Far off it wears each grid's photo;
// near the road the sharp tiles, streamed in around the rider as layers of one texture. Under the wheels, where even
// those have no more detail, a grass or a gravel grain takes over by the photo's own colour.
import * as THREE from 'three';
import type { Route } from './route';
import { tileUrl, type RouteData, type SkinData, type TerrainGrid } from './packs';
import { seeded, smooth } from './noise';
import { lerp, lite, still, texture } from './kit';

type Height = (x: number, z: number) => number;
const LAYERS = lite ? 6 : 12, REACH = 340, PX = 1024; // tiles kept on the GPU (5.6 MB each), and how far ahead they load
const STRIP = 120, SHARP = 106; // the 5 m ground beside the road, and where the sharp tiles have faded out (m from the road)

export class PhotoGround {
  readonly uniforms: Record<string, THREE.IUniform>;
  private layers: THREE.DataArrayTexture;
  private index: THREE.DataTexture; // per tile: its layer, and how far it has faded in
  private held: ({ key: number; shown: number } | undefined)[] = Array(LAYERS).fill(undefined);
  private loading = new Set<number>();
  private nx: number;
  private nz: number;
  private since = 1;
  private gone = false;
  private readonly data: RouteData;
  private readonly renderer: THREE.WebGLRenderer;
  private photos = new Map<TerrainGrid, THREE.Texture>();

  constructor(route: Route, grids: TerrainGrid[], haze: { color: string; distance: number }, renderer: THREE.WebGLRenderer) {
    this.data = route.data;
    this.renderer = renderer;
    const t = route.data.tiles!, road = grids.find((g) => g.sparse) ?? grids[0];
    this.nx = Math.ceil(((road.nx - 1) * road.cell) / t.size); this.nz = Math.ceil(((road.nz - 1) * road.cell) / t.size);
    this.layers = new THREE.DataArrayTexture(null, PX, PX, LAYERS);
    Object.assign(this.layers, { colorSpace: THREE.SRGBColorSpace, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 8, needsUpdate: true });
    this.layers.source.dataReady = false; // storage only: each layer is filled as its tile arrives
    this.index = new THREE.DataTexture(new Uint8Array(this.nx * this.nz * 4), this.nx, this.nz);
    this.index.needsUpdate = true;
    const fine = grids[0], detail = detailTexture();
    this.uniforms = {
      fineMap: { value: this.photo(fine) }, fineBox: { value: box(fine) },
      tiles: { value: this.layers }, tileAt: { value: this.index }, tileBox: { value: new THREE.Vector3(t.x0, t.z0, t.size) }, tileN: { value: new THREE.Vector2(this.nx, this.nz) },
      detailMap: { value: detail }, cloudMap: { value: detail }, drift: { value: new THREE.Vector2() },
      haze: { value: new THREE.Color(haze.color).convertLinearToSRGB() }, hazeAt: { value: haze.distance }, // fog is mixed in after the colours are encoded
    };
  }

  photo(g: TerrainGrid) {
    if (!g.image) return;
    const have = this.photos.get(g);
    if (have) return have;
    const t = Object.assign(new THREE.Texture(g.image), { colorSpace: THREE.SRGBColorSpace, anisotropy: 8, needsUpdate: true, flipY: false });
    this.photos.set(g, t);
    return t;
  }

  // load the tiles round the rider (nearest first), drop the farthest, fade new ones in, let the clouds drift
  tick(dt: number, at: THREE.Vector3) {
    if (!still()) this.uniforms.drift.value.x += dt * 6;
    const px = this.index.image.data as Uint8Array;
    this.held.forEach((h) => {
      if (!h || h.shown === 255) return;
      h.shown = Math.min(255, h.shown + dt * 400);
      px[h.key * 4 + 1] = h.shown;
      this.index.needsUpdate = true;
    });
    if ((this.since += dt) < 0.5) return;
    this.since = 0;
    const { x0, z0, size } = this.data.tiles!, want: { key: number; d: number; url: string }[] = [];
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) {
      const d = Math.hypot(Math.max(0, Math.abs(at.x - x0 - (i + 0.5) * size) - size / 2), Math.max(0, Math.abs(at.z - z0 - (j + 0.5) * size) - size / 2));
      const url = d < REACH && tileUrl(this.data, i, j);
      if (url) want.push({ key: j * this.nx + i, d, url });
    }
    want.sort((a, b) => a.d - b.d).splice(LAYERS);
    const keep = new Set(want.map((w) => w.key));
    for (const w of want) if (this.loading.size < 3 && !this.loading.has(w.key) && !this.held.some((h) => h?.key === w.key)) this.load(w.key, w.url, keep);
  }
  private async load(key: number, url: string, keep: Set<number>) {
    this.loading.add(key);
    try {
      const img = await createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none' });
      const layer = this.held.findIndex((h) => !h || !keep.has(h.key));
      if (this.gone || layer < 0) return img.close();
      const old = this.held[layer], px = this.index.image.data as Uint8Array;
      if (old) px[old.key * 4 + 1] = 0;
      this.renderer.copyTextureToTexture(Object.assign(new THREE.Texture(img), { colorSpace: THREE.SRGBColorSpace }), this.layers, null, new THREE.Vector3(0, 0, layer));
      img.close();
      this.held[layer] = { key, shown: 0 };
      px[key * 4] = layer;
      this.index.needsUpdate = true;
    } catch { /* offline: the wide photo stays, and the next tick tries again */ } finally { this.loading.delete(key); }
  }
  get busy() { return this.loading.size > 0; }

  // the material of one grid's mesh; `near` = the ground beside the road, which can show the sharp tiles
  material(g: TerrainGrid, near = false) {
    const mat = new THREE.MeshLambertMaterial();
    mat.defines = near ? { NEAR: '' } : {};
    const own = { map2: { value: this.photo(g) }, box2: { value: box(g) } };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uniforms, own);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${CLOUDS} varying vec2 vGround; varying float vHigh, vShade; varying vec3 vUp;\n#ifdef NEAR\nattribute float near;\nvarying float vNear;\n#endif`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz; vHigh = position.y; vUp = normal; vShade = cloudShade(position.xz);\n#ifdef NEAR\nvNear = near;\n#endif');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${PHOTO}\nuniform sampler2D map2; uniform vec4 box2; varying vec2 vGround; varying float vHigh, vShade; varying vec3 vUp;\n#ifdef NEAR\nvarying float vNear;\n#endif`)
        .replace('#include <map_fragment>', `
          float far = length(vViewPosition);
          vec3 ground = texture2D(map2, (vGround - box2.xy) / box2.zw).rgb;
          #ifdef NEAR
            float soft = 1.0 + 9.0 * smoothstep(0.88, 0.68, normalize(vUp).y); // a steep bank is smeared on the photo: keep its colours, not its streaks
            vec4 crisp = sharp(vGround, dFdx(vGround) * soft, dFdy(vGround) * soft);
            ground = mix(ground, crisp.rgb, crisp.a * vNear * (1.0 - smoothstep(220.0, ${REACH}.0, far)));
          #endif
          float green = meadow(ground);
          ground = grade(ground);
          vec3 fine = texture2D(detailMap, vGround / 1.9).rgb, wide = texture2D(detailMap, vGround.yx / 7.3 + 0.37).rgb, tufts = texture2D(detailMap, vGround / 61.0 + 0.71).rgb;
          float grain = mix(fine.g * wide.g, fine.r * wide.r, green) * 4.0, close = 1.0 - smoothstep(10.0, 110.0, far), relief = grain * 0.03 * close;
          ground *= mix(1.0, grain, close * 0.85);
          ground *= mix(1.0, mix(tufts.g, tufts.r, green) * 2.0, smoothstep(40.0, 160.0, far) * (1.0 - smoothstep(900.0, 2600.0, far)) * 0.8);
          // on cliffs the photo, taken from above, is smeared: broken rock instead, cracked down the face
          float cliff = smoothstep(0.8, 0.5, normalize(vUp).y);
          if (cliff > 0.0) {
            vec2 a = vec2(vGround.y, vHigh), b = vec2(vGround.x, vHigh); // seen from the east or west, from the north or south
            float turn = smoothstep(0.35, 0.65, abs(vUp.x) / (abs(vUp.x) + abs(vUp.z)));
            float rock = mix(texture2D(detailMap, b / vec2(34.0, 80.0)).g * texture2D(detailMap, b / vec2(170.0, 390.0) + 0.3).g, texture2D(detailMap, a / vec2(34.0, 80.0)).g * texture2D(detailMap, a / vec2(170.0, 390.0) + 0.3).g, turn) * 4.0;
            float beds = mix(texture2D(detailMap, b / vec2(1500.0, 170.0)).b, texture2D(detailMap, a / vec2(1500.0, 170.0)).b, turn);
            rock = mix(rock, mix(texture2D(detailMap, b / vec2(5.0, 8.0)).g * texture2D(detailMap, b / vec2(19.0, 31.0) + 0.3).g, texture2D(detailMap, a / vec2(5.0, 8.0)).g * texture2D(detailMap, a / vec2(19.0, 31.0) + 0.3).g, turn) * 4.0, 1.0 - smoothstep(60.0, 260.0, far));
            vec3 stone = mix(ground, vec3(0.16, 0.15, 0.135) + 0.5 * dot(ground, vec3(0.34)), 0.55);
            ground = mix(ground, stone * (0.25 + 0.75 * rock) * (0.6 + 0.8 * beds), cliff * 0.8);
            relief += cliff * rock * mix(0.25, 5.0, smoothstep(40.0, 260.0, far));
          }
          diffuseColor.rgb = ground;`)
        .replace('#include <normal_fragment_maps>', `
          { // the grain and the broken rock catch the light
            vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition), a = cross(dy, normal), b = cross(normal, dx);
            float det = dot(dx, a);
            normal = normalize(abs(det) * normal - clamp(sign(det) * (dFdx(relief) * a + dFdy(relief) * b), -1.2 * abs(det), 1.2 * abs(det)));
          }`)
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = diffuseColor.rgb * 0.16;') // the photo brings its own light and shade
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          reflectedLight.directDiffuse *= 0.85 * vShade; totalEmissiveRadiance *= 0.45 + 0.55 * vShade;`)
        .replace('#include <fog_fragment>', HAZE);
    };
    mat.customProgramCacheKey = () => `photo-ground${near}`;
    return mat;
  }

  dispose() {
    this.gone = true;
    for (const t of [this.layers, this.index, this.uniforms.detailMap.value as THREE.Texture, ...this.photos.values()]) t.dispose();
  }
}
const box = (g: TerrainGrid) => new THREE.Vector4(g.x0, g.z0, (g.nx - 1) * g.cell, (g.nz - 1) * g.cell);

// Shared by everything that stands on the photo: the sharp photo at a spot (a = how much of it is there), its colours
// graded from the flat light of a survey flight to a clear morning, and how much of it is meadow (1) or bare (0).
export const PHOTO = /* glsl */`
  uniform sampler2D fineMap, tileAt, detailMap; uniform vec4 fineBox; uniform highp sampler2DArray tiles; uniform vec3 tileBox; uniform vec2 tileN;
  uniform vec3 haze; uniform float hazeAt;
  vec4 sharp(vec2 p, vec2 dx, vec2 dy) {
    vec2 q = (p - tileBox.xy) / tileBox.z, c = floor(q);
    if (c.x < 0.0 || c.y < 0.0 || c.x >= tileN.x || c.y >= tileN.y) return vec4(0.0);
    vec4 t = texelFetch(tileAt, ivec2(c), 0);
    if (t.g == 0.0) return vec4(0.0);
    return vec4(textureGrad(tiles, vec3(q - c, floor(t.r * 255.0 + 0.5)), dx / tileBox.z, dy / tileBox.z).rgb, t.g);
  }
  vec3 grade(vec3 c) {
    float l = dot(c, vec3(0.3, 0.59, 0.11));
    c = max(vec3(0.0), mix(vec3(l), c, 1.3)) * vec3(1.0, 1.01, 0.96);
    c.b = min(c.b, max(c.r, 0.76 * c.g)); c.r = max(c.r, 0.84 * c.g); // no blue sky in the photo's shadows
    return c * 0.96 / (0.72 + 2.5 * l) + vec3(0.042, 0.043, 0.044) * smoothstep(0.11, 0.0, l); // bare ground holds back, the flight's black shadows open up
  }
  float meadow(vec3 c) { return smoothstep(0.09, 0.165, 1.0 - 0.5 * (c.r + c.b) / max(c.g, 0.001)) * smoothstep(0.34, 0.22, c.g); } // of the photo's own colour, before grade()`;
// the shade of drifting clouds, for vertex shaders: soft and wide, so a value per vertex will do
export const CLOUDS = /* glsl */`
  uniform sampler2D cloudMap; uniform vec2 drift;
  float cloudShade(vec2 p) {
    vec2 q = (p + drift) / 1500.0;
    float n = textureLod(cloudMap, q * 0.31, 0.0).b * 0.6 + textureLod(cloudMap, q * 0.83 + 0.4, 0.0).b * 0.3 + textureLod(cloudMap, q * 2.1, 2.0).b * 0.1;
    return 1.0 - 0.55 * smoothstep(0.54, 0.64, n);
  }`;
// clear mountain air: blue that thickens with distance instead of a fog bank
export const HAZE = /* glsl */`
  #ifdef USE_FOG
    float air = 1.0 - exp(-max(0.0, vFogDepth - 200.0) / hazeAt);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, haze, air * 0.92);
  #endif`;

// r: a grass sward, g: gravel and dirt (both around 0.5), b: soft clouds
function detailTexture() {
  const N = 512, rand = seeded(7), cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  const wrap = (draw: () => void, x: number, y: number, r: number) => { // draw again across the edges it touches, so the tile repeats without a seam
    for (const dx of x < r ? [0, N] : x > N - r ? [0, -N] : [0]) for (const dy of y < r ? [0, N] : y > N - r ? [0, -N] : [0]) { g.save(); g.translate(dx, dy); draw(); g.restore(); }
  };
  const read = () => g.getImageData(0, 0, N, N).data;
  g.fillStyle = '#6e6e6e'; g.fillRect(0, 0, N, N);
  for (let i = 0; i < 26000; i++) { // blades, dark ones first
    const x = rand() * N, y = rand() * N, a = rand() * Math.PI * 2, l = 5 + rand() * 11, v = 60 + (i / 26000) * 110 + rand() * 50;
    g.strokeStyle = `rgba(${v},${v},${v},0.7)`; g.lineWidth = 0.8 + rand() * 1.2;
    wrap(() => { g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }, x, y, 16);
  }
  const grass = read();
  g.fillStyle = '#747474'; g.fillRect(0, 0, N, N);
  for (let i = 0; i < 9000; i++) { // stones with a lit and a shaded side, the big ones last
    const x = rand() * N, y = rand() * N, r = 0.6 + rand() * 1.3 + (i / 9000) ** 9 * rand() ** 3 * 9, v = 88 + rand() * 80, spin = rand() * 7;
    const chip = Array.from({ length: 6 }, (_, k) => { const a = spin + (k + rand() * 0.7) * 1.047, d = r * (0.7 + rand() * 0.45); return [x + Math.cos(a) * d, y + Math.sin(a) * d * 0.85]; });
    const shape = (dx: number, dy: number) => { g.beginPath(); chip.forEach(([cx, cy], k) => (k ? g.lineTo(cx + dx, cy + dy) : g.moveTo(cx + dx, cy + dy))); g.closePath(); g.fill(); };
    wrap(() => { g.fillStyle = 'rgba(45,45,45,0.45)'; shape(-r * 0.3 - 0.3, -r * 0.35 - 0.3); g.fillStyle = `rgb(${v},${v},${v})`; shape(0, 0); }, x, y, 14);
  }
  const gravel = read(), out = new Uint8Array(N * N * 4), P = 8, lattice = Array.from({ length: 3 }, (_, o) => Float32Array.from({ length: (P << o) ** 2 }, rand));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let cloud = 0;
    lattice.forEach((l, o) => { // value noise on a lattice that wraps
      const n = P << o, fx = (x / N) * n, fy = (y / N) * n, i = Math.floor(fx), j = Math.floor(fy), u = smooth(0, 1, fx - i), v = smooth(0, 1, fy - j), i1 = (i + 1) % n, j1 = ((j + 1) % n) * n;
      cloud += lerp(lerp(l[j * n + i], l[j * n + i1], u), lerp(l[j1 + i], l[j1 + i1], u), v) * [0.55, 0.3, 0.15][o];
    });
    const k = (y * N + x) * 4;
    out[k] = grass[k]; out[k + 1] = gravel[k]; out[k + 2] = cloud * 255; out[k + 3] = 255;
  }
  for (const c of [0, 1]) { // both grains to the same mean, so they never brighten or darken the photo
    let sum = 0;
    for (let k = c; k < out.length; k += 4) sum += out[k];
    const f = 127.5 / (sum / (N * N));
    for (let k = c; k < out.length; k += 4) out[k] = Math.min(255, out[k] * f);
  }
  const t = new THREE.DataTexture(out, N, N);
  return Object.assign(t, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 8, needsUpdate: true });
}

// The real ground, joined to the road: level with the tarmac along its edge, then the measured ground, moved up or down
// by what the smoothed road differs from it there. That difference is small, so hairpin legs close together don't tear.
export function roadside(route: Route, dem: Height, half: number): Height {
  const S = route.samples, lift = S.map((s) => s.e - dem(s.x, s.z));
  return (x, z) => {
    const { dist, e, at } = route.nearRoad(x, z);
    if (dist < half + 0.3) return e + 0.07;
    const h = dem(x, z);
    if (dist > 22) return h;
    const i = Math.min(S.length - 2, Math.floor(at)), up = lerp(lift[i], lift[i + 1], at - i) * (1 - smooth(half + 2, 22, dist));
    return lerp(e + 0.07, h + up, smooth(half + 0.3, half + 4, dist));
  };
}

const BLOCK = 64; // cells a side of one mesh: small enough that what is behind the camera is skipped
export function photoGround(ground: PhotoGround, all: TerrainGrid[], route: Route, height: Height, half: number) {
  const grids = all.filter((g) => !g.sparse), out: THREE.Mesh[] = [];
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material) => { const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; out.push(m); return m; };
  const block = (g: { x0: number; z0: number; nx: number; nz: number; cell: number }, h: Float32Array, sink: (x: number, z: number, k: number) => number, mat: THREE.Material, near?: (k: number) => number) => {
    for (let bj = 0; bj < g.nz - 1; bj += BLOCK) for (let bi = 0; bi < g.nx - 1; bi += BLOCK) {
      const w = Math.min(BLOCK, g.nx - 1 - bi) + 1, d = Math.min(BLOCK, g.nz - 1 - bj) + 1, id = new Int32Array(w * d).fill(-1);
      const pos: number[] = [], nrm: number[] = [], nr: number[] = [], idx: number[] = [];
      const vert = (i: number, j: number) => {
        if (id[j * w + i] >= 0) return id[j * w + i];
        const gi = bi + i, gj = bj + j, k = gj * g.nx + gi, x = g.x0 + gi * g.cell, z = g.z0 + gj * g.cell;
        const at = (di: number, dj: number) => { const a = gi + di, b = gj + dj, v = a < 0 || b < 0 || a >= g.nx || b >= g.nz ? NaN : h[b * g.nx + a]; return Number.isNaN(v) ? h[k] : v; };
        const nx = at(-1, 0) - at(1, 0), nz = at(0, -1) - at(0, 1), l = Math.hypot(nx, 2 * g.cell, nz);
        pos.push(x, h[k] - sink(x, z, k), z); nrm.push(nx / l, (2 * g.cell) / l, nz / l);
        if (near) nr.push(near(k));
        return (id[j * w + i] = pos.length / 3 - 1);
      };
      for (let j = 0; j < d - 1; j++) for (let i = 0; i < w - 1; i++) {
        const k = (bj + j) * g.nx + bi + i;
        if (Number.isNaN(h[k] + h[k + 1] + h[k + g.nx] + h[k + g.nx + 1])) continue;
        const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), e = vert(i + 1, j + 1);
        idx.push(a, c, b, b, c, e);
      }
      if (!idx.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
      if (near) geo.setAttribute('near', new THREE.Float32BufferAttribute(nr, 1));
      geo.setIndex(idx);
      add(geo, mat);
    }
  };

  // beside the road, on the 5 m heights' own points
  const s = all.find((g) => g.sparse)!, dist = new Float32Array(s.nx * s.nz), h5 = new Float32Array(s.nx * s.nz).fill(NaN), nearMat = ground.material(grids[0], true);
  for (let j = 0; j < s.nz; j++) for (let i = 0; i < s.nx; i++) {
    const k = j * s.nx + i, x = s.x0 + i * s.cell, z = s.z0 + j * s.cell;
    if (!s.h[k]) continue;
    dist[k] = route.nearRoad(x, z).dist;
    if (dist[k] < STRIP) h5[k] = height(x, z);
  }
  block(s, h5, (_x, _z, k) => (dist[k] < 7 ? 1.5 : dist[k] < 14 ? 0.12 : 0), nearMat, (k) => 1 - smooth(SHARP - 18, SHARP, dist[k]));

  // each grid ducks under the finer one: deep well inside it, just below near its edge (so no gap shows)
  grids.forEach((g, n) => {
    const h = Float32Array.from(g.h, (v) => v / 10), finer = grids.slice(0, n);
    const under = (x: number, z: number) => finer.some((f) => x > f.x0 + g.cell && z > f.z0 + g.cell && x < f.x0 + (f.nx - 1) * f.cell - g.cell && z < f.z0 + (f.nz - 1) * f.cell - g.cell);
    block(g, h, n ? (x, z) => (under(x, z) ? 60 : 0) : (x, z) => { const r = route.nearRoad(x, z).dist; return r < STRIP - g.cell * 1.5 ? 20 : r < STRIP + 2 ? 2 : 0; }, ground.material(g));
  });

  for (const geo of verge(route, height, half)) add(geo, nearMat);
  return out;
}

// the first metres beside the tarmac, finer than the 5 m ground can be: columns out from the road's edge, the last one a
// skirt down into that ground. In a hairpin a leg's columns that reach another leg's ground sink out of its way
function verge(route: Route, height: Height, half: number) {
  const OUT = [-0.35, 0.3, 0.9, 1.8, 3, 4.6, 7, 10, 13.5, 14.5], C = OUT.length, STEP = 3, rings = Math.ceil(route.length / STEP), S = route.samples, per = S.length / route.length;
  const pos: number[] = [], up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(), p = new THREE.Vector3(), geos: THREE.BufferGeometry[] = [], parts: number[][] = [];
  for (let i = 0; i <= rings; i++) {
    const d = (i / rings) * route.length, { pos: q, tangent } = smoothPose(route, d, p);
    side.crossVectors(tangent, up).setY(0).normalize();
    for (const s of [-1, 1]) OUT.forEach((o, c) => {
      const x = q.x + side.x * s * (half + o), z = q.z + side.z * s * (half + o), far = Math.abs(route.nearRoad(x, z).at - d * per) > 8;
      pos.push(x, height(x, z) - (c === C - 1 ? 1.5 : far && o > 0 ? 0.4 : 0), z);
    });
    const part = (parts[Math.floor(d / 400)] ??= []);
    if (i < rings) for (const s of [0, 1]) for (let c = 0; c < C - 1; c++) {
      const a = (i * 2 + s) * C + c, b = a + 2 * C;
      part.push(...(s ? [a, a + 1, b, a + 1, b + 1, b] : [a, b, a + 1, a + 1, b, b + 1]));
    }
  }
  const whole = new THREE.BufferGeometry();
  whole.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  whole.setAttribute('near', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3).fill(1), 1));
  whole.setIndex(parts.flat());
  whole.computeVertexNormals();
  for (const part of parts) {
    const geo = new THREE.BufferGeometry(), from = part.reduce((a, b) => Math.min(a, b)), to = part.reduce((a, b) => Math.max(a, b)) + 1;
    for (const [name, size] of [['position', 3], ['normal', 3], ['near', 1]] as const) geo.setAttribute(name, new THREE.BufferAttribute((whole.attributes[name].array as Float32Array).slice(from * size, to * size), size));
    geo.setIndex(part.map((v) => v - from));
    geos.push(geo);
  }
  return geos;
}

// the road's middle with the survey's small kinks eased out (a few cm to a dm): what the eye sees, never what you ride
export function smoothPose(route: Route, d: number, out: THREE.Vector3) {
  const a = new THREE.Vector3(), E = 6, L = route.length, at = (v: number) => route.pose(route.data.oneWay ? Math.min(L, Math.max(0, v)) : v, a).pos;
  const { tangent } = route.pose(d, out), mid = out.clone(), e = route.data.oneWay ? Math.min(E, d, L - d) : E;
  out.add(at(d - e)).add(at(d + e)).add(at(d - e / 2)).add(at(d + e / 2)).divideScalar(5).setY(mid.y);
  if (e > 1) { const ahead = at(d + e).clone(); tangent.copy(ahead.sub(at(d - e))).normalize(); }
  return { pos: out, tangent };
}

// Worn mountain tarmac: grey-brown, polished where wheels run, cracked and patched, frayed at the edges, a thin dashed
// centre line (3 m, 1.33 m apart, as painted there) and no edge lines. One texture is 26 m of road, six dashes
const LEN = 26;
export function tarmac(r: Extract<SkinData['road'], { style: 'tarmac' }>, route: Route, ground: PhotoGround, rand: () => number) {
  const W = 512, H = 2048, cv = document.createElement('canvas'), m = W / (r.width + 0.6), n = H / LEN; // px per m across and along
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!, mid = W / 2;
  g.fillStyle = r.surface; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) { // stains and faded patches
    const x = rand() * W, y = rand() * H, s = 20 + rand() * 90, c = g.createRadialGradient(x, y, 0, x, y, s), v = rand() < 0.55 ? 0 : 255;
    c.addColorStop(0, `rgba(${v},${v},${v},${0.01 + rand() * 0.02})`); c.addColorStop(1, `rgba(${v},${v},${v},0)`);
    for (const dy of [-H, 0, H]) { g.save(); g.translate(0, dy); g.fillStyle = c; g.fillRect(x - s, y - s, 2 * s, 2 * s); g.restore(); }
  }
  for (const s of [-1, 1]) for (const lane of [0.62, 2.05]) { // wheel tracks
    const x = mid + s * lane * m, c = g.createLinearGradient(x - 0.4 * m, 0, x + 0.4 * m, 0);
    c.addColorStop(0, 'rgba(30,28,26,0)'); c.addColorStop(0.5, 'rgba(30,28,26,0.13)'); c.addColorStop(1, 'rgba(30,28,26,0)');
    g.fillStyle = c; g.fillRect(x - 0.4 * m, 0, 0.8 * m, H);
  }
  const crack = (x: number, y: number, a: number, steps: number, w: number, ink: string) => {
    g.strokeStyle = ink; g.lineWidth = w; g.lineJoin = 'round';
    const pts = [[x, y]];
    for (let i = 0; i < steps; i++) { a += (rand() - 0.5) * 0.55; pts.push([(x += Math.cos(a) * 9), (y += Math.sin(a) * 9)]); }
    for (const dy of [-H, 0, H]) { g.beginPath(); pts.forEach(([px, py], i) => (i ? g.lineTo(px, py + dy) : g.moveTo(px, py + dy))); g.stroke(); }
  };
  for (let i = 0; i < 9; i++) crack(rand() * W, rand() * H, rand() < 0.7 ? Math.PI / 2 : 0, 8 + rand() * 20, 0.8, 'rgba(28,26,24,0.24)');
  g.fillStyle = r.lines; // the centre line, then its wear
  for (let k = 0; k < 6; k++) g.fillRect(mid - 0.06 * m, (k * H) / 6 + 20, 0.12 * m, 3 * n);
  const px = g.getImageData(0, 0, W, H), edge = (y: number, k: number) => Math.sin((y / H) * Math.PI * 2 * 3 + k) * 0.03 + Math.sin((y / H) * Math.PI * 2 * 8 + k * 2) * 0.02 + Math.sin((y / H) * Math.PI * 2 * 19 + k * 3) * 0.012;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // the stones in it, and edges that crumble away
    const k = (y * W + x) * 4, v = 1 + (rand() - 0.5) * 0.3 + (rand() < 0.03 ? 0.22 : 0) - (rand() < 0.03 ? 0.2 : 0), in0 = Math.min(x, W - 1 - x) / m - 0.24 - edge(y, x < mid ? 0 : 4);
    const dust = smooth(0.55, 0, in0) * 0.35; // gravel dust along the edge
    for (let c = 0; c < 3; c++) px.data[k + c] = Math.min(255, lerp(px.data[k + c], [150, 143, 130][c], dust) * v);
    px.data[k + 3] = 255 * smooth(-0.06, 0.06, in0 + (rand() - 0.5) * 0.05);
  }
  g.putImageData(px, 0, 0);
  const map = texture(cv), up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(), p = new THREE.Vector3(), w = r.width / 2 + 0.3;
  const mat = new THREE.MeshLambertMaterial({ map, alphaTest: 0.5, alphaToCoverage: true });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, ground.uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${CLOUDS} varying vec2 vGround; varying float vShade;`).replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz; vShade = cloudShade(position.xz);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nuniform sampler2D detailMap; uniform vec3 haze; uniform float hazeAt; varying vec2 vGround; varying float vShade;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float along = vMapUv.y * ${LEN}.0, part = floor(along / 190.0), fresh = fract(sin(part * 12.9898) * 43758.5453); // resurfaced now and then
        diffuseColor.rgb *= fresh > 0.72 ? 0.62 : 0.9 + 0.22 * fresh;
        diffuseColor.rgb *= 0.8 + 0.4 * texture2D(detailMap, vGround / 90.0).b;`)
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= vShade;')
      .replace('#include <fog_fragment>', HAZE);
  };
  const rings = Math.ceil(route.length / 2), out: THREE.Mesh[] = [], PART = 200; // rings a mesh
  for (let from = 0; from < rings; from += PART) {
    const to = Math.min(rings, from + PART), v: number[] = [], uv: number[] = [], nrm: number[] = [], idx: number[] = [];
    for (let i = from; i <= to; i++) {
      const d = (i / rings) * route.length, { pos: q, tangent } = smoothPose(route, d, p);
      side.crossVectors(tangent, up).setY(0).normalize();
      const grade = route.gradeAt(Math.min(route.length - 6, Math.max(6, d))) / 100, l = Math.hypot(grade, 1), t = tangent.setY(0).normalize();
      for (const s of [-1, 1]) { v.push(q.x + side.x * s * w, q.y + 0.12, q.z + side.z * s * w); uv.push((s + 1) / 2, d / LEN); nrm.push((-t.x * grade) / l, 1 / l, (-t.z * grade) / l); }
      const a = (i - from) * 2;
      if (i < to) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    out.push(mesh);
  }
  return out;
}
