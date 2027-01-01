import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { hypsometric } from "./format";
import type { ContourLine, Entity, TinResult } from "./types";
import { t } from "./i18n";

export class TerrainView {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private root = new THREE.Group();
  private frame = 0;
  private running = false;
  private ready = false;
  exaggeration = 6;

  constructor(private host: HTMLElement) {}

  private ensure(): boolean {
    if (this.ready && this.renderer && this.camera && this.controls) return true;
    try {
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor("#dfe8e2", 1);
      this.host.appendChild(renderer.domElement);
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200000);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.enablePan = true;
      controls.touches.ONE = THREE.TOUCH.ROTATE;
      controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
      renderer.domElement.style.touchAction = "none";
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
      const sun = new THREE.DirectionalLight(0xffffff, 0.7);
      sun.position.set(0.4, 1, 0.6);
      this.scene.add(sun);
      this.scene.add(this.root);
      this.renderer = renderer;
      this.camera = camera;
      this.controls = controls;
      this.ready = true;
      return true;
    } catch {
      this.host.innerHTML = `<p class="hint" style="padding:16px">${t("view3d.needGl")}</p>`;
      return false;
    }
  }

  setVisible(on: boolean): void {
    this.host.hidden = !on;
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
  }

  show(
    tin: TinResult,
    contours: ContourLine[],
    entities: Entity[],
    exaggeration: number,
    corridor?: { points: { x: number; y: number; z: number }[]; triangles: [number, number, number][] } | null,
    graded?: {
      mesh: { points: { x: number; y: number; z: number }[]; triangles: [number, number, number][] };
      daylight?: { x: number; y: number }[];
      benches?: { x: number; y: number }[][];
      elevation?: number;
    } | null,
    hydro?: {
      ponds: { water: number; ring: { x: number; y: number }[] }[];
      spillPaths: { points: { x: number; y: number }[] }[];
      fsmPaths?: { points: { x: number; y: number }[] }[];
      depressions: { ring: { x: number; y: number }[] }[];
    } | null,
    cloud?: { x: number; y: number; z: number }[] | null,
  ): void {
    this.exaggeration = exaggeration;
    while (this.root.children.length) {
      const child = this.root.children.pop();
      if (!child) break;
      this.dispose(child);
    }
    if (!tin.points.length) return;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of tin.points) {
      cx += p.x;
      cy += p.y;
      cz += p.z;
    }
    cx /= tin.points.length;
    cy /= tin.points.length;
    cz /= tin.points.length;

    const positions: number[] = [];
    const colors: number[] = [];
    const span = Math.max(1e-6, tin.maxZ - tin.minZ);
    const color = new THREE.Color();
    const daylight = graded?.daylight ?? [];
    for (const [ia, ib, ic] of tin.triangles) {
      const a = tin.points[ia];
      const b = tin.points[ib];
      const c = tin.points[ic];
      if (daylight.length >= 3 && a && b && c) {
        const mx = (a.x + b.x + c.x) / 3;
        const my = (a.y + b.y + c.y) / 3;
        if (insideRing(mx, my, daylight)) continue;
      }
      for (const idx of [ia, ib, ic]) {
        const p = tin.points[idx];
        positions.push(p.x - cx, (p.z - cz) * exaggeration, -(p.y - cy));
        color.set(hypsometric((p.z - tin.minZ) / span));
        colors.push(color.r, color.g, color.b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    );
    this.root.add(mesh);

    const linePos: number[] = [];
    for (const c of contours) {
      for (let i = 0; i < c.points.length - 1; i++) {
        const a = c.points[i];
        const b = c.points[i + 1];
        linePos.push(a.x - cx, (c.elevation - cz) * exaggeration + 0.15, -(a.y - cy));
        linePos.push(b.x - cx, (c.elevation - cz) * exaggeration + 0.15, -(b.y - cy));
      }
    }
    if (linePos.length) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute("position", new THREE.Float32BufferAttribute(linePos, 3));
      this.root.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x6d3f16 })));
    }

    for (const e of entities) {
      if (e.layer !== "EIXO" && e.layer !== "PLATO" && e.kind !== "polygon") continue;
      if (e.pts.length < 2) continue;
      const pts: number[] = [];
      const ring = e.kind === "polygon" ? [...e.pts, e.pts[0]] : e.pts;
      for (const p of ring) {
        const z = sampleZ(tin, p.x, p.y) ?? cz;
        pts.push(p.x - cx, (z - cz) * exaggeration + 0.4, -(p.y - cy));
      }
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      const col = e.layer === "EIXO" ? 0xb86e2a : 0x9c3b2e;
      this.root.add(new THREE.Line(eg, new THREE.LineBasicMaterial({ color: col })));
    }

    if (corridor?.points.length && corridor.triangles.length) {
      const cpos: number[] = [];
      for (const [ia, ib, ic] of corridor.triangles) {
        for (const idx of [ia, ib, ic]) {
          const p = corridor.points[idx];
          if (!p) continue;
          cpos.push(p.x - cx, (p.z - cz) * exaggeration + 0.35, -(p.y - cy));
        }
      }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.Float32BufferAttribute(cpos, 3));
      cg.computeVertexNormals();
      this.root.add(
        new THREE.Mesh(cg, new THREE.MeshLambertMaterial({ color: 0xd9a441, side: THREE.DoubleSide })),
      );
    }

    let gradedMesh: THREE.Mesh | null = null;
    if (graded?.mesh.points.length && graded.mesh.triangles.length) {
      const gpos: number[] = [];
      for (const [ia, ib, ic] of graded.mesh.triangles) {
        for (const idx of [ia, ib, ic]) {
          const p = graded.mesh.points[idx];
          if (!p) continue;
          gpos.push(p.x - cx, (p.z - cz) * exaggeration + 0.45, -(p.y - cy));
        }
      }
      const gg = new THREE.BufferGeometry();
      gg.setAttribute("position", new THREE.Float32BufferAttribute(gpos, 3));
      gg.computeVertexNormals();
      gradedMesh = new THREE.Mesh(gg, new THREE.MeshLambertMaterial({ color: 0xe2c48a, side: THREE.DoubleSide }));
      this.root.add(gradedMesh);
      const benchPos: number[] = [];
      for (const ring of graded.benches ?? []) {
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i];
          const b = ring[i + 1];
          const za = nearestMeshZ(graded.mesh.points, a.x, a.y) ?? graded.elevation ?? cz;
          const zb = nearestMeshZ(graded.mesh.points, b.x, b.y) ?? graded.elevation ?? cz;
          benchPos.push(a.x - cx, (za - cz) * exaggeration + 0.7, -(a.y - cy));
          benchPos.push(b.x - cx, (zb - cz) * exaggeration + 0.7, -(b.y - cy));
        }
      }
      if (benchPos.length) {
        const bg = new THREE.BufferGeometry();
        bg.setAttribute("position", new THREE.Float32BufferAttribute(benchPos, 3));
        this.root.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: 0x6b3f16 })));
      }
    }

    if (cloud?.length) {
      const cpos: number[] = [];
      const ccol: number[] = [];
      const cloudColor = new THREE.Color();
      for (const p of cloud) {
        cpos.push(p.x - cx, (p.z - cz) * exaggeration + 0.2, -(p.y - cy));
        cloudColor.set(hypsometric((p.z - tin.minZ) / span));
        ccol.push(cloudColor.r, cloudColor.g, cloudColor.b);
      }
      const pg = new THREE.BufferGeometry();
      pg.setAttribute("position", new THREE.Float32BufferAttribute(cpos, 3));
      pg.setAttribute("color", new THREE.Float32BufferAttribute(ccol, 3));
      this.root.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 1.8, vertexColors: true, sizeAttenuation: true })));
    }

    if (hydro) {
      for (const pond of hydro.ponds) {
        if (pond.ring.length < 3) continue;
        const shape = new THREE.Shape();
        pond.ring.forEach((p, i) => {
          const x = p.x - cx;
          const y = -(p.y - cy);
          if (i === 0) shape.moveTo(x, y);
          else shape.lineTo(x, y);
        });
        const geoPond = new THREE.ShapeGeometry(shape);
        const meshPond = new THREE.Mesh(
          geoPond,
          new THREE.MeshLambertMaterial({ color: 0x2e78c4, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
        );
        meshPond.rotation.x = -Math.PI / 2;
        meshPond.position.y = (pond.water - cz) * exaggeration + 0.2;
        this.root.add(meshPond);
      }
      const drawRing = (ring: { x: number; y: number }[], color: number, lift: number) => {
        if (ring.length < 2) return;
        const pts: number[] = [];
        const closed = [...ring, ring[0]];
        for (const p of closed) {
          const z = sampleZ(tin, p.x, p.y) ?? cz;
          pts.push(p.x - cx, (z - cz) * exaggeration + lift, -(p.y - cy));
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        this.root.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color })));
      };
      for (const dep of hydro.depressions) drawRing(dep.ring, 0x0f6e56, 0.35);
      for (const path of [...(hydro.fsmPaths ?? []), ...hydro.spillPaths]) {
        if (path.points.length < 2) continue;
        const curvePts: THREE.Vector3[] = [];
        for (const p of path.points) {
          const z = sampleZ(tin, p.x, p.y) ?? cz;
          curvePts.push(new THREE.Vector3(p.x - cx, (z - cz) * exaggeration + 1.4, -(p.y - cy)));
        }
        const curve = new THREE.CatmullRomCurve3(curvePts);
        const tube = new THREE.TubeGeometry(curve, Math.max(8, curvePts.length * 2), 2.4, 6, false);
        this.root.add(new THREE.Mesh(tube, new THREE.MeshLambertMaterial({ color: 0xc0392b })));
      }
    }

    if (!this.camera || !this.controls) return;
    if (gradedMesh) {
      const box = new THREE.Box3().setFromObject(gradedMesh);
      const center = box.getCenter(new THREE.Vector3());
      const size = Math.max(box.getSize(new THREE.Vector3()).length(), 40);
      this.camera.position.set(center.x + size * 0.42, center.y + size * 0.34, center.z + size * 0.62);
      this.controls.target.copy(center);
    } else {
      const box = new THREE.Box3().setFromObject(this.root);
      const size = box.getSize(new THREE.Vector3()).length() || 100;
      this.camera.position.set(size * 0.45, size * 0.38, size * 0.55);
      this.controls.target.set(0, 0, 0);
    }
    this.controls.update();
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

function nearestMeshZ(points: { x: number; y: number; z: number }[], x: number, y: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const p of points) {
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p.z;
    }
  }
  return best;
}

function insideRing(x: number, y: number, ring: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    const hit = a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y || 1e-12) + a.x;
    if (hit) inside = !inside;
  }
  return inside;
}

function sampleZ(tin: TinResult, x: number, y: number): number | null {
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
