import * as THREE from 'three';
import type { Route } from '../route';
import type { Trees } from '../packs';
import { CLOUDS, HAZE } from '../ground';
import { smooth } from '../noise';
import { lite, texture, type Ground, type Rand, type Site } from '../kit';

// The route's real trees, each where it stands and as tall as it is: spruce low down, larch taking over with height,
// broadleaves round the villages and in the small ones. Three crossed pictures each, in 512 m blocks so what is out of
// sight is skipped. Nothing above `line` m is a tree there (LiDAR takes overhanging rock for one)
const BLOCK = 512;
export default function trees(p: { line: number; larch: [number, number] }, route: Route, ground: Ground, rand: Rand, site: Site) {
  const group = new THREE.Group(), all = route.data.trees as Trees | undefined, corner = route.data.terrain?.[0];
  if (!ground || !site.photo || !all?.xz || !corner) return group;
  const WIDE = [0.4, 0.46, 0.86], { mat, depth } = materials(pictures([spruce, larch, broadleaf], rand), site.photo.uniforms), shape = crossed();
  const blocks = new Map<number, { at: THREE.Matrix4; kind: number }[]>(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  for (let i = 0; i < all.h.length; i++) {
    const x = corner.x0 + all.xz[i * 2] / 4, z = corner.z0 + all.xz[i * 2 + 1] / 4, tall = all.h[i] / 5, y = ground(x, z);
    if (y > p.line) continue;
    const kind = rand() < (y < 1700 ? (tall < 5.5 ? 0.6 : 0.12) : tall < 4 ? 0.5 : 0) ? 2 : rand() < smooth(p.larch[0], p.larch[1], y) * 0.85 + 0.08 ? 1 : 0;
    const key = (Math.floor(x / BLOCK) + 100) * 1000 + Math.floor(z / BLOCK) + 100, w = WIDE[kind] * tall * (0.85 + rand() * 0.35) * (tall < 6 ? 1.25 : 1);
    (blocks.get(key) ?? blocks.set(key, []).get(key)!).push({ at: m.compose(v.set(x, y - 0.2, z), q.setFromAxisAngle(Y, rand() * 6.283), s.set(w, tall, w)).clone(), kind });
  }
  for (const list of blocks.values()) {
    const geo = shape.clone().setAttribute('kind', new THREE.InstancedBufferAttribute(Uint8Array.from(list, (t) => t.kind), 1)), mesh = new THREE.InstancedMesh(geo, mat, list.length);
    mesh.customDepthMaterial = depth;
    list.forEach((t, i) => { mesh.setMatrixAt(i, t.at); mesh.setColorAt(i, c.setHSL(0.12 + rand() * 0.14, 0.2, 0.72 + rand() * 0.22)); });
    mesh.castShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}

// three upright pictures through the trunk, lit as one round crown (normals point out from the trunk)
function crossed() {
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3, x = Math.cos(a), z = Math.sin(a), i = pos.length / 3;
    for (const [u, t] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const r = u * 2 - 1;
      pos.push((x * r) / 2, t, (z * r) / 2); uv.push(u, t);
      const n = new THREE.Vector3(x * r, 0.35 + t * 0.35, z * r).normalize();
      nrm.push(n.x, n.y, n.z);
    }
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// how a tree is drawn, and how it casts its shadow. All kinds share one picture, side by side
function materials(cv: HTMLCanvasElement, uniforms: Record<string, THREE.IUniform>) {
  const map = texture(cv), pick = (vertex: string) => vertex.replace('#include <common>', '#include <common>\nattribute float kind;').replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv.x = (vMapUv.x + kind) / 3.0;');
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  const depth = new THREE.MeshDepthMaterial({ map, alphaTest: 0.42 });
  depth.onBeforeCompile = (sh) => { sh.vertexShader = pick(sh.vertexShader); };
  const mat = new THREE.MeshLambertMaterial({ map, alphaTest: 0.42, alphaToCoverage: true, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = pick(sh.vertexShader).replace('#include <common>', `#include <common>\n${CLOUDS} varying float vShade;`).replace('#include <begin_vertex>', '#include <begin_vertex>\nvShade = cloudShade(instanceMatrix[3].xz);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 haze; uniform float hazeAt; varying float vShade;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 px = fwidth(vMapUv) * vec2(textureSize(map, 0));
        diffuseColor.a *= 1.0 + 0.28 * max(0.0, log2(max(px.x, px.y))); // a far picture averages its gaps in: keep the crown full`)
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal), nonPerturbedNormal = normal;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = diffuseColor.rgb * 0.22;')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= vShade;')
      .replace('#include <fog_fragment>', HAZE);
  };
  return { mat, depth };
}

const W = 256, H = 512, SHARP = lite ? 1 : 2; // the size a tree is drawn in, and pixels to each of those
function pictures(kinds: ((g: CanvasRenderingContext2D, rand: Rand) => void)[], rand: Rand) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d')!;
  cv.width = W * SHARP * kinds.length; cv.height = H * SHARP;
  kinds.forEach((draw, i) => {
    g.save(); g.scale(SHARP, SHARP); g.translate(i * W, 0);
    g.beginPath(); g.rect(2, 0, W - 4, H); g.clip();
    draw(g, rand);
    g.restore();
  });
  return cv;
}

// a conifer from the bottom whorl up: boughs hang out from the trunk, needles hang from the boughs; dark inside, lighter
// at the tips
function conifer(g: CanvasRenderingContext2D, rand: Rand, o: { whorls: number; boughs: number; droop: number; shape: number; needles: number; hue: number; sat: number; light: number }) {
  const cx = W / 2;
  const bark = g.createLinearGradient(cx - 6, 0, cx + 6, 0);
  bark.addColorStop(0, '#2c241d'); bark.addColorStop(1, '#5a4c3f');
  g.fillStyle = bark;
  g.beginPath(); g.moveTo(cx - 6, H); g.lineTo(cx - 0.8, 14); g.lineTo(cx + 0.8, 14); g.lineTo(cx + 6, H); g.fill();
  for (let k = 0; k < o.whorls; k++) {
    const f = k / o.whorls, y = H * (0.95 - 0.935 * f), reach = (W * 0.485) * (1 - f) ** o.shape * (0.78 + rand() * 0.3) + 2;
    for (let b = 0; b < o.boughs; b++) {
      const side = rand() * 2 - 1, x = side * reach, fall = Math.abs(x) * o.droop * (0.6 + rand() * 0.7), n = Math.ceil(Math.abs(x) * o.needles) + 3;
      const front = 1 - Math.abs(side); // a bough coming at you is short on the picture and catches the light
      for (let i = 0; i < n; i++) {
        const t = Math.sqrt(rand()), px = cx + x * t, py = y + fall * t * t - 3 * (1 - t), l = 4 + 9 * (1 - f) * rand() + 2;
        const light = o.light * (0.35 + 0.75 * t * rand() + 0.35 * front * rand() + 0.2 * f);
        g.strokeStyle = `hsla(${o.hue + rand() * 16 - 8},${o.sat}%,${light}%,0.95)`;
        g.lineWidth = 1 + rand() * 1.3;
        g.beginPath(); g.moveTo(px, py); g.lineTo(px + (rand() - 0.5) * 5 + Math.sign(x) * 2.5, py + l); g.stroke();
      }
    }
  }
}
const spruce = (g: CanvasRenderingContext2D, rand: Rand) => conifer(g, rand, { whorls: 74, boughs: 11, droop: 0.24, shape: 0.86, needles: 0.42, hue: 104, sat: 20, light: 25 });
const larch = (g: CanvasRenderingContext2D, rand: Rand) => conifer(g, rand, { whorls: 46, boughs: 8, droop: 0.12, shape: 0.7, needles: 0.36, hue: 78, sat: 28, light: 35 });

// a broadleaf or a bush: leaf clumps over a dark inside, lit from above
function broadleaf(g: CanvasRenderingContext2D, rand: Rand) {
  const cx = W / 2;
  g.strokeStyle = '#4a3f34'; g.lineCap = 'round';
  for (let i = 0; i < 7; i++) { g.lineWidth = 9 - i; g.beginPath(); g.moveTo(cx + (i - 3) * 2, H); g.quadraticCurveTo(cx, H * 0.75, cx + (rand() - 0.5) * W * 0.6, H * (0.3 + rand() * 0.3)); g.stroke(); }
  const clumps = Array.from({ length: 46 }, () => { const a = rand() * 6.283, r = Math.sqrt(rand()); return [cx + Math.cos(a) * r * W * 0.36, H * 0.45 + Math.sin(a) * r * H * 0.35, 20 + rand() * 24]; }).sort((a, b) => b[1] - a[1]);
  for (const [x, y, r] of clumps) for (let i = 0; i < 420; i++) {
    const a = rand() * 6.283, d = Math.sqrt(rand()) * r, px = x + Math.cos(a) * d, py = y + Math.sin(a) * d * 1.3, up = 0.5 - (Math.sin(a) * d) / r / 2;
    g.fillStyle = `hsla(${74 + rand() * 24},${24 + rand() * 9}%,${9 + up * 17 + rand() * 9}%,0.95)`;
    g.beginPath(); g.ellipse(px, py, 1 + rand() * 1.5, 0.8 + rand() * 1.4, a, 0, 7); g.fill();
  }
}
