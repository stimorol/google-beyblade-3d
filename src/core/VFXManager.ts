import * as THREE from 'three';
import type { ArenaConfig } from '../types';
import { getBowlHeight } from '../data/arenas';
import type { BurstPiece } from './TopFactory';

interface PooledSpark {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
}

interface PooledShockwave {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface RibbonTrail {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshBasicMaterial;
  history: Array<{ x: number; y: number; z: number }>;
  maxPoints: number;
  width: number;
}

const MAX_SPARKS = 320;
const MAX_SHOCKWAVES = 16;

export class VFXManager {
  private scene: THREE.Scene;

  // Object-pooled directional metallic spark streaks (InstancedMesh -> 1 draw call!)
  private sparkMesh: THREE.InstancedMesh;
  private sparks: PooledSpark[] = [];
  private sparkCursor = 0;
  private dummy = new THREE.Object3D();
  private upVec = new THREE.Vector3(0, 1, 0);
  private velVec = new THREE.Vector3();

  // Object-pooled shockwave rings
  private shockwaves: PooledShockwave[] = [];

  // Per-player glowing motion ribbons
  private trails: Record<1 | 2, RibbonTrail>;

  // Active 4-piece burst debris pieces
  private burstPieces: BurstPiece[] = [];
  private disposedBurstGroups: Array<() => void> = [];

  // Time scale: hit-stop & cinematic slow-mo
  private hitStopTimer = 0;
  private slowMoTimer = 0;
  private slowMoScale = 1.0;

  // Decoupled damped spring camera shake
  private shakeIntensity = 0;
  private shakeOffset = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // 1. Directional molten-spark InstancedMesh
    const sparkGeo = new THREE.BoxGeometry(0.09, 1.0, 0.09);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        active: false,
        x: 0, y: -100, z: 0,
        vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 0.5, size: 1,
        color: new THREE.Color(1, 0.8, 0.3),
      });
      this.sparkMesh.setMatrixAt(i, zeroMat);
      this.sparkMesh.setColorAt(i, white);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.sparkMesh);

    // 2. Pooled shockwave rings
    const ringGeo = new THREE.RingGeometry(0.68, 1.0, 48);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shockwaves.push({
        mesh,
        mat,
        active: false,
        life: 0,
        maxLife: 0.45,
        maxScale: 7,
      });
    }

    // 3. Player neon ribbon trails
    this.trails = {
      1: this.createTrail(0xff3b5c),
      2: this.createTrail(0x00c2ff),
    };
  }

  private createTrail(hexColor: number): RibbonTrail {
    const maxPoints = 22;
    const positions = new Float32Array(maxPoints * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    const mat = new THREE.MeshBasicMaterial({
      color: hexColor,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);

    return { mesh, geo, mat, history: [], maxPoints, width: 1.05 };
  }

  public clearTrails(): void {
    for (const p of [1, 2] as const) {
      this.trails[p].history.length = 0;
      this.trails[p].mesh.visible = false;
    }
  }

  public updateTrail(player: 1 | 2, x: number, y: number, z: number, speed: number, colorHex: string, widthMul = 1): void {
    const trail = this.trails[player];
    if (speed < 4) {
      if (trail.history.length > 0) trail.history.pop();
      if (trail.history.length < 2) {
        trail.mesh.visible = false;
        return;
      }
    } else {
      trail.history.unshift({ x, y: y + 0.9, z });
      if (trail.history.length > trail.maxPoints) trail.history.pop();
    }

    if (trail.history.length < 2) {
      trail.mesh.visible = false;
      return;
    }

    trail.mesh.visible = true;
    trail.mat.color.set(colorHex);
    trail.mat.opacity = Math.min(0.68, 0.16 + speed * 0.012);

    const posAttr = trail.geo.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const count = trail.history.length;

    for (let i = 0; i < trail.maxPoints; i++) {
      const idx = Math.min(i, count - 1);
      const curr = trail.history[idx];
      const next = trail.history[Math.min(idx + 1, count - 1)];
      const prev = trail.history[Math.max(idx - 1, 0)];

      let dx = prev.x - next.x;
      let dz = prev.z - next.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;

      // Perpendicular vector in XZ
      const px = -dz;
      const pz = dx;
      const taper = (1 - i / (trail.maxPoints - 1)) * trail.width * widthMul;

      const base = i * 6;
      arr[base] = curr.x + px * taper;
      arr[base + 1] = curr.y;
      arr[base + 2] = curr.z + pz * taper;

      arr[base + 3] = curr.x - px * taper;
      arr[base + 4] = curr.y;
      arr[base + 5] = curr.z - pz * taper;
    }
    posAttr.needsUpdate = true;
  }

  public spawnSparks(
    x: number,
    y: number,
    z: number,
    count: number,
    colorHex: string,
    speed = 26,
    upwardBias = 12
  ): void {
    const baseCol = new THREE.Color(colorHex);
    const hotCol = new THREE.Color('#fffbeb');
    for (let i = 0; i < count; i++) {
      const s = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
      const angle = Math.random() * Math.PI * 2;
      const mag = speed * (0.45 + Math.random() * 0.85);
      s.active = true;
      s.x = x + (Math.random() - 0.5) * 0.6;
      s.y = y + 0.6 + Math.random() * 0.8;
      s.z = z + (Math.random() - 0.5) * 0.6;
      s.vx = Math.cos(angle) * mag;
      s.vy = upwardBias * (0.4 + Math.random() * 0.9);
      s.vz = Math.sin(angle) * mag;
      s.maxLife = 0.25 + Math.random() * 0.4;
      s.life = s.maxLife;
      s.size = 0.7 + Math.random() * 0.8;
      s.color.copy(Math.random() > 0.45 ? baseCol : hotCol);
    }
  }

  public spawnShockwave(x: number, y: number, z: number, colorHex: string, maxScale = 7.5, duration = 0.42): void {
    const sw = this.shockwaves.find((s) => !s.active) ?? this.shockwaves[0];
    sw.active = true;
    sw.life = duration;
    sw.maxLife = duration;
    sw.maxScale = maxScale;
    sw.mat.color.set(colorHex);
    sw.mat.opacity = 0.9;
    sw.mesh.position.set(x, y + 0.35, z);
    sw.mesh.scale.set(0.3, 1, 0.3);
    sw.mesh.visible = true;
  }

  public registerBurstPieces(pieces: BurstPiece[], onExpire?: () => void): void {
    this.burstPieces.push(...pieces);
    if (onExpire) this.disposedBurstGroups.push(onExpire);
  }

  public triggerHitStop(durationSec: number): void {
    this.hitStopTimer = Math.max(this.hitStopTimer, durationSec);
  }

  public triggerSlowMo(scale: number, durationSec: number): void {
    this.slowMoScale = scale;
    this.slowMoTimer = Math.max(this.slowMoTimer, durationSec);
  }

  public addShake(intensity: number): void {
    this.shakeIntensity = Math.min(3.5, this.shakeIntensity + intensity);
  }

  public getShakeOffset(): THREE.Vector3 {
    return this.shakeOffset;
  }

  /**
   * Computes gameplay dt factoring in Hit-Stop freeze frames and Finisher Slow-Motion.
   */
  public computeGameDt(rawDt: number): number {
    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - rawDt);
      return 0;
    }
    if (this.slowMoTimer > 0) {
      this.slowMoTimer = Math.max(0, this.slowMoTimer - rawDt);
      const t = this.slowMoTimer > 0.25 ? this.slowMoScale : THREE.MathUtils.lerp(1.0, this.slowMoScale, this.slowMoTimer / 0.25);
      return rawDt * t;
    }
    return rawDt;
  }

  public update(rawDt: number, gameDt: number, arena: ArenaConfig): void {
    // 1. Damped camera shake always runs on real time (so shake still vibrates during Hit-Stop!)
    if (this.shakeIntensity > 0.01) {
      this.shakeOffset.set(
        (Math.random() - 0.5) * 2 * this.shakeIntensity,
        (Math.random() - 0.5) * 1.4 * this.shakeIntensity,
        (Math.random() - 0.5) * 2 * this.shakeIntensity
      );
      this.shakeIntensity *= Math.exp(-14 * rawDt);
    } else {
      this.shakeIntensity = 0;
      this.shakeOffset.set(0, 0, 0);
    }

    const vfxDt = gameDt > 0 ? gameDt : rawDt * 0.08;

    // 2. Update pooled spark streaks
    let dirtySparks = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      dirtySparks = true;
      s.life -= vfxDt;
      if (s.life <= 0) {
        s.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      s.vy -= 42 * vfxDt;
      s.x += s.vx * vfxDt;
      s.y += s.vy * vfxDt;
      s.z += s.vz * vfxDt;

      // Floor bounce
      const r = Math.hypot(s.x, s.z);
      if (r < arena.arenaRadius) {
        const floorY = getBowlHeight(arena, r);
        if (s.y < floorY + 0.1) {
          s.y = floorY + 0.1;
          s.vy *= -0.45;
          s.vx *= 0.82;
          s.vz *= 0.82;
        }
      }

      const lifeRatio = Math.max(0.05, s.life / s.maxLife);
      this.velVec.set(s.vx, s.vy, s.vz);
      const spd = this.velVec.length();
      this.dummy.position.set(s.x, s.y, s.z);
      if (spd > 0.1) {
        this.velVec.divideScalar(spd);
        this.dummy.quaternion.setFromUnitVectors(this.upVec, this.velVec);
      }
      const stretch = Math.min(2.6, 0.35 + spd * 0.045) * s.size * lifeRatio;
      this.dummy.scale.set(s.size * lifeRatio, stretch, s.size * lifeRatio);
      this.dummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
      this.sparkMesh.setColorAt(i, s.color);
    }
    if (dirtySparks) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }

    // 3. Update shockwave rings
    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      sw.life -= vfxDt;
      if (sw.life <= 0) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const prog = 1 - sw.life / sw.maxLife;
      const eased = 1 - Math.pow(1 - prog, 3);
      const scale = 0.3 + eased * sw.maxScale;
      sw.mesh.scale.set(scale, 1, scale);
      sw.mat.opacity = (1 - prog) * 0.88;
    }

    // 4. Update detached 4-piece burst debris
    for (let i = this.burstPieces.length - 1; i >= 0; i--) {
      const p = this.burstPieces[i];
      p.life -= vfxDt;
      if (p.life <= 0) {
        p.mesh.removeFromParent();
        this.burstPieces.splice(i, 1);
        continue;
      }
      p.vy -= 40 * vfxDt;
      p.mesh.position.x += p.vx * vfxDt;
      p.mesh.position.y += p.vy * vfxDt;
      p.mesh.position.z += p.vz * vfxDt;
      p.mesh.rotation.x += p.rx * vfxDt;
      p.mesh.rotation.y += p.ry * vfxDt;
      p.mesh.rotation.z += p.rz * vfxDt;

      const r = Math.hypot(p.mesh.position.x, p.mesh.position.z);
      if (r < arena.arenaRadius + 1) {
        const floorY = getBowlHeight(arena, r);
        if (p.mesh.position.y < floorY + 0.35) {
          p.mesh.position.y = floorY + 0.35;
          p.vy *= -0.45;
          p.vx *= 0.78;
          p.vz *= 0.78;
          p.rx *= 0.82;
          p.rz *= 0.82;
        }
      }
      if (p.life < 0.7) {
        const sc = Math.max(0.01, p.life / 0.7);
        p.mesh.scale.setScalar(sc);
      }
    }

    if (this.burstPieces.length === 0 && this.disposedBurstGroups.length > 0) {
      while (this.disposedBurstGroups.length > 0) {
        const fn = this.disposedBurstGroups.pop();
        fn?.();
      }
    }
  }

  public clearAll(): void {
    this.hitStopTimer = 0;
    this.slowMoTimer = 0;
    this.slowMoScale = 1.0;
    this.shakeIntensity = 0;
    this.shakeOffset.set(0, 0, 0);
    this.clearTrails();

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks[i].active = false;
      this.sparkMesh.setMatrixAt(i, zeroMat);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;

    for (const sw of this.shockwaves) {
      sw.active = false;
      sw.mesh.visible = false;
    }

    for (const p of this.burstPieces) {
      p.mesh.removeFromParent();
    }
    this.burstPieces.length = 0;
    while (this.disposedBurstGroups.length > 0) {
      this.disposedBurstGroups.pop()?.();
    }
  }
}
