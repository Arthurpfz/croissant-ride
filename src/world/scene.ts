// World: renderer, chase camera and the active skin over the active route. Bloom only for skins that ask for it.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { route, setRoute } from './route';
import { terrainOf, type RouteData, type SkinData } from './packs';
import { buildSkin, type BuiltSkin } from './skin';
import { lite } from './kit';
import { token } from '../tokens';

export function createWorld(canvas: HTMLCanvasElement) {
  let renderer: THREE.WebGLRenderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true }); }
  catch { // no WebGL (e.g. Chrome turns the GPU off after repeated crashes): the route still drives the ride, nothing is drawn
    let skin: SkinData | undefined;
    return {
      renderer: undefined, get skin() { return skin; }, render() {},
      async show(r: RouteData, s: SkinData) { skin = s; setRoute(r); },
      async switchSkin(s: SkinData) { skin = s; },
    };
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 50000); // far enough for the peaks round a real col
  const camPos = new THREE.Vector3(), look = new THREE.Vector3(), tmp = new THREE.Vector3(), roadPos = new THREE.Vector3();
  const side = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  let first = true, yaw = 0, lane = 1.6; // rider heading and side of the road, eased: a one-way road's turn is a glide

  // fog and lights are reused across skins (three.js caches per-light uniforms for good); the sun follows the rider
  // so its small shadow box always covers them
  const fog = new THREE.Fog(0);
  const hemi = new THREE.HemisphereLight();
  const sun = new THREE.DirectionalLight();
  const sunFrom = new THREE.Vector3();
  sun.castShadow = true;
  let reach = 0; // half the shadow box's side: just the rider, or wide enough for the trees and houses beside the road
  function shadowBox(r = 12) {
    if (r === reach) return;
    reach = r;
    Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 100 + r * 2 }).updateProjectionMatrix();
    sun.shadow.mapSize.setScalar(r > 12 && !lite ? 2048 : 1024);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  scene.add(hemi, sun, sun.target);
  scene.fog = fog;
  scene.background = new THREE.Color();
  let built: BuiltSkin;
  let target: SkinData; // the skin on screen, or being faded in
  let composer: EffectComposer | undefined, bloom: UnrealBloomPass | undefined;

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    composer?.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  // clicks on the world go to clickable props (userData.click)
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  canvas.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera);
    for (const t of built.targets) if (ray.intersectObject(t).length) t.userData.click();
  });

  // swap in a route + skin (after the route's terrain has loaded); the old skin's meshes, materials and textures are freed
  async function show(r: RouteData, s: SkinData) {
    target = s;
    const grids = await terrainOf(r, s.ground.type === 'dem' && s.ground.photo);
    if (route?.data !== r) first = true; // camera jumps instead of gliding across the map
    setRoute(r);
    if (built) { scene.remove(built.group); built.dispose(); }
    built = buildSkin(s, route, renderer, grids);
    scene.add(built.group);
    const l = s.light;
    fog.color.set(s.fog.color); fog.near = s.fog.near; fog.far = s.fog.far;
    (scene.background as THREE.Color).set(s.fog.color);
    hemi.color.set(l.sky); hemi.groundColor.set(l.ground); hemi.intensity = l.ambient;
    sun.color.set(l.sun); sun.intensity = l.sunIntensity; sunFrom.set(...l.sunFrom).multiplyScalar(l.shadow ? 1.6 : 1);
    shadowBox(l.shadow && lite ? 24 : l.shadow);
    if (s.bloom && !composer) {
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      composer.addPass((bloom = new UnrealBloomPass(new THREE.Vector2(canvas.clientWidth, canvas.clientHeight), 1, 0, 0)));
      composer.addPass(new OutputPass());
    }
    if (s.bloom) Object.assign(bloom!, s.bloom);
  }

  // mid-ride skin switch behind a short fade; the ride loop runs on its own timer, so nothing else pauses.
  // Presses during the fade just retarget it.
  let switching = false;
  async function switchSkin(s: SkinData) {
    target = s;
    if (switching) return;
    switching = true;
    const fade = parseFloat(token('motion-fade')) * 1000;
    canvas.classList.add('fading');
    await new Promise((r) => setTimeout(r, fade));
    if (built.skin !== target) await show(route.data, target);
    renderer.compile(scene, camera);
    canvas.classList.remove('fading');
    switching = false;
  }

  return {
    renderer, show, switchSkin,
    get skin() { return target; },
    render(dt: number, distance: number, cadence: number, speed: number, effort: number) {
      if (!built) return; // first skin still loading
      const { rider } = built;
      const { pos: q, tangent } = route.pose(distance, roadPos);
      const dir = route.dir(distance), ease = first ? 1 : 1 - Math.exp(-dt * 6), turn = Math.atan2(tangent.x, tangent.z) - yaw;
      yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * ease; // the short way round
      lane += (1.6 * dir - lane) * ease;
      side.crossVectors(tangent, up).setY(0).normalize().multiplyScalar(dir); // the road's own right side, either way
      const at = q.clone().addScaledVector(side, lane).setY(q.y + 0.12);
      const flat = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), ahead = flat.clone().multiplyScalar(Math.hypot(tangent.x, tangent.z)).setY(tangent.y);
      rider.group.position.copy(at);
      rider.group.lookAt(tmp.copy(at).add(ahead));
      rider.update(dt, cadence, speed, effort);

      const want = at.clone().addScaledVector(flat, -4.2).add(new THREE.Vector3(0, 1.9, 0));
      if (built.groundAt) want.y = Math.max(want.y, built.groundAt(want.x, want.z) + 1.5);
      const k = first ? 1 : 1 - Math.exp(-dt * 3);
      camPos.lerp(want, k);
      look.lerp(at.clone().addScaledVector(ahead, 6).add(new THREE.Vector3(0, 1.2, 0)), k);
      first = false;
      camera.position.copy(camPos);
      camera.lookAt(look);
      built.sky.position.copy(camPos);
      built.tick(dt, at, flat, camera);

      sun.target.position.copy(at);
      if (reach > 12) { // a wide box sits ahead of the rider and moves by whole shadow pixels, so still shadows don't crawl
        const px = (reach * 2) / sun.shadow.mapSize.x, toSun = tmp.copy(sunFrom).normalize(), right = new THREE.Vector3().crossVectors(up, toSun).normalize(), above = new THREE.Vector3().crossVectors(toSun, right);
        const t = sun.target.position.addScaledVector(flat, reach * 0.6);
        for (const axis of [right, above]) { const d = t.dot(axis); t.addScaledVector(axis, Math.round(d / px) * px - d); }
      }
      sun.position.copy(sun.target.position).add(sunFrom);
      if (built.skin.bloom) composer!.render(dt);
      else renderer.render(scene, camera);
    },
  };
}
