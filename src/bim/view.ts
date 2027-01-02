import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { hypsometric } from "../format";
import type { ChannelResult } from "../channel/engine";
import type { PipeResult } from "../site/engine";
import type { ContourLine, Entity, TinResult } from "../types";
import type { IfcCatalog, IfcMesh } from "./engine";
import { colorForLevel, rampColor, valueAt, type AlertLevel, type TwinSensor } from "./twin";

export interface BimSceneInput {
  tin: TinResult;
  contours: ContourLine[];
  entities: Entity[];
  exaggeration: number;
  catalog: IfcCatalog | null;
  meshes: Map<number, IfcMesh>;
  hidden: Set<number>;
  isolated: Set<number> | null;
  selectedId: number | null;
  corridor?: { points: { x: number; y: number; z: number }[]; triangles: [number, number, number][] } | null;
  pipes?: PipeResult | null;
  structures?: { x: number; y: number; invert: number; diameter: number }[];
  channel?: ChannelResult | null;
  cloud?: { x: number; y: number; z: number }[] | null;
  sensors: TwinSensor[];
  timeIndex: number;
  colorBySensor: boolean;
  section: number | null;
  georefManual: { eastings: number; northings: number; height: number; rotationDeg: number; scale: number } | null;
}

export class BimView {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private root = new THREE.Group();
  private bimGroup = new THREE.Group();
  private frame = 0;
  private running = false;
  private ready = false;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private origin = { x: 0, y: 0, z: 0 };
  private exaggeration = 1;
  onPick: ((id: number | null) => void) | null = null;
  onMeasure: ((text: string) => void) | null = null;
  measureMode = false;
  private measurePts: THREE.Vector3[] = [];
  private measureLine: THREE.Line | null = null;

  constructor(private host: HTMLElement) {}

  private ensure(): boolean {
    if (this.ready && this.renderer && this.camera && this.controls) return true;
    try {
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor("#cfdcd4", 1);
      renderer.localClippingEnabled = true;
      this.host.appendChild(renderer.domElement);
      const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 400000);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.touches.ONE = THREE.TOUCH.ROTATE;
      controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
      renderer.domElement.style.touchAction = "none";
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.78));
      const sun = new THREE.DirectionalLight(0xfff4dd, 0.85);
      sun.position.set(0.5, 1.1, 0.35);
      this.scene.add(sun);
      const fill = new THREE.DirectionalLight(0x9ec4d4, 0.28);
      fill.position.set(-0.6, 0.4, -0.5);
      this.scene.add(fill);
      this.scene.add(this.root);
      this.renderer = renderer;
      this.camera = camera;
      this.controls = controls;
      renderer.domElement.addEventListener("pointerdown", (ev) => this.pick(ev));
      this.ready = true;
      return true;
    } catch {
      return false;
    }
  }

  setVisible(on: boolean): void {
    this.host.hidden = !on;
    if (on) {
      if (!this.ensure()) return;
      this.resize();
      this.start();
    } else this.stop();
  }

  resize(): void {
    if (!this.renderer || !this.camera) return;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  show(input: BimSceneInput): void {
    if (!this.ensure() || !this.camera || !this.controls) return;
    this.exaggeration = input.exaggeration;
    while (this.root.children.length) {
      const child = this.root.children.pop();
      if (child) this.dispose(child);
    }
    this.bimGroup = new THREE.Group();
    const tin = input.tin;
    if (!tin.points.length) return;
    let cx = 0, cy = 0, cz = 0;
    for (const p of tin.points) {
      cx += p.x; cy += p.y; cz += p.z;
    }
    cx /= tin.points.length; cy /= tin.points.length; cz /= tin.points.length;
    this.origin = { x: cx, y: cy, z: cz };
    const span = Math.max(1e-6, tin.maxZ - tin.minZ);
    const positions: number[] = [];
    const colors: number[] = [];
    const color = new THREE.Color();
    for (const [ia, ib, ic] of tin.triangles) {
      for (const idx of [ia, ib, ic]) {
        const p = tin.points[idx];
        positions.push(p.x - cx, (p.z - cz) * input.exaggeration, -(p.y - cy));
        color.set(hypsometric((p.z - tin.minZ) / span));
        colors.push(color.r, color.g, color.b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    this.root.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));

    if (input.cloud?.length) {
      const cpos: number[] = [];
      for (const p of input.cloud) cpos.push(p.x - cx, (p.z - cz) * input.exaggeration + 0.2, -(p.y - cy));
      const pg = new THREE.BufferGeometry();
      pg.setAttribute("position", new THREE.Float32BufferAttribute(cpos, 3));
      this.root.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 1.6, color: 0x3d4f48 })));
    }

    const overlayBox = new THREE.Box3();
    if (input.corridor?.points.length) {
      const cpos: number[] = [];
      for (const [ia, ib, ic] of input.corridor.triangles) {
        for (const idx of [ia, ib, ic]) {
          const p = input.corridor.points[idx];
          if (!p) continue;
          const z = Math.max(p.z, sampleTinZ(tin, p.x, p.y) ?? p.z);
          cpos.push(p.x - cx, (z - cz) * input.exaggeration + 0.45, -(p.y - cy));
        }
      }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.Float32BufferAttribute(cpos, 3));
      cg.computeVertexNormals();
      const corridor = new THREE.Mesh(
        cg,
        new THREE.MeshLambertMaterial({ color: 0xd9a441, side: THREE.DoubleSide, depthTest: false }),
      );
      corridor.renderOrder = 8;
      this.root.add(corridor);
      overlayBox.expandByObject(corridor);
    }

    if (input.channel) {
      const axis = channelOverlayPoints(input.channel, tin);
      if (axis.length >= 2) {
        const channel = overlayTube(axis, cx, cy, cz, input.exaggeration, 0.85, 0x0b6ea8, 1.1);
        const water = overlayTube(
          axis.map((p) => ({ ...p, z: p.z + 0.35 })),
          cx,
          cy,
          cz,
          input.exaggeration,
          0.45,
          0x3aa0d8,
          1.45,
        );
        this.root.add(channel);
        this.root.add(water);
        overlayBox.expandByObject(channel);
        overlayBox.expandByObject(water);
      }
    }

    if (input.pipes && input.structures) {
      for (const pipe of input.pipes.pipes) {
        const a = input.structures.find((s) => (s as { id?: string }).id === pipe.from) ?? input.structures[0];
        const b = input.structures.find((s) => (s as { id?: string }).id === pipe.to) ?? input.structures[1];
        if (!a || !b) continue;
        const za = Math.max(a.invert, sampleTinZ(tin, a.x, a.y) ?? a.invert) + 0.35;
        const zb = Math.max(b.invert, sampleTinZ(tin, b.x, b.y) ?? b.invert) + 0.35;
        const curve = new THREE.LineCurve3(
          new THREE.Vector3(a.x - cx, (za - cz) * input.exaggeration, -(a.y - cy)),
          new THREE.Vector3(b.x - cx, (zb - cz) * input.exaggeration, -(b.y - cy)),
        );
        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 1, Math.max(0.22, pipe.dn / 1600), 8, false),
          new THREE.MeshLambertMaterial({ color: 0x1d4e89, depthTest: false }),
        );
        tube.renderOrder = 9;
        this.root.add(tube);
        overlayBox.expandByObject(tube);
      }
    }

    const clip = input.section == null ? null : [new THREE.Plane(new THREE.Vector3(1, 0, 0), -input.section)];
    if (input.catalog) {
      const sensorByEl = new Map<number, TwinSensor>();
      for (const s of input.sensors) if (s.elementId != null) sensorByEl.set(s.elementId, s);
      for (const el of input.catalog.elements) {
        if (el.spatial && el.class !== "IFCSPACE") continue;
        if (input.hidden.has(el.id)) continue;
        if (input.isolated && input.isolated.size && !input.isolated.has(el.id)) continue;
        const mesh = input.meshes.get(el.id);
        if (!mesh?.indices.length) continue;
        const geoM = new THREE.BufferGeometry();
        const pos: number[] = [];
        for (let i = 0; i < mesh.positions.length; i += 3) {
          const w = this.toWorld(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2], input);
          pos.push(w.x - cx, (w.z - cz) * input.exaggeration, -(w.y - cy));
        }
        geoM.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        geoM.setIndex(mesh.indices);
        geoM.computeVertexNormals();
        let col = classColor(el.class);
        const sensor = sensorByEl.get(el.id);
        if (input.colorBySensor && sensor) {
          const v = valueAt(sensor, input.timeIndex);
          if (v != null) col = rampColor(v, sensor.warn ?? v, sensor.alert ?? v + 1);
        }
        if (input.selectedId === el.id) col = 0xf4d35e;
        const mat = new THREE.MeshLambertMaterial({
          color: col,
          side: THREE.DoubleSide,
          clippingPlanes: clip ?? [],
          transparent: el.class === "IFCWINDOW",
          opacity: el.class === "IFCWINDOW" ? 0.45 : 1,
        });
        const obj = new THREE.Mesh(geoM, mat);
        obj.userData.ifcId = el.id;
        this.bimGroup.add(obj);
      }
    }
    this.root.add(this.bimGroup);

    for (const sensor of input.sensors) {
      const v = valueAt(sensor, input.timeIndex);
      const level = levelOf(sensor, v);
      const sph = new THREE.Mesh(
        new THREE.SphereGeometry(1.4, 16, 12),
        new THREE.MeshLambertMaterial({ color: colorForLevel(level) }),
      );
      sph.position.set(sensor.x - cx, (sensor.z - cz) * input.exaggeration + 2.2, -(sensor.y - cy));
      sph.userData.sensorId = sensor.id;
      this.root.add(sph);
    }

    const focus = this.bimGroup.children.length ? this.bimGroup : this.root;
    const box = new THREE.Box3().setFromObject(focus);
    const center = box.getCenter(new THREE.Vector3());
    // Pull back from the building so the draped channel stays in the default sample camera.
    const size = Math.max(box.getSize(new THREE.Vector3()).length(), 28) * (overlayBox.isEmpty() ? 1 : 1.85);
    this.camera.position.set(center.x + size * 1.05, center.y + size * 0.78, center.z + size * 1.15);
    this.controls.target.copy(center);
    this.controls.update();
  }

  private toWorld(x: number, y: number, z: number, input: BimSceneInput): { x: number; y: number; z: number } {
    const g = input.catalog?.georef;
    if (g?.hasMapConversion) {
      const a = g.xAxisAbscissa ?? 1;
      const o = g.xAxisOrdinate ?? 0;
      const s = g.scale ?? 1;
      const nrm = Math.hypot(a, o) || 1;
      return {
        x: (g.eastings ?? 0) + s * ((a / nrm) * x - (o / nrm) * y),
        y: (g.northings ?? 0) + s * ((o / nrm) * x + (a / nrm) * y),
        z: (g.orthogonalHeight ?? 0) + s * z,
      };
    }
    const m = input.georefManual;
    if (m) {
      const r = (m.rotationDeg * Math.PI) / 180;
      const c = Math.cos(r);
      const s = Math.sin(r);
      return {
        x: m.eastings + m.scale * (c * x - s * y),
        y: m.northings + m.scale * (s * x + c * y),
        z: m.height + m.scale * z,
      };
    }
    return { x: this.origin.x + x, y: this.origin.y + y, z: this.origin.z + z };
  }

  private pick(ev: PointerEvent): void {
    if (!this.renderer || !this.camera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.bimGroup.children, false);
    if (this.measureMode && hits[0]) {
      this.measurePts.push(hits[0].point.clone());
      if (this.measurePts.length === 2) {
        const d = this.measurePts[0].distanceTo(this.measurePts[1]);
        this.onMeasure?.(`${d.toFixed(3)} m`);
        if (this.measureLine) this.root.remove(this.measureLine);
        const g = new THREE.BufferGeometry().setFromPoints(this.measurePts);
        this.measureLine = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x9c3b2e }));
        this.root.add(this.measureLine);
        this.measurePts = [];
      }
      return;
    }
    const id = hits[0]?.object.userData.ifcId ?? null;
    this.onPick?.(typeof id === "number" ? id : null);
  }

  private start(): void {
    if (this.running || !this.renderer || !this.camera || !this.controls) return;
    this.running = true;
    const tick = () => {
      if (!this.running || !this.renderer || !this.camera || !this.controls) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.frame = requestAnimationFrame(tick);
    };
    tick();
  }

  private stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  private dispose(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
    });
  }
}

function sampleTinZ(tin: TinResult, x: number, y: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const p of tin.points) {
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p.z;
    }
  }
  return best;
}

function channelOverlayPoints(
  channel: ChannelResult,
  tin: TinResult,
): { x: number; y: number; z: number }[] {
  if (channel.sections.length >= 2) {
    return channel.sections.map((s) => {
      const terrain = sampleTinZ(tin, s.x, s.y);
      const z = Math.max(s.ground, terrain ?? s.ground, s.water, s.invert);
      return { x: s.x, y: s.y, z };
    });
  }
  return channel.channel.axis.map((p, i) => {
    const grade = channel.channel.grade[i]?.z ?? channel.sections[i]?.ground ?? 0;
    const terrain = sampleTinZ(tin, p.x, p.y);
    return { x: p.x, y: p.y, z: Math.max(grade, terrain ?? grade) };
  });
}

function overlayTube(
  pts: { x: number; y: number; z: number }[],
  cx: number,
  cy: number,
  cz: number,
  exaggeration: number,
  radius: number,
  color: number,
  lift: number,
): THREE.Mesh {
  const vectors = pts.map(
    (p) => new THREE.Vector3(p.x - cx, (p.z - cz) * exaggeration + lift, -(p.y - cy)),
  );
  const curve = new THREE.CatmullRomCurve3(vectors);
  const mesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(8, vectors.length * 2), radius, 8, false),
    new THREE.MeshLambertMaterial({ color, depthTest: false }),
  );
  mesh.renderOrder = 12;
  return mesh;
}

function classColor(cls: string): number {
  if (cls.includes("WALL")) return 0xd9c7a4;
  if (cls.includes("SLAB") || cls.includes("ROOF")) return 0xb7b1a6;
  if (cls.includes("WINDOW")) return 0x7fb3d5;
  if (cls.includes("DOOR")) return 0x8d5a3c;
  if (cls.includes("COLUMN") || cls.includes("BEAM")) return 0x9aa39a;
  if (cls.includes("PIPE")) return 0x1d4e89;
  return 0xc4b49a;
}

function levelOf(sensor: TwinSensor, value: number | null): AlertLevel {
  if (value == null) return "invalid";
  if (sensor.rising) {
    if (sensor.alert != null && value >= sensor.alert) return "alert";
    if (sensor.warn != null && value >= sensor.warn) return "warn";
  } else {
    if (sensor.alert != null && value <= sensor.alert) return "alert";
    if (sensor.warn != null && value <= sensor.warn) return "warn";
  }
  return "ok";
}
