import * as THREE from 'three';
import type { Route } from '../route';
import { sceneryOf } from '../packs';
import { HAZE, PHOTO } from '../ground';
import { texture, type Ground, type Rand, type Site } from '../kit';

// The route's real buildings (footprint, heading and height from its scenery) on a `photo` ground, as Alpine chalets:
// rendered walls below, weathered boards above, shutters, balconies and chimneys, and a roof with its ridge along the
// long side in the colour it has on the photo. Churches and chapels get a tower with a spire; the house nearest the
// road in the first 600 m is the boulangerie, with a lit window and a croissant on its sign.
export default function village(p: { wall: string[]; wood: string[]; roof: string[]; glass: string; tower: string; bakery: string }, route: Route, ground: Ground, rand: Rand, site: Site) {
  const group = new THREE.Group(), all = sceneryOf(route.data)?.buildings, photo = site.photo;
  if (!ground || !all || !photo) return group;
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const prism = new THREE.CylinderGeometry(1, 1, 1, 3).rotateX(-Math.PI / 2).translate(0, 0.5, 0); // ridge along z, apex 1.5 up, 1.732 wide
  const roofs = new THREE.InstancedMesh(prism, photoRoof(photo.uniforms), all.length);
  const q = new THREE.Quaternion(), m4 = new THREE.Matrix4(), v = new THREE.Vector3(), s = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  const pick = (list: string[]) => c.set(list[Math.floor(rand() * list.length)]).multiplyScalar(0.9 + rand() * 0.2);
  const towerMat = new THREE.MeshLambertMaterial({ color: p.tower, flatShading: true }), spireMat = new THREE.MeshLambertMaterial({ color: p.roof[0], flatShading: true });
  // the walls are two meshes, render and boards: a quad per side and storey band, tinted per house, each tile of the
  // texture one window
  const mesh = () => ({ pos: [] as number[], uv: [] as number[], col: [] as number[], idx: [] as number[] }), stoneWalls = mesh(), woodWalls = mesh();
  const extras = mesh(), unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), corner = unit.attributes.position, faces = unit.index!.array;
  const start = route.samples[0];
  let n = 0, bakery: { x: number; y: number; z: number; yaw: number; w: number; d: number; dist: number } | undefined;

  for (const [x, z, w, d, deg, h, church] of all) {
    const yaw = (deg * Math.PI) / 180, cos = Math.cos(yaw), sin = Math.sin(yaw);
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [x + (a * w * cos + b * d * sin) / 2, z + (b * d * cos - a * w * sin) / 2]);
    const near = route.nearRoad(x, z).dist;
    if (corners.some(([cx, cz]) => route.nearRoad(cx, cz).dist < site.half + 1) || near < site.half + 1) continue; // the road's own cutting wins
    // on a slope the walls start at the lowest corner
    const y = Math.min(ground(x, z), ...corners.map(([cx, cz]) => ground(cx, cz))) - 0.5;
    const top = Math.max(ground(x, z) + h, y + 3), stone = (top - y) * (h > 9 ? 0.3 : 0.5), rise = Math.min(4.5, Math.max(1.2, w * 0.28));
    const plain = church || rand() < 0.4; // rendered all the way up
    for (const [y0, y1, tint, { pos, uv, col, idx }] of [[y, y + stone, pick(p.wall).clone(), stoneWalls], [y + stone, top, pick(plain ? p.wall : p.wood).clone(), plain ? stoneWalls : woodWalls]] as const) {
      const foot = y0 === y ? 0.72 : 1; // darker toward the ground
      corners.forEach(([ax, az], k) => {
        const [bx, bz] = corners[(k + 1) % 4], across = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 3.4)), up = Math.max(1, Math.round((y1 - y0) / 2.8)), i = pos.length / 3;
        pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az);
        const u = Math.floor(rand() * 4), v0 = Math.floor(rand() * 2);
        uv.push(u, v0, u + across, v0, u + across, v0 + up, u, v0 + up);
        for (let j = 0; j < 4; j++) { const f = j < 2 ? foot : 1; col.push(tint.r * f, tint.g * f, tint.b * f); }
        idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
      });
    }
    q.setFromAxisAngle(Y, yaw);
    roofs.setMatrixAt(n, m4.compose(v.set(x, top - rise * 0.2, z), q, s.set((1.2 * (w + 1)) / 1.732, rise * 0.8, d + 1.4))); // eaves hang over the walls
    roofs.setColorAt(n++, pick(p.roof));
    if (!church && near < 110) { // balconies along the long sides, a chimney by the ridge
      const box = (cx: number, by: number, cz: number, bw: number, bh: number, bd: number, tint: THREE.Color) => {
        const i = extras.pos.length / 3;
        for (let k = 0; k < corner.count; k++) {
          const lx = cx + corner.getX(k) * bw, lz = cz + corner.getZ(k) * bd;
          extras.pos.push(x + lx * cos + lz * sin, by + corner.getY(k) * bh, z + lz * cos - lx * sin);
          extras.uv.push(0, 0); extras.col.push(tint.r, tint.g, tint.b);
        }
        for (const f of faces) extras.idx.push(i + f);
      };
      const rail = pick(p.wood).clone().multiplyScalar(0.8), floors = Math.max(1, Math.round((top - y - stone) / 2.8)), storey = (top - y - stone) / floors;
      if (h > 5 && d > 7) for (const side of [1, -1]) if (rand() < 0.65) for (let f = 0; f < Math.min(floors, 5); f++) {
        const by = y + stone + f * storey - 0.1, long = d * 0.84, cx = side * (w / 2 + 0.5);
        box(cx, by, 0, 1.05, 0.14, long, rail);
        for (let r = 0; r < 3; r++) box(side * (w / 2 + 1), by + 0.3 + r * 0.3, 0, 0.05, 0.16, long, rail);
        for (const end of [-1, 1]) box(cx, by + 0.14, (end * long) / 2, 1, 0.95, 0.06, rail);
      }
      box((rand() - 0.5) * w * 0.3, top + rise * 0.5, (rand() - 0.5) * d * 0.6, 0.7, rise * 0.5 + 1.1, 0.7, pick(p.wall));
    }
    if (church) { // bell tower at one end of the nave
      const side = Math.min(w * 0.6, 5), tall = Math.max(h * 1.9, 9);
      const tower = new THREE.Mesh(box, towerMat), spire = new THREE.Mesh(new THREE.ConeGeometry(side * 0.72, tall * 0.45, 4).rotateY(Math.PI / 4).translate(0, tall * 0.225, 0), spireMat);
      tower.scale.set(side, tall, side);
      spire.position.y = tall;
      const t = new THREE.Group().add(tower, spire);
      t.position.set(x + (sin * d) / 2, y, z + (cos * d) / 2);
      t.rotation.y = yaw;
      tower.castShadow = spire.castShadow = true;
      group.add(t);
    }
    const out = Math.hypot(x - start.x, z - start.z);
    if (!church && near < (bakery?.dist ?? 40) && out > 150 && out < 600) bakery = { x, y: ground(x, z), z, yaw, w, d, dist: near };
  }
  roofs.count = n;
  const build = (m: ReturnType<typeof mesh>, map?: THREE.Texture) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(m.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(m.col, 3));
    geo.setIndex(m.idx);
    return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: map ?? null, vertexColors: true, flatShading: true, side: THREE.DoubleSide }));
  };
  const walls = [build(stoneWalls, facade(p.glass, false, rand)), build(woodWalls, facade(p.glass, true, rand)), build(extras)];
  for (const m of [...walls, roofs]) { m.castShadow = true; m.receiveShadow = true; }
  group.add(...walls, roofs);

  // boulangerie: a warm window and a hanging sign on both long faces
  if (bakery) {
    const b = new THREE.Group();
    b.position.set(bakery.x, bakery.y, bakery.z);
    b.rotation.y = bakery.yaw;
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.6), new THREE.MeshBasicMaterial({ color: new THREE.Color(p.bakery).multiplyScalar(1.4) }));
    for (const side of [1, -1]) { // both faces, so the window shows whichever way the house stands to the road
      const win = glow.clone();
      win.position.set((side * bakery.w) / 2 + side * 0.02, 1.6, 0);
      win.rotation.y = (side * Math.PI) / 2;
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.3), new THREE.MeshLambertMaterial({ map: texture(croissantSign()), side: THREE.DoubleSide }));
      sign.position.set(side * (bakery.w / 2 + 0.9), 3.4, bakery.d / 2 - 1);
      b.add(win, sign);
    }
    group.add(b);
  }
  return group;
}

// a roof in its own colour on the photo (cooled toward the skin's greys, never as white as a glint), with standing
// seams; its gable ends are boards
function photoRoof(uniforms: Record<string, THREE.IUniform>) {
  const mat = new THREE.MeshLambertMaterial({ flatShading: true });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${PHOTO}\nvarying vec3 vRoof; varying float vAlong, vGable;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRoof = min(vec3(0.2), texture2D(fineMap, (instanceMatrix[3].xz - fineBox.xy) / fineBox.zw).rgb);
        vAlong = position.z * length(instanceMatrix[2].xyz); vGable = step(0.9, abs(normal.z));`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${PHOTO}\nvarying vec3 vRoof; varying float vAlong, vGable;`)
      .replace('#include <color_fragment>', `
        float seam = fract(vAlong / 0.55), sharpness = 1.0 - smoothstep(0.1, 0.5, fwidth(vAlong / 0.55));
        diffuseColor.rgb = mix(mix(vColor.rgb, vRoof, 0.65) * (1.0 - 0.35 * sharpness * step(seam, 0.12)), vec3(0.09, 0.068, 0.05), vGable);`)
      .replace('#include <fog_fragment>', HAZE);
  };
  return mat;
}

// 4 × 2 wall tiles in greys, to take the house's tint: windows with shutters open or closed, a door or a blank here and
// there, on render or on upright boards
function facade(glass: string, boards: boolean, rand: Rand) {
  const T = 256, cv = document.createElement('canvas');
  cv.width = T * 4; cv.height = T * 2;
  const g = cv.getContext('2d')!, grey = (v: number, a = 1) => `rgba(${v},${v},${v},${a})`;
  g.fillStyle = grey(236); g.fillRect(0, 0, cv.width, cv.height);
  if (boards) for (let x = 0; x < cv.width; x += 16) { g.fillStyle = grey(190 + rand() * 65, 0.75); g.fillRect(x, 0, 16, cv.height); g.fillStyle = grey(70, 0.6); g.fillRect(x, 0, 1.6, cv.height); }
  for (let i = 0; i < 9000; i++) { const v = rand() < 0.5 ? 255 : 90; g.fillStyle = grey(v, 0.09); g.fillRect(rand() * cv.width, rand() * cv.height, boards ? 1.5 : 1 + rand() * 4, boards ? 8 + rand() * 40 : 1 + rand() * 3); }
  for (let j = 0; j < 2; j++) for (let i = 0; i < 4; i++) {
    const x = i * T, y = j * T, kind = [0, 1, 0, 2, 1, 0, 3, 0][j * 4 + i]; // 0 window, 1 window with its shutters, 2 a pair of small ones, 3 blank
    const pane = (px: number, py: number, w: number, h: number) => {
      g.fillStyle = grey(60, 0.35); g.fillRect(px - 9, py - 5, w + 20, h + 16); // the reveal's shade
      g.fillStyle = boards ? '#d8cfbf' : '#a48f76'; g.fillRect(px - 7, py - 7, w + 14, h + 14);
      const sky = g.createLinearGradient(px, py, px + w * 0.4, py + h);
      sky.addColorStop(0, '#8fa3b5'); sky.addColorStop(0.35, glass); sky.addColorStop(1, '#1d2329');
      g.fillStyle = sky; g.fillRect(px, py, w, h);
      g.fillStyle = 'rgba(236,230,218,0.8)'; g.fillRect(px + 3, py + h * 0.1, w * 0.18, h * 0.86); g.fillRect(px + w * 0.8, py + h * 0.1, w * 0.17, h * 0.86); // curtains
      g.fillStyle = boards ? '#d8cfbf' : '#a48f76'; g.fillRect(px + w / 2 - 3, py, 6, h); g.fillRect(px, py + h * 0.42, w, 4);
      g.fillStyle = grey(150); g.fillRect(px - 12, py + h + 7, w + 24, 7);
    };
    if (kind === 2) { pane(x + 52, y + 84, 50, 66); pane(x + 154, y + 84, 50, 66); } else if (kind < 2) pane(x + 88, y + 62, 80, 112);
    if (kind === 1) for (const sx of [x + 34, x + 178]) {
      g.fillStyle = '#7d5f45'; g.fillRect(sx, y + 56, 44, 124);
      g.fillStyle = 'rgba(40,28,20,0.45)'; for (let k = 1; k < 4; k++) g.fillRect(sx + k * 11, y + 56, 1.6, 124);
      g.fillRect(sx, y + 78, 44, 7); g.fillRect(sx, y + 150, 44, 7);
    }
  }
  const t = texture(cv);
  t.repeat.set(1 / 4, 1 / 2);
  return t;
}

// "BOULANGERIE" with a croissant
export function croissantSign(text = 'BOULANGERIE') {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 128;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#2b2c30'; g.fillRect(0, 0, 256, 128);
  g.strokeStyle = '#ecebe6'; g.lineWidth = 4; g.strokeRect(4, 4, 248, 120);
  croissant(g, 128, 48, 40);
  g.fillStyle = '#ecebe6'; g.font = '700 22px system-ui, sans-serif'; g.textAlign = 'center';
  g.fillText(text, 128, 112);
  return cv;
}

// a crescent in crust (thick in the middle, pointed horns: two half-ellipses of the same width) with darker rolls across it
export function croissant(g: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  const y0 = cy + r * 0.45, w = r * 1.15;
  g.fillStyle = '#e8783a';
  g.beginPath();
  g.ellipse(cx, y0, w, r * 0.85, 0, Math.PI, 0);
  g.ellipse(cx, y0, w, r * 0.3, 0, 0, Math.PI, true);
  g.fill();
  g.strokeStyle = '#b4521d'; g.lineWidth = r * 0.08; g.lineCap = 'round';
  for (const t of [-0.6, -0.22, 0.22, 0.6]) {
    const a = Math.PI * (1.5 + t * 0.55), c = Math.cos(a), s = Math.sin(a);
    g.beginPath();
    g.moveTo(cx + c * w * 0.97, y0 + s * r * 0.31);
    g.quadraticCurveTo(cx + c * w + t * r * 0.25, y0 + s * r * 0.55, cx + c * w * 0.99, y0 + s * r * 0.82);
    g.stroke();
  }
}
