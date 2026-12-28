// A route from a pack: road line + elevation profile. Drives grade, physics and the FIT; skins never change it.
// A loop wraps round; a one-way road is ridden to the end and back, again and again.
import * as THREE from 'three';
import type { RouteData } from './packs';

const CELL = 150; // nearest-road bucket grid (m)
type Sample = { x: number; z: number; e: number; i: number };
const key = (cx: number, cz: number) => (cx + 32768) * 65536 + cz + 32768; // bucket id (numbers: terrain building asks millions of times)

export class Route {
  readonly curve: THREE.CatmullRomCurve3;
  readonly length: number;
  readonly samples: Sample[]; // dense (x, z, elev) for terrain blending + minimap
  private buckets = new Map<number, Sample[]>();
  private tmp = new THREE.Vector3();
  readonly data: RouteData;

  constructor(data: RouteData) {
    this.data = data;
    this.curve = new THREE.CatmullRomCurve3(data.line.map(([x, z]) => new THREE.Vector3(x, 0, z)), !data.oneWay, 'centripetal');
    this.curve.arcLengthDivisions = Math.max(200, data.line.length * 4); // the default 200 is too coarse for a long real road
    this.length = this.curve.getLength();
    const n = Math.max(1200, Math.ceil(this.length / 5)), last = data.oneWay ? n - 1 : n;
    this.samples = Array.from({ length: n }, (_, i) => {
      const p = this.curve.getPointAt(i / last);
      return { x: p.x, z: p.z, e: this.profile(i / last), i };
    });
    for (const s of this.samples) {
      const k = key(Math.floor(s.x / CELL), Math.floor(s.z / CELL));
      (this.buckets.get(k) ?? this.buckets.set(k, []).get(k)!).push(s);
    }
  }

  // how far along the road (0–1) `dist` metres of riding puts you; a one-way road turns round at each end
  frac(dist: number) {
    if (!this.data.oneWay) return (((dist / this.length) % 1) + 1) % 1;
    const t = (((dist / this.length) % 2) + 2) % 2;
    return t <= 1 ? t : 2 - t;
  }
  // +1 riding the way the road was drawn, -1 on the way back
  dir(dist: number) { return this.data.oneWay && (((dist / this.length) % 2) + 2) % 2 > 1 ? -1 : 1; }

  // elevation (m) at road fraction u: Catmull-Rom through the evenly spaced profile (a one-way road's ends don't wrap)
  private profile(u: number) {
    const e = this.data.elevation, n = e.length;
    const at = (k: number) => (this.data.oneWay ? e[Math.min(n - 1, Math.max(0, k))] : e[((k % n) + n) % n]);
    const t = u * (this.data.oneWay ? n - 1 : n), i = Math.min(Math.floor(t), this.data.oneWay ? n - 2 : n), f = t - i;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f * f * f);
  }

  elevAt(dist: number) { return this.profile(this.frac(dist)); }

  gradeAt(dist: number) {
    const h = 5;
    return ((this.elevAt(dist + h) - this.elevAt(dist - h)) / (2 * h)) * 100;
  }

  pose(dist: number, out = new THREE.Vector3()) {
    const u = this.frac(dist);
    this.curve.getPointAt(u, out);
    out.y = this.profile(u);
    const tangent = this.curve.getTangentAt(u, this.tmp).clone().multiplyScalar(this.dir(dist));
    tangent.y = this.gradeAt(dist) / 100;
    return { pos: out, tangent: tangent.normalize() };
  }

  // the nearest point of the road: how far it is, its elevation and where it is along `samples` (a fraction between two)
  nearRoad(x: number, z: number) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    let best = Infinity, near: Sample | undefined;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const s of this.buckets.get(key(cx + i, cz + j)) ?? []) {
        const d = (s.x - x) ** 2 + (s.z - z) ** 2;
        if (d < best) { best = d; near = s; }
      }
    }
    if (!near) return { dist: Infinity, e: 0, at: 0 };
    let { e, i: at } = near;
    for (const i of [near.i - 1, near.i + 1]) {
      const o = this.samples[i];
      if (!o) continue;
      const dx = o.x - near.x, dz = o.z - near.z, t = Math.min(1, ((x - near.x) * dx + (z - near.z) * dz) / (dx * dx + dz * dz || 1));
      const d = t > 0 ? (near.x + dx * t - x) ** 2 + (near.z + dz * t - z) ** 2 : Infinity;
      if (d < best) { best = d; e = near.e + (o.e - near.e) * t; at = near.i + (i - near.i) * t; }
    }
    return { dist: Math.sqrt(best), e, at };
  }
}

// the active route: physics, HUD and world all follow it
export let route: Route;
export const setRoute = (data: RouteData) => (route = route?.data === data ? route : new Route(data));
