import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { VRButton } from "three/examples/jsm/webxr/VRButton.js";
import {
  areaDisplayName,
  buildingDisplayName,
  photoUtm,
  sampleTerrainZ,
  type CampusArea,
  type CampusBuilding,
  type CampusBundle,
  type CampusPhoto,
  type CampusPick,
} from "./campus-data";

export type CampusNavMode = "orbit" | "top" | "walk" | "cycle";

interface Origin {
  e: number;
  n: number;
  z: number;
}

export class CampusView {
  private renderer: THREE.WebGLRenderer | null = null;
  private labelRenderer: CSS2DRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private root = new THREE.Group();
  private pickables: THREE.Object3D[] = [];
  private labels: { obj: CSS2DObject; building: CampusBuilding; el: HTMLButtonElement }[] = [];
  private frame = 0;
  private running = false;
  private ready = false;
  private origin: Origin = { e: 0, n: 0, z: 0 };
  private bundle: CampusBundle | null = null;
  private mode: CampusNavMode = "orbit";
  private keys = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private eye = new THREE.Vector3();
  private selectedId: string | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDown: { x: number; y: number } | null = null;
  private looking = false;
  private lastLook = { x: 0, y: 0 };
  private joy = { x: 0, y: 0 };
  private clock = new THREE.Clock();
  private pathIndex: { x: number; y: number }[] = [];
  private hud: HTMLElement | null = null;
  private mini: HTMLCanvasElement | null = null;
  private vrBound = false;
  private photos: CampusPhoto[] = [];
  private photoLayer = true;
  private photoGroup = new THREE.Group();
  private selectedPhotoId: string | null = null;
  onPick: ((pick: CampusPick | null) => void) | null = null;
  onPhoto: ((photo: CampusPhoto) => void) | null = null;
  onMode: ((mode: CampusNavMode) => void) | null = null;

  constructor(private host: HTMLElement) {}

  private ensure(): boolean {
    if (this.ready && this.renderer && this.camera && this.controls) return true;
    try {
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor("#8fb7d4", 1);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.xr.enabled = true;
      renderer.domElement.style.touchAction = "none";
      renderer.domElement.className = "campus-gl";
      this.host.appendChild(renderer.domElement);

      const labels = new CSS2DRenderer();
      labels.domElement.className = "campus-labels";
      labels.domElement.style.position = "absolute";
      labels.domElement.style.inset = "0";
      labels.domElement.style.pointerEvents = "none";
      this.host.appendChild(labels.domElement);

      const camera = new THREE.PerspectiveCamera(55, 1, 0.15, 8000);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.touches.ONE = THREE.TOUCH.ROTATE;
      controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
      controls.maxPolarAngle = Math.PI * 0.49;

      this.scene.background = skyTexture();
      this.scene.fog = new THREE.Fog("#d5e4ef", 420, 1800);
      this.scene.add(new THREE.HemisphereLight(0xf2f7ff, 0x8d8678, 0.78));
      const sun = new THREE.DirectionalLight(0xfff4de, 1.25);
      sun.position.set(220, 340, 140);
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.near = 20;
      sun.shadow.camera.far = 1400;
      sun.shadow.camera.left = -500;
      sun.shadow.camera.right = 500;
      sun.shadow.camera.top = 500;
      sun.shadow.camera.bottom = -500;
      this.scene.add(sun);
      const fill = new THREE.DirectionalLight(0xb9d4ea, 0.28);
      fill.position.set(-120, 80, -60);
      this.scene.add(fill);
      this.scene.add(this.root);

      this.renderer = renderer;
      this.labelRenderer = labels;
      this.camera = camera;
      this.controls = controls;
      this.bindInput(renderer.domElement);
      this.ensureHud();
      this.ready = true;
      return true;
    } catch {
      return false;
    }
  }

  setVisible(on: boolean): void {
    this.host.hidden = !on;
    if (this.hud) this.hud.hidden = !on;
    if (this.labelRenderer) this.labelRenderer.domElement.hidden = !on;
    if (on) {
      if (!this.ensure()) return;
      this.resize();
      this.start();
    } else {
      this.stop();
    }
  }

  resize(): void {
    if (!this.renderer || !this.camera) return;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.labelRenderer?.setSize(w, h);
  }

  show(bundle: CampusBundle): void {
    if (!this.ensure() || !this.camera || !this.controls) return;
    this.bundle = bundle;
    this.clearRoot();
    const ring = bundle.campus.ring;
    let se = 0;
    let sn = 0;
    for (const p of ring) {
      se += p[0];
      sn += p[1];
    }
    const terrain = bundle.terrain;
    this.origin = {
      e: se / ring.length,
      n: sn / ring.length,
      z: (terrain.minZ + terrain.maxZ) / 2,
    };
    this.buildTerrain(bundle);
    this.buildBoundary(bundle);
    this.buildAreas(bundle);
    this.buildPaths(bundle);
    this.buildBuildings(bundle);
    this.buildTrees(bundle);
    this.buildPhotos();
    this.indexPaths(bundle);
    this.setMode("orbit");
    this.frameCampus();
    this.drawMini();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    for (const item of this.labels) {
      item.el.classList.toggle("active", item.building.id === id);
    }
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.userData.buildingId) return;
      const mat = mesh.material as THREE.MeshLambertMaterial;
      if (!mat || !mat.emissive) return;
      mat.emissive.setHex(mesh.userData.buildingId === id ? 0xc4a15a : 0x000000);
    });
  }

  setPhotos(photos: CampusPhoto[]): void {
    this.photos = photos;
    if (this.bundle) this.buildPhotos();
    this.drawMini();
  }

  setPhotoLayer(on: boolean): void {
    this.photoLayer = on;
    this.photoGroup.visible = on;
    this.drawMini();
    this.syncHud();
  }

  photoLayerOn(): boolean {
    return this.photoLayer;
  }

  nearestPhoto(): CampusPhoto | null {
    if (!this.photos.length || !this.bundle) return null;
    const walking = this.mode === "walk" || this.mode === "cycle";
    const e = (walking ? this.eye.x : this.camera?.position.x ?? 0) + this.origin.e;
    const n = this.origin.n - (walking ? this.eye.z : this.camera?.position.z ?? 0);
    const heading = walking ? yawToCompass(this.yaw) : null;
    let best: { photo: CampusPhoto; score: number } | null = null;
    for (const photo of this.photos) {
      const [pe, pn] = photoUtm(photo);
      const d = Math.hypot(pe - e, pn - n);
      if (d > 80) continue;
      let score = d;
      if (heading != null && photo.compass_angle != null) {
        const diff = Math.abs(((photo.compass_angle - heading + 540) % 360) - 180);
        score += diff * 0.35;
      }
      if (!best || score < best.score) best = { photo, score };
    }
    return best?.photo ?? null;
  }

  goToPhoto(id: string): void {
    const photo = this.photos.find((p) => p.id === id);
    if (!photo || !this.bundle) return;
    const [pe, pn] = photoUtm(photo);
    const heading = ((photo.compass_angle ?? 0) * Math.PI) / 180;
    const e = pe - Math.sin(heading) * 3;
    const n = pn - Math.cos(heading) * 3;
    const z = sampleTerrainZ(this.bundle.terrain, e, n);
    if (this.mode !== "walk" && this.mode !== "cycle") this.setMode("walk");
    this.eye.copy(this.toScene(e, n, z + 1.7));
    this.yaw = compassToYaw(photo.compass_angle ?? 0);
    this.pitch = -0.04;
    this.applyLook();
    this.selectedPhotoId = id;
    this.syncHud();
  }

  frameArea(kind: string): void {
    const area = this.bundle?.areas.find((a) => a.kind === kind);
    if (!area || !this.camera || !this.controls || !this.bundle) return;
    const [e, n] = area.centroid;
    const z = area.baseZ ?? sampleTerrainZ(this.bundle.terrain, e, n);
    const target = this.toScene(e, n, z + 2);
    this.setMode("orbit");
    this.controls.target.copy(target);
    this.camera.position.set(target.x + 70, target.y + 55, target.z + 80);
    this.controls.update();
  }

  flyToBuilding(id: string): void {
    const building = this.bundle?.buildings.find((b) => b.id === id);
    if (!building || !this.camera || !this.controls || !this.bundle) return;
    const [e, n] = building.centroid;
    const z = sampleTerrainZ(this.bundle.terrain, e, n);
    const target = this.toScene(e, n, z + building.heightM * 0.45);
    if (this.mode === "walk" || this.mode === "cycle") {
      const stand = this.toScene(e, n - 18, z + (this.mode === "cycle" ? 1.55 : 1.7));
      this.eye.copy(stand);
      this.yaw = Math.atan2(target.x - stand.x, target.z - stand.z);
      this.pitch = -0.08;
      this.applyLook();
    } else {
      this.controls.target.copy(target);
      this.camera.position.set(target.x + 78, target.y + 46, target.z + 92);
      this.controls.update();
    }
    this.setSelected(id);
  }

  setMode(mode: CampusNavMode): void {
    this.mode = mode;
    if (!this.camera || !this.controls || !this.bundle) return;
    const walking = mode === "walk" || mode === "cycle";
    this.controls.enabled = !walking;
    this.host.classList.toggle("campus-walking", walking);
    if (walking) {
      const start = this.spawnPoint();
      this.eye.copy(start);
      const target = this.toScene(this.origin.e, this.origin.n + 40, sampleTerrainZ(this.bundle.terrain, this.origin.e, this.origin.n) + 4);
      this.yaw = Math.atan2(target.x - this.eye.x, target.z - this.eye.z);
      this.pitch = -0.06;
      this.applyLook();
    } else if (mode === "top") {
      const t = this.controls.target.clone();
      this.camera.position.set(t.x, t.y + 420, t.z + 0.2);
      this.controls.maxPolarAngle = 0.08;
      this.controls.update();
    } else {
      this.controls.maxPolarAngle = Math.PI * 0.49;
      this.frameCampus();
    }
    this.syncHud();
    this.onMode?.(mode);
  }

  getMode(): CampusNavMode {
    return this.mode;
  }

  debugState(): { mode: CampusNavMode; camera: number[]; eye: number[]; labels: number; buildingBox: number[] | null } {
    let buildingBox: number[] | null = null;
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (buildingBox || !mesh.isMesh || !mesh.userData.buildingId) return;
      const box = new THREE.Box3().setFromObject(mesh);
      buildingBox = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
    });
    return {
      mode: this.mode,
      camera: this.camera ? [this.camera.position.x, this.camera.position.y, this.camera.position.z] : [],
      eye: [this.eye.x, this.eye.y, this.eye.z],
      labels: this.labels.length,
      buildingBox,
    };
  }

  refreshLabels(): void {
    if (!this.bundle) return;
    for (const item of this.labels) {
      item.el.textContent = buildingDisplayName(item.building);
      item.el.title = buildingDisplayName(item.building);
    }
  }

  private spawnPoint(): THREE.Vector3 {
    const bundle = this.bundle!;
    const anchor: [number, number] = [this.origin.e, this.origin.n];
    let best: { x: number; y: number; d: number } | null = null;
    for (const path of bundle.paths) {
      for (const p of path.rings[0] ?? []) {
        const d = Math.hypot(p[0] - anchor[0], p[1] - anchor[1]);
        if (d < 28 || d > 90) continue;
        if (this.insideBuilding(p[0], p[1]) || this.nearBuilding(p[0], p[1], 24)) continue;
        if (!best || Math.abs(d - 32) < Math.abs(best.d - 32)) best = { x: p[0], y: p[1], d };
      }
    }
    let e = best?.x ?? anchor[0];
    let n = best?.y ?? anchor[1] - 40;
    if (!best) {
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const ce = anchor[0] + Math.cos(ang) * 36;
        const cn = anchor[1] + Math.sin(ang) * 36;
        if (!this.insideBuilding(ce, cn) && !this.nearBuilding(ce, cn, 14)) {
          e = ce;
          n = cn;
          break;
        }
      }
    }
    for (let step = 0; step < 12 && (this.insideBuilding(e, n) || this.nearBuilding(e, n, 12)); step++) {
      const dx = e - anchor[0];
      const dy = n - anchor[1];
      const len = Math.hypot(dx, dy) || 1;
      e += (dx / len) * 4;
      n += (dy / len) * 4;
    }
    const z = Math.max(
      sampleTerrainZ(bundle.terrain, e, n),
      sampleTerrainZ(bundle.terrain, e + 4, n),
      sampleTerrainZ(bundle.terrain, e - 4, n),
      sampleTerrainZ(bundle.terrain, e, n + 4),
      sampleTerrainZ(bundle.terrain, e, n - 4),
    );
    return this.toScene(e, n, z + 1.7);
  }

  private nearBuilding(e: number, n: number, margin: number): boolean {
    for (const building of this.bundle?.buildings ?? []) {
      const ring = building.rings[0];
      if (!ring) continue;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (distToSegment(e, n, a[0], a[1], b[0], b[1]) < margin) return true;
      }
    }
    return false;
  }

  private insideBuilding(e: number, n: number): boolean {
    for (const building of this.bundle?.buildings ?? []) {
      const ring = building.rings[0];
      if (!ring || ring.length < 3) continue;
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
        if (yi > n !== yj > n && e < ((xj - xi) * (n - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }

  private frameCampus(): void {
    if (!this.camera || !this.controls) return;
    const box = new THREE.Box3();
    for (const p of this.bundle?.campus.ring ?? []) {
      const z = sampleTerrainZ(this.bundle!.terrain, p[0], p[1]);
      box.expandByPoint(this.toScene(p[0], p[1], z));
    }
    const center = box.getCenter(new THREE.Vector3());
    const size = Math.max(box.getSize(new THREE.Vector3()).length(), 120);
    this.camera.position.set(center.x + size * 0.22, center.y + size * 0.28, center.z + size * 0.26);
    this.controls.target.copy(center);
    this.controls.update();
  }

  private toScene(e: number, n: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(e - this.origin.e, z - this.origin.z, -(n - this.origin.n));
  }

  private buildTerrain(bundle: CampusBundle): void {
    const t = bundle.terrain;
    const positions: number[] = [];
    const colors: number[] = [];
    const color = new THREE.Color();
    const span = Math.max(1, t.maxZ - t.minZ);
    for (let r = 0; r < t.rows - 1; r++) {
      for (let c = 0; c < t.cols - 1; c++) {
        const corners = [
          [c, r],
          [c + 1, r],
          [c, r + 1],
          [c + 1, r],
          [c + 1, r + 1],
          [c, r + 1],
        ];
        for (const [cc, rr] of corners) {
          const e = t.originE + cc * t.cell;
          const n = t.originN + rr * t.cell;
          const z = t.z[rr * t.cols + cc];
          const p = this.toScene(e, n, z);
          positions.push(p.x, p.y, p.z);
          const u = (z - t.minZ) / span;
          color.setRGB(0.72 + u * 0.06, 0.69 + u * 0.05, 0.62 + u * 0.04);
          colors.push(color.r, color.g, color.b);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.userData.terrain = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
  }

  private buildBoundary(bundle: CampusBundle): void {
    const pts = bundle.campus.ring.map((p) => {
      const z = sampleTerrainZ(bundle.terrain, p[0], p[1]) + 0.4;
      return this.toScene(p[0], p[1], z);
    });
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    this.root.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x0f6e56 })));
  }

  private buildAreas(bundle: CampusBundle): void {
    for (const area of bundle.areas) {
      const lift = area.kind === "pitch" || area.kind === "track" || area.kind === "pool" || area.kind === "parking" ? 0.35 : 0.16;
      const mesh = this.polygonMesh(area.rings[0], area.holes ?? [], bundle, areaColor(area), lift, true, area.baseZ);
      if (!mesh) continue;
      mesh.receiveShadow = true;
      mesh.userData.pick = { type: "area", feature: area } satisfies CampusPick;
      this.pickables.push(mesh);
      this.root.add(mesh);
      if (area.kind === "pitch" || area.kind === "track") this.addPitchLines(area, bundle);
      if (area.kind === "pool") this.addWater(area, bundle);
    }
  }

  private addWater(area: CampusArea, bundle: CampusBundle): void {
    const mesh = this.polygonMesh(area.rings[0], [], bundle, 0x1f7fb8, 0.42, true, area.baseZ);
    if (!mesh) return;
    const mat = mesh.material as THREE.MeshLambertMaterial;
    mat.transparent = true;
    mat.opacity = 0.78;
    mat.color.setHex(0x2f8fbf);
    this.root.add(mesh);
  }

  private addPitchLines(area: CampusArea, bundle: CampusBundle): void {
    const ring = area.rings[0];
    if (!ring || ring.length < 4) return;
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    for (const p of ring) {
      minE = Math.min(minE, p[0]);
      maxE = Math.max(maxE, p[0]);
      minN = Math.min(minN, p[1]);
      maxN = Math.max(maxN, p[1]);
    }
    const cx = (minE + maxE) / 2;
    const cy = (minN + maxN) / 2;
    const base = area.baseZ ?? sampleTerrainZ(bundle.terrain, cx, cy);
    const zAt = (_e: number, _n: number) => base + 0.48;
    const line = (pts: [number, number][]) => {
      const v = pts.map(([e, n]) => this.toScene(e, n, zAt(e, n)));
      const geo = new THREE.BufferGeometry().setFromPoints(v);
      this.root.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xf4f7f2 })));
    };
    line([
      [minE, minN],
      [maxE, minN],
      [maxE, maxN],
      [minE, maxN],
      [minE, minN],
    ]);
    if (area.kind === "track") {
      const inset = 3.2;
      line([
        [minE + inset, minN + inset],
        [maxE - inset, minN + inset],
        [maxE - inset, maxN - inset],
        [minE + inset, maxN - inset],
        [minE + inset, minN + inset],
      ]);
      return;
    }
    line([
      [minE, cy],
      [maxE, cy],
    ]);
    const rx = (maxE - minE) * 0.12;
    const ry = (maxN - minN) * 0.12;
    const circle: [number, number][] = [];
    for (let i = 0; i <= 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      circle.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    line(circle);
  }

  private buildPaths(bundle: CampusBundle): void {
    for (const path of bundle.paths) {
      const line = path.rings[0];
      if (!line || line.length < 2) continue;
      const width = pathWidth(path.highway);
      const positions: number[] = [];
      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i];
        const b = line[i + 1];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy) || 1;
        const ox = (-dy / len) * width * 0.5;
        const oy = (dx / len) * width * 0.5;
        const corners = [
          [a[0] + ox, a[1] + oy],
          [a[0] - ox, a[1] - oy],
          [b[0] + ox, b[1] + oy],
          [b[0] - ox, b[1] - oy],
        ];
        const zs = corners.map(([e, n]) => sampleTerrainZ(bundle.terrain, e, n) + 0.12);
        const push = (idx: number) => {
          const p = this.toScene(corners[idx][0], corners[idx][1], zs[idx]);
          positions.push(p.x, p.y, p.z);
        };
        push(0); push(1); push(2);
        push(1); push(3); push(2);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: pathColor(path.highway), side: THREE.DoubleSide }));
      mesh.userData.pick = { type: "path", feature: path } satisfies CampusPick;
      this.pickables.push(mesh);
      this.root.add(mesh);
    }
  }

  private buildBuildings(bundle: CampusBundle): void {
    for (const building of bundle.buildings) {
      const ring = building.rings[0];
      if (!ring || ring.length < 3) continue;
      const base = building.baseZ ?? sampleTerrainZ(bundle.terrain, building.centroid[0], building.centroid[1]);
      const shape = new THREE.Shape();
      ring.forEach((p, i) => {
        const x = p[0] - this.origin.e;
        const y = p[1] - this.origin.n;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      });
      for (const hole of building.holes ?? []) {
        const path = new THREE.Path();
        hole.forEach((p, i) => {
          const x = p[0] - this.origin.e;
          const y = p[1] - this.origin.n;
          if (i === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
        });
        shape.holes.push(path);
      }
      const geo = new THREE.ExtrudeGeometry(shape, { depth: building.heightM, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      const facade = facadeColor(building);
      const mat = new THREE.MeshLambertMaterial({ color: facade });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = base - this.origin.z;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.buildingId = building.id;
      mesh.userData.pick = { type: "building", feature: building } satisfies CampusPick;
      this.pickables.push(mesh);
      this.root.add(mesh);

      const roof = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshLambertMaterial({ color: roofColor(building), side: THREE.DoubleSide }),
      );
      roof.rotateX(-Math.PI / 2);
      roof.position.y = base - this.origin.z + building.heightM + 0.05;
      roof.castShadow = true;
      roof.userData.buildingId = building.id;
      roof.userData.pick = mesh.userData.pick;
      this.pickables.push(roof);
      this.root.add(roof);

      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "campus-pin" + (building.labelKind === "unnamed" ? " unnamed" : "");
      if (building.tags.tourism === "museum") pin.classList.add("museum");
      if (building.tags.amenity === "library" || /biblioteca/i.test(building.label)) pin.classList.add("library");
      pin.textContent = buildingDisplayName(building);
      pin.title = buildingDisplayName(building);
      pin.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.setSelected(building.id);
        this.onPick?.({ type: "building", feature: building });
      });
      const label = new CSS2DObject(pin);
      const top = this.toScene(building.centroid[0], building.centroid[1], base + building.heightM + 2.2);
      label.position.copy(top);
      this.root.add(label);
      this.labels.push({ obj: label, building, el: pin });
    }
  }

  private buildPhotos(): void {
    this.pickables = this.pickables.filter((obj) => !obj.userData.pickPhoto);
    this.root.remove(this.photoGroup);
    this.photoGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
    });
    this.photoGroup = new THREE.Group();
    this.photoGroup.visible = this.photoLayer;
    if (!this.bundle || !this.photos.length) {
      this.root.add(this.photoGroup);
      return;
    }
    const bodyGeo = new THREE.SphereGeometry(0.28, 8, 6);
    const coneGeo = new THREE.ConeGeometry(0.18, 0.9, 8);
    const bodyMat = new THREE.MeshLambertMaterial({ color: 0x1d4e89 });
    const coneMat = new THREE.MeshLambertMaterial({ color: 0xf4d35e });
    const bodies = new THREE.InstancedMesh(bodyGeo, bodyMat, this.photos.length);
    const cones = new THREE.InstancedMesh(coneGeo, coneMat, this.photos.length);
    const dummy = new THREE.Object3D();
    this.photos.forEach((photo, i) => {
      const [e, n] = photoUtm(photo);
      const z = sampleTerrainZ(this.bundle!.terrain, e, n) + 1.55;
      dummy.position.copy(this.toScene(e, n, z));
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      bodies.setMatrixAt(i, dummy.matrix);
      const yaw = compassToYaw(photo.compass_angle ?? 0);
      dummy.position.copy(this.toScene(e + Math.sin((photo.compass_angle ?? 0) * Math.PI / 180) * 1.3, n + Math.cos((photo.compass_angle ?? 0) * Math.PI / 180) * 1.3, z));
      dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)));
      dummy.updateMatrix();
      cones.setMatrixAt(i, dummy.matrix);
    });
    bodies.userData.photos = this.photos;
    cones.userData.photos = this.photos;
    bodies.userData.pickPhoto = true;
    cones.userData.pickPhoto = true;
    this.pickables.push(bodies, cones);
    this.photoGroup.add(bodies, cones);
    this.root.add(this.photoGroup);
  }

  private buildTrees(bundle: CampusBundle): void {
    if (!bundle.trees.length) return;
    const trunk = new THREE.CylinderGeometry(0.18, 0.24, 2.2, 6);
    const crown = new THREE.SphereGeometry(1.5, 8, 6);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2b });
    const crownMat = new THREE.MeshLambertMaterial({ color: 0x2f7a3a });
    const trunks = new THREE.InstancedMesh(trunk, trunkMat, bundle.trees.length);
    const crowns = new THREE.InstancedMesh(crown, crownMat, bundle.trees.length);
    const dummy = new THREE.Object3D();
    bundle.trees.forEach((tree, i) => {
      const z = sampleTerrainZ(bundle.terrain, tree.x, tree.y);
      dummy.position.copy(this.toScene(tree.x, tree.y, z + 1.1));
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      dummy.position.copy(this.toScene(tree.x, tree.y, z + 3.1));
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
    });
    trunks.userData.trees = bundle.trees;
    crowns.userData.trees = bundle.trees;
    this.pickables.push(trunks, crowns);
    this.root.add(trunks, crowns);
  }

  private polygonMesh(
    ring: number[][],
    holes: number[][][],
    bundle: CampusBundle,
    color: number,
    lift: number,
    flat: boolean,
    baseZ?: number,
  ): THREE.Mesh | null {
    if (!ring || ring.length < 3) return null;
    const shape = new THREE.Shape();
    ring.forEach((p, i) => {
      const x = p[0] - this.origin.e;
      const y = p[1] - this.origin.n;
      if (i === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
    for (const hole of holes) {
      const path = new THREE.Path();
      hole.forEach((p, i) => {
        const x = p[0] - this.origin.e;
        const y = p[1] - this.origin.n;
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      });
      shape.holes.push(path);
    }
    const geo = new THREE.ShapeGeometry(shape);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }));
    mesh.rotation.x = -Math.PI / 2;
    const c = ringCentroid(ring);
    const z = (baseZ ?? sampleTerrainZ(bundle.terrain, c[0], c[1])) + lift;
    mesh.position.y = z - this.origin.z;
    return mesh;
  }

  private indexPaths(bundle: CampusBundle): void {
    this.pathIndex = [];
    for (const path of bundle.paths) {
      for (const p of path.rings[0] ?? []) this.pathIndex.push({ x: p[0], y: p[1] });
    }
  }

  private bindInput(canvas: HTMLCanvasElement): void {
    canvas.addEventListener("pointerdown", (ev) => {
      this.pointerDown = { x: ev.clientX, y: ev.clientY };
      if (this.mode === "walk" || this.mode === "cycle") {
        this.looking = true;
        this.lastLook = { x: ev.clientX, y: ev.clientY };
      }
    });
    canvas.addEventListener("pointermove", (ev) => {
      if (!this.looking || (this.mode !== "walk" && this.mode !== "cycle")) return;
      const dx = ev.clientX - this.lastLook.x;
      const dy = ev.clientY - this.lastLook.y;
      this.lastLook = { x: ev.clientX, y: ev.clientY };
      this.yaw -= dx * 0.005;
      this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - dy * 0.004));
    });
    canvas.addEventListener("pointerup", (ev) => {
      this.looking = false;
      if (!this.pointerDown) return;
      const dist = Math.hypot(ev.clientX - this.pointerDown.x, ev.clientY - this.pointerDown.y);
      this.pointerDown = null;
      if (dist > 6) return;
      this.pick(ev);
    });
    window.addEventListener("keydown", (ev) => {
      if (!this.running) return;
      this.keys.add(ev.key.toLowerCase());
    });
    window.addEventListener("keyup", (ev) => this.keys.delete(ev.key.toLowerCase()));
  }

  private pick(ev: PointerEvent): void {
    if (!this.renderer || !this.camera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    const hit = hits.find((h) => h.object.userData.pick || h.object.userData.trees || (this.photoLayer && h.object.userData.pickPhoto));
    if (!hit) {
      this.onPick?.(null);
      return;
    }
    if (hit.object.userData.pickPhoto && hit.instanceId != null) {
      const photo = hit.object.userData.photos[hit.instanceId] as CampusPhoto | undefined;
      if (photo) {
        this.selectedPhotoId = photo.id;
        this.onPhoto?.(photo);
      }
      return;
    }
    if (hit.object.userData.trees && hit.instanceId != null) {
      const tree = hit.object.userData.trees[hit.instanceId];
      this.onPick?.(tree ? { type: "tree", feature: tree } : null);
      return;
    }
    const pick = hit.object.userData.pick as CampusPick | undefined;
    if (pick?.type === "building") this.setSelected(pick.feature.id);
    this.onPick?.(pick ?? null);
  }

  private ensureHud(): void {
    if (this.hud) return;
    const hud = document.createElement("div");
    hud.id = "campus-hud";
    hud.className = "campus-hud";
    hud.hidden = true;
    hud.innerHTML = `
      <div class="campus-modes" role="toolbar">
        <button type="button" data-campus-mode="orbit"></button>
        <button type="button" data-campus-mode="top"></button>
        <button type="button" data-campus-mode="walk"></button>
        <button type="button" data-campus-mode="cycle"></button>
        <button type="button" data-campus-vr></button>
        <button type="button" data-campus-immersive></button>
        <button type="button" data-campus-drawer></button>
        <button type="button" data-campus-photos></button>
        <button type="button" data-campus-photo-near hidden></button>
      </div>
      <canvas class="campus-mini" width="160" height="160" aria-hidden="true"></canvas>
      <div class="campus-joy" hidden>
        <div class="campus-joy-knob"></div>
      </div>
      <p class="campus-attrib"></p>
    `;
    this.host.appendChild(hud);
    this.hud = hud;
    this.mini = hud.querySelector("canvas");
    hud.querySelectorAll<HTMLButtonElement>("[data-campus-mode]").forEach((btn) => {
      btn.addEventListener("click", () => this.setMode(btn.dataset.campusMode as CampusNavMode));
    });
    hud.querySelector("[data-campus-immersive]")?.addEventListener("click", () => {
      document.getElementById("app")?.classList.toggle("campus-immersive");
      this.resize();
      this.syncHud();
    });
    hud.querySelector("[data-campus-drawer]")?.addEventListener("click", () => {
      document.getElementById("campus-drawer")?.classList.toggle("open");
    });
    hud.querySelector("[data-campus-photos]")?.addEventListener("click", () => {
      this.setPhotoLayer(!this.photoLayer);
    });
    hud.querySelector("[data-campus-photo-near]")?.addEventListener("click", () => {
      const photo = this.nearestPhoto();
      if (photo) {
        this.selectedPhotoId = photo.id;
        this.onPhoto?.(photo);
      }
    });
    const vrBtn = hud.querySelector<HTMLButtonElement>("[data-campus-vr]");
    vrBtn?.addEventListener("click", async () => {
      if (!this.renderer) return;
      const xr = navigator.xr;
      if (!xr) return;
      const ok = await xr.isSessionSupported("immersive-vr").catch(() => false);
      if (!ok) return;
      const session = await xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor"] });
      await this.renderer.xr.setSession(session);
    });
    this.bindJoystick(hud.querySelector(".campus-joy"));
    this.syncHud();
    void this.refreshVrButton();
  }

  private async refreshVrButton(): Promise<void> {
    const btn = this.hud?.querySelector<HTMLButtonElement>("[data-campus-vr]");
    if (!btn) return;
    const xr = navigator.xr;
    const ok = xr ? await xr.isSessionSupported("immersive-vr").catch(() => false) : false;
    btn.hidden = !ok;
    if (ok && this.renderer && !this.vrBound) {
      // Keep the standard button available for headset browsers as well.
      const official = VRButton.createButton(this.renderer);
      official.classList.add("campus-vr-official");
      official.hidden = true;
      this.host.appendChild(official);
      this.vrBound = true;
    }
  }

  syncHud(): void {
    if (!this.hud) return;
    const labels: Record<CampusNavMode, string> = {
      orbit: this.hud.dataset.orbit || "Orbit",
      top: this.hud.dataset.top || "Top",
      walk: this.hud.dataset.walk || "Walk",
      cycle: this.hud.dataset.cycle || "Cycle",
    };
    this.hud.querySelectorAll<HTMLButtonElement>("[data-campus-mode]").forEach((btn) => {
      const mode = btn.dataset.campusMode as CampusNavMode;
      btn.textContent = labels[mode];
      btn.classList.toggle("active", mode === this.mode);
    });
    const vr = this.hud.querySelector<HTMLButtonElement>("[data-campus-vr]");
    if (vr) vr.textContent = this.hud.dataset.vr || "VR";
    const immersive = this.hud.querySelector<HTMLButtonElement>("[data-campus-immersive]");
    if (immersive) immersive.textContent = this.hud.dataset.immersive || "Full screen";
    const drawer = this.hud.querySelector<HTMLButtonElement>("[data-campus-drawer]");
    if (drawer) drawer.textContent = this.hud.dataset.drawer || "Buildings";
    const photos = this.hud.querySelector<HTMLButtonElement>("[data-campus-photos]");
    if (photos) {
      photos.textContent = this.hud.dataset.photos || "Mapillary";
      photos.classList.toggle("active", this.photoLayer);
    }
    const near = this.hud.querySelector<HTMLButtonElement>("[data-campus-photo-near]");
    if (near) {
      near.textContent = this.hud.dataset.photoNear || "Nearest photo";
      near.hidden = !(this.mode === "walk" || this.mode === "cycle") || !this.photoLayer;
    }
    const attrib = this.hud.querySelector(".campus-attrib");
    if (attrib) attrib.textContent = this.hud.dataset.attrib || "";
    const joy = this.hud.querySelector<HTMLElement>(".campus-joy");
    if (joy) joy.hidden = !(this.mode === "walk" || this.mode === "cycle") || !window.matchMedia("(pointer: coarse)").matches;
  }

  setHudText(text: { orbit: string; top: string; walk: string; cycle: string; vr: string; attrib: string; immersive?: string; drawer?: string; photos?: string; photoNear?: string }): void {
    if (!this.hud) this.ensureHud();
    if (!this.hud) return;
    this.hud.dataset.orbit = text.orbit;
    this.hud.dataset.top = text.top;
    this.hud.dataset.walk = text.walk;
    this.hud.dataset.cycle = text.cycle;
    this.hud.dataset.vr = text.vr;
    this.hud.dataset.attrib = text.attrib;
    if (text.immersive) this.hud.dataset.immersive = text.immersive;
    if (text.drawer) this.hud.dataset.drawer = text.drawer;
    if (text.photos) this.hud.dataset.photos = text.photos;
    if (text.photoNear) this.hud.dataset.photoNear = text.photoNear;
    this.syncHud();
  }

  private bindJoystick(el: Element | null): void {
    if (!el) return;
    const knob = el.querySelector<HTMLElement>(".campus-joy-knob");
    const setFrom = (ev: PointerEvent) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      const y = ((ev.clientY - rect.top) / rect.height) * 2 - 1;
      const len = Math.hypot(x, y) || 1;
      const scale = Math.min(1, len);
      this.joy = { x: (x / len) * scale, y: (y / len) * scale };
      if (knob) {
        knob.style.transform = `translate(${this.joy.x * 28}px, ${this.joy.y * 28}px)`;
      }
    };
    el.addEventListener("pointerdown", (ev) => {
      (el as HTMLElement).setPointerCapture((ev as PointerEvent).pointerId);
      setFrom(ev as PointerEvent);
    });
    el.addEventListener("pointermove", (ev) => {
      if ((ev as PointerEvent).buttons) setFrom(ev as PointerEvent);
    });
    const clear = () => {
      this.joy = { x: 0, y: 0 };
      if (knob) knob.style.transform = "translate(0, 0)";
    };
    el.addEventListener("pointerup", clear);
    el.addEventListener("pointercancel", clear);
  }

  private start(): void {
    if (this.running || !this.renderer || !this.camera) return;
    this.running = true;
    this.clock.start();
    const tick = () => {
      if (!this.running || !this.renderer || !this.camera) return;
      const dt = Math.min(0.05, this.clock.getDelta());
      if (this.mode === "walk" || this.mode === "cycle") this.stepWalk(dt);
      else this.controls?.update();
      this.updateLabelVisibility();
      this.updatePhotoVisibility();
      this.drawMini();
      this.renderer.render(this.scene, this.camera);
      this.labelRenderer?.render(this.scene, this.camera);
      this.frame = requestAnimationFrame(tick);
    };
    tick();
  }

  private stepWalk(dt: number): void {
    if (!this.camera || !this.bundle) return;
    const speed = this.mode === "cycle" ? 8.5 : 3.2;
    let forward = 0;
    let strafe = 0;
    if (this.keys.has("w") || this.keys.has("arrowup")) forward += 1;
    if (this.keys.has("s") || this.keys.has("arrowdown")) forward -= 1;
    if (this.keys.has("a") || this.keys.has("arrowleft")) strafe -= 1;
    if (this.keys.has("d") || this.keys.has("arrowright")) strafe += 1;
    forward += -this.joy.y;
    strafe += this.joy.x;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    let dx = (sin * forward + cos * strafe) * speed * dt;
    let dz = (cos * forward - sin * strafe) * speed * dt;
    let e = this.eye.x + this.origin.e + dx;
    let n = this.origin.n - (this.eye.z + dz);
    if (this.mode === "cycle") {
      const snap = this.nearestPath(e, n);
      if (snap && snap.d < 14) {
        e = e * 0.35 + snap.x * 0.65;
        n = n * 0.35 + snap.y * 0.65;
      }
    }
    const eyeH = this.mode === "cycle" ? 1.55 : 1.7;
    const z = Math.max(
      sampleTerrainZ(this.bundle.terrain, e, n),
      sampleTerrainZ(this.bundle.terrain, e + 3, n),
      sampleTerrainZ(this.bundle.terrain, e - 3, n),
      sampleTerrainZ(this.bundle.terrain, e, n + 3),
      sampleTerrainZ(this.bundle.terrain, e, n - 3),
    ) + eyeH;
    this.eye.copy(this.toScene(e, n, z));
    this.applyLook();
  }

  private nearestPath(e: number, n: number): { x: number; y: number; d: number } | null {
    let best: { x: number; y: number; d: number } | null = null;
    for (const p of this.pathIndex) {
      const d = Math.hypot(p.x - e, p.y - n);
      if (!best || d < best.d) best = { x: p.x, y: p.y, d };
    }
    return best;
  }

  private applyLook(): void {
    if (!this.camera) return;
    this.camera.position.copy(this.eye);
    const look = new THREE.Vector3(
      this.eye.x + Math.sin(this.yaw) * Math.cos(this.pitch),
      this.eye.y + Math.sin(this.pitch),
      this.eye.z + Math.cos(this.yaw) * Math.cos(this.pitch),
    );
    this.camera.lookAt(look);
  }

  private updatePhotoVisibility(): void {
    if (!this.photoLayer) {
      this.photoGroup.visible = false;
      return;
    }
    if (this.mode !== "walk" && this.mode !== "cycle") {
      this.photoGroup.visible = true;
      return;
    }
    const e = this.eye.x + this.origin.e;
    const n = this.origin.n - this.eye.z;
    const close = this.photos.some((photo) => {
      const [pe, pn] = photoUtm(photo);
      return Math.hypot(pe - e, pn - n) < 8;
    });
    this.photoGroup.visible = !close;
  }

  private updateLabelVisibility(): void {
    if (!this.camera) return;
    const cam = this.camera.position;
    const ranked = this.labels
      .map((item) => ({ item, d: item.obj.position.distanceTo(cam) }))
      .sort((a, b) => a.d - b.d);
    const maxShow = this.mode === "walk" || this.mode === "cycle" ? 14 : 42;
    const maxDist = this.mode === "walk" || this.mode === "cycle" ? 160 : 1400;
    const placed: { x: number; y: number }[] = [];
    const width = this.host.clientWidth || 1;
    const height = this.host.clientHeight || 1;
    ranked.forEach((row, i) => {
      const selected = row.item.building.id === this.selectedId;
      const landmark = row.item.building.tags.tourism === "museum" || row.item.building.tags.amenity === "library" || /biblioteca/i.test(row.item.building.label);
      let show = selected || landmark || (row.d < maxDist && i < maxShow);
      if (show && this.camera) {
        const projected = row.item.obj.position.clone().project(this.camera);
        const sx = (projected.x * 0.5 + 0.5) * width;
        const sy = (-projected.y * 0.5 + 0.5) * height;
        if (!selected && !landmark && placed.some((p) => Math.hypot(p.x - sx, p.y - sy) < 78)) show = false;
        if (show) placed.push({ x: sx, y: sy });
      }
      row.item.el.hidden = !show;
      row.item.el.style.display = show ? "" : "none";
      row.item.obj.visible = show;
    });
  }

  private drawMini(): void {
    if (!this.mini || !this.bundle || !this.camera) return;
    const ctx = this.mini.getContext("2d");
    if (!ctx) return;
    const ring = this.bundle.campus.ring;
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    for (const p of ring) {
      minE = Math.min(minE, p[0]);
      maxE = Math.max(maxE, p[0]);
      minN = Math.min(minN, p[1]);
      maxN = Math.max(maxN, p[1]);
    }
    const pad = 8;
    const w = this.mini.width;
    const h = this.mini.height;
    const sx = (w - pad * 2) / Math.max(1, maxE - minE);
    const sy = (h - pad * 2) / Math.max(1, maxN - minN);
    const s = Math.min(sx, sy);
    const X = (e: number) => pad + (e - minE) * s;
    const Y = (n: number) => h - pad - (n - minN) * s;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(244,241,234,0.92)";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#0f6e56";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ring.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1]))));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#c4b49a";
    for (const b of this.bundle.buildings) {
      const r = b.rings[0];
      if (!r) continue;
      ctx.beginPath();
      r.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1]))));
      ctx.closePath();
      ctx.fill();
    }
    const e = this.camera.position.x + this.origin.e;
    const n = this.origin.n - this.camera.position.z;
    if (this.photoLayer) {
      ctx.fillStyle = "#1d4e89";
      ctx.strokeStyle = "#c4a15a";
      for (const photo of this.photos) {
        const [pe, pn] = photoUtm(photo);
        const x = X(pe);
        const y = Y(pn);
        ctx.beginPath();
        ctx.arc(x, y, 1.6, 0, Math.PI * 2);
        ctx.fill();
        const ang = ((photo.compass_angle ?? 0) * Math.PI) / 180;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.sin(ang) * 5, y - Math.cos(ang) * 5);
        ctx.stroke();
      }
    }
    ctx.fillStyle = "#9c3b2e";
    ctx.beginPath();
    ctx.arc(X(e), Y(n), 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  private stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  private clearRoot(): void {
    this.labels = [];
    this.pickables = [];
    while (this.root.children.length) {
      const child = this.root.children.pop();
      if (!child) break;
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
        if (obj instanceof CSS2DObject) obj.element.remove();
      });
    }
  }
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function compassToYaw(deg: number): number {
  const rad = (deg * Math.PI) / 180;
  return Math.atan2(Math.sin(rad), -Math.cos(rad));
}

function yawToCompass(yaw: number): number {
  const east = Math.sin(yaw);
  const north = -Math.cos(yaw);
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

function skyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0, "#6ea4cc");
  gradient.addColorStop(0.55, "#b9d4e8");
  gradient.addColorStop(1, "#e7eef2");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 16, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function ringCentroid(ring: number[][]): [number, number] {
  let e = 0;
  let n = 0;
  for (const p of ring) {
    e += p[0];
    n += p[1];
  }
  return [e / ring.length, n / ring.length];
}

function facadeColor(building: CampusBuilding): number {
  if (building.tags.tourism === "museum") return 0xc4a574;
  if (building.tags.amenity === "place_of_worship") return 0xd9c7a8;
  if (building.tags.building === "university" || building.tags.building === "school") return 0xd7c4a3;
  return 0xcbb89a;
}

function roofColor(building: CampusBuilding): number {
  if (building.tags.tourism === "museum") return 0x8d5a3c;
  return 0x8f877c;
}

function areaColor(area: CampusArea): number {
  if (area.kind === "pool") return 0xd7e4ea;
  if (area.kind === "pitch") {
    if (area.tags.surface === "grass") return 0x2f9a45;
    if (area.tags.surface === "asphalt") return 0x3f6f8a;
    if (area.tags.surface === "concrete") return 0xc4a15a;
    return 0x3d8f4e;
  }
  if (area.kind === "track") return 0xc4512c;
  if (area.kind === "parking") return 0x4e5558;
  if (area.kind === "green") return 0x4f9a4a;
  if (area.kind === "water") return 0x3d86b0;
  return 0x7aa36a;
}

function pathColor(highway: string): number {
  if (highway === "steps") return 0xb7aa96;
  if (highway === "footway" || highway === "path") return 0xcfc3ae;
  if (highway === "service") return 0x8d8a84;
  return 0x6f736e;
}

function pathWidth(highway: string): number {
  if (highway === "footway" || highway === "path" || highway === "steps") return 2.2;
  if (highway === "service") return 4.5;
  return 6.5;
}

export function campusAreaTitle(area: CampusArea): string {
  return areaDisplayName(area);
}
