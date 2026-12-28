import * as THREE from 'three';
import type { Route } from '../route';
import { CLOUDS, HAZE, PHOTO } from '../ground';
import { smooth } from '../noise';
import { lerp, lite, type Ground, type Rand, type Site, type Tick } from '../kit';

// What grows and lies on a photo ground close to the rider: grass where the photo is meadow, stones where it is bare,
// both in the photo's own colour there. Squares of it are filled ahead of the rider and reused behind. `grass` and
// `stones` = how many a square metre, `above` = no loose stones on the village's paving below that height (m)
const CELL = 16, REACH = lite ? 40 : 64;
export default function cover(p: { grass: number; stones: number; above: number }, route: Route, ground: Ground, rand: Rand, site: Site) {
  const group = new THREE.Group(), photo = site.photo;
  if (!ground || !photo) return group;
  const NG = Math.round(p.grass * CELL * CELL * (lite ? 0.45 : 1)), NS = Math.round(p.stones * CELL * CELL * (lite ? 0.5 : 1));
  const kinds = [{ n: NG, geo: tuft(rand), mat: material(photo.uniforms, true) }, { n: NS, geo: stone(rand), mat: material(photo.uniforms, false) }];
  type Cell = { key: number; x: number; z: number; meshes: THREE.Mesh<THREE.InstancedBufferGeometry>[] };
  const reach = Math.ceil(REACH / CELL) + 1, cells: Cell[] = Array.from({ length: Math.ceil(Math.PI * (REACH / CELL + 1) ** 2) }, () => ({
    key: NaN, x: 0, z: 0,
    meshes: kinds.map(({ n, geo, mat }) => {
      const g = new THREE.InstancedBufferGeometry();
      g.index = geo.index;
      for (const name of ['position', 'normal']) g.setAttribute(name, geo.attributes[name]);
      g.setAttribute('spot', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('lean', new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage));
      g.boundingSphere = new THREE.Sphere();
      const m = new THREE.Mesh(g, mat);
      m.visible = false;
      m.receiveShadow = true;
      group.add(m);
      return m;
    }),
  }));

  // heights and distance to the road on a 1 m lattice, then everything in the square off those
  const M = CELL + 1, h = new Float32Array(M * M), off = new Float32Array(M * M);
  function fill(c: Cell, i: number, j: number) {
    c.x = i * CELL; c.z = j * CELL;
    let low = Infinity, high = -Infinity;
    for (let b = 0; b < M; b++) for (let a = 0; a < M; a++) {
      const k = b * M + a, y = ground!(c.x + a, c.z + b);
      h[k] = y; off[k] = route.nearRoad(c.x + a, c.z + b).dist;
      low = Math.min(low, y); high = Math.max(high, y);
    }
    c.meshes.forEach((m, kind) => {
      const spot = m.geometry.attributes.spot as THREE.InstancedBufferAttribute, lean = m.geometry.attributes.lean as THREE.InstancedBufferAttribute;
      let n = 0;
      for (let t = 0; t < kinds[kind].n; t++) {
        const x = rand() * CELL, z = rand() * CELL, a = Math.floor(x), b = Math.floor(z), u = x - a, v = z - b, k = b * M + a;
        const at = (f: Float32Array) => lerp(lerp(f[k], f[k + 1], u), lerp(f[k + M], f[k + M + 1], u), v);
        if (at(off) < site.half + 0.35 + rand() * 0.5 || (kind && at(h) < p.above)) continue;
        const sx = lerp(h[k] - h[k + 1], h[k + M] - h[k + M + 1], v), sz = lerp(h[k] - h[k + M], h[k + 1] - h[k + M + 1], u), l = Math.hypot(sx, 1, sz);
        spot.setXYZW(n, c.x + x, at(h), c.z + z, rand());
        lean.setXY(n++, sx / l, sz / l);
      }
      spot.needsUpdate = lean.needsUpdate = true;
      m.userData.n = n;
      m.geometry.boundingSphere!.set(new THREE.Vector3(c.x + CELL / 2, (low + high) / 2, c.z + CELL / 2), Math.hypot(CELL * 0.71, (high - low) / 2) + 1);
    });
  }

  const eye = new THREE.Vector2();
  group.userData.tick = ((_dt, at, forward) => {
    eye.set(at.x + forward.x * REACH * 0.55, at.z + forward.z * REACH * 0.55); // mostly ahead: that is where the camera looks
    const ci = Math.floor(eye.x / CELL), cj = Math.floor(eye.y / CELL), away = (x: number, z: number) => Math.hypot(x + CELL / 2 - eye.x, z + CELL / 2 - eye.y);
    const have = new Set<number>(), free: Cell[] = [], want: [number, number, number][] = [];
    for (const c of cells) {
      if (away(c.x, c.z) < REACH + CELL * 0.3 && !Number.isNaN(c.key)) have.add(c.key); else free.push(c);
      const near = Math.hypot(c.x + CELL / 2 - at.x, c.z + CELL / 2 - at.z);
      for (const m of c.meshes) { m.visible = !Number.isNaN(c.key) && m.userData.n > 0; m.geometry.instanceCount = Math.ceil(m.userData.n * (1 - 0.75 * smooth(12, 60, near))); }
    }
    for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
      const d = away((ci + i) * CELL, (cj + j) * CELL), key = (cj + j + 5000) * 10000 + ci + i + 5000;
      if (d < REACH && !have.has(key)) want.push([d, ci + i, cj + j]);
    }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, i, j] of want.slice(0, 2)) { // two squares a frame: no hitch
      const c = free.pop();
      if (!c) break;
      c.key = (j + 5000) * 10000 + i + 5000;
      fill(c, i, j);
    }
  }) as Tick;
  return group;
}

// both kinds are placed, sized, hidden and coloured on the GPU, from the photo under them
function material(uniforms: Record<string, THREE.IUniform>, grass: boolean) {
  const mat = new THREE.MeshLambertMaterial({ side: grass ? THREE.DoubleSide : THREE.FrontSide, flatShading: !grass });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${PHOTO}${CLOUDS}
      attribute vec4 spot; attribute vec2 lean; varying vec3 vTint; varying float vShade;`)
      .replace('#include <beginnormal_vertex>', `
        float turn = spot.w * 6.283, ct = cos(turn), st = sin(turn);
        vec3 objectNormal = ${grass ? 'vec3(lean.x, sqrt(max(0.0, 1.0 - dot(lean, lean))), lean.y)' : 'normal'};`)
      .replace('#include <begin_vertex>', `
        vec4 crisp = sharp(spot.xz, vec2(0.6, 0.0), vec2(0.0, 0.6));
        vec3 under = mix(texture2D(fineMap, (spot.xz - fineBox.xy) / fineBox.zw).rgb, crisp.rgb, crisp.a);
        float green = meadow(under), away = distance(spot.xz, cameraPosition.xz), odd = fract(spot.w * 97.3), size = 1.0 - smoothstep(${(REACH * 1.05).toFixed(1)}, ${(REACH * 1.45).toFixed(1)}, away);
        under = grade(under);
        ${grass ? `
          size *= smoothstep(0.1, 0.5, green) * (0.1 + 0.2 * odd * odd + 0.06 * texture2D(detailMap, spot.xz / 40.0).b);
          vec3 transformed = vec3(position.x * ct - position.z * st, 0.0, position.x * st + position.z * ct) * (1.0 + away * 0.025) * step(0.03, size);
          transformed.y = position.y * size - 0.02;
          vTint = under * mix(vec3(0.72), mix(vec3(1.4, 1.4, 1.2), vec3(1.9, 1.7, 1.2), step(0.86, odd)), position.y);`
    : `
          size *= step(odd, mix(1.0, 0.06, green)) * (0.035 + 0.12 * pow(fract(spot.w * 31.7), 3.0) + 0.4 * pow(fract(spot.w * 57.1), 60.0));
          vec3 transformed = vec3(position.x * ct - position.z * st, position.y * (0.6 + 0.4 * odd), position.x * st + position.z * ct) * size;
          vTint = mix(under, vec3(dot(under, vec3(0.33))), 0.45) * (0.85 + 0.5 * fract(spot.w * 13.1));`}
        transformed += spot.xyz;
        vShade = cloudShade(spot.xz);`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 haze; uniform float hazeAt; varying vec3 vTint; varying float vShade;')
      .replace('#include <map_fragment>', 'diffuseColor.rgb = vTint;')
      .replace('#include <normal_fragment_begin>', grass ? 'vec3 normal = normalize(vNormal), nonPerturbedNormal = normal;' : '#include <normal_fragment_begin>') // both sides of a blade are lit like the ground it stands on
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = diffuseColor.rgb * 0.16;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.directDiffuse *= 0.85 * vShade; totalEmissiveRadiance *= 0.45 + 0.55 * vShade;`)
      .replace('#include <fog_fragment>', HAZE);
  };
  mat.customProgramCacheKey = () => `cover${grass}`;
  return mat;
}

// a tuft: a dozen blades, one triangle each, 1 high (the shader scales them)
function tuft(rand: Rand) {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = rand() * 6.283, r = Math.sqrt(rand()) * 0.26, x = Math.cos(a) * r, z = Math.sin(a) * r, t = rand() * 3.14, w = 0.011 + rand() * 0.009, b = 0.05 + rand() * 0.12, l = rand() * 6.283;
    pos.push(x - Math.cos(t) * w, 0, z - Math.sin(t) * w, x + Math.cos(t) * w, 0, z + Math.sin(t) * w, x + Math.cos(l) * b, 0.55 + rand() * 0.45, z + Math.sin(l) * b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  return g;
}

// a stone about 1 across: a ball pushed in and out, half sunk
function stone(rand: Rand) {
  const g = new THREE.IcosahedronGeometry(0.5, 1), pos = g.attributes.position, dent = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((v) => v.toFixed(3)).join(), d = dent.get(key) ?? dent.set(key, 0.72 + rand() * 0.5).get(key)!;
    pos.setXYZ(i, pos.getX(i) * d * 1.15, pos.getY(i) * d * 0.8 + 0.12, pos.getZ(i) * d);
  }
  return g;
}
