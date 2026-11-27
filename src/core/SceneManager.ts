import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { ActiveTopState, ArenaConfig, CameraMode } from '../types';
import { getBowlHeight } from '../data/arenas';
import type { VFXManager } from './VFXManager';

export class SceneManager {
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private pmremGenerator: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget;

  // Lights
  private hemiLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;
  private rimLightA: THREE.PointLight;
  private rimLightB: THREE.PointLight;

  // Dynamic arena container & cleanup tracking
  private arenaGroup = new THREE.Group();
  private arenaOwnedGeos: THREE.BufferGeometry[] = [];
  private arenaOwnedMats: THREE.Material[] = [];
  private arenaOwnedTexs: THREE.Texture[] = [];
  private animatedArenaMeshes: Array<{ mesh: THREE.Object3D; speed: number; pulseMat?: THREE.MeshBasicMaterial }> = [];

  // Menu preview pedestals
  private pedestalGroup = new THREE.Group();
  private pedestal1: THREE.Mesh;
  private pedestal2: THREE.Mesh;

  // Camera tracking
  public cameraMode: CameraMode = 'dynamic';
  private baseCamPos = new THREE.Vector3(0, 14, 24);
  private targetCamPos = new THREE.Vector3(0, 14, 24);
  private currentLookAt = new THREE.Vector3(0, 3, 0);
  private targetLookAt = new THREE.Vector3(0, 3, 0);
  private cinematicOrbitAngle = 0;

  private container: HTMLElement;
  private currentArena!: ArenaConfig;

  constructor(container: HTMLElement, initialArena: ArenaConfig) {
    this.container = container;
    this.scene = new THREE.Scene();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(44, width / height, 0.2, 400);
    this.camera.position.copy(this.baseCamPos);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Khronos PBR Neutral tone mapper preserves rich, accurate brand logo color saturation!
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    // Metallic PBR Image-Based Lighting via RoomEnvironment (calibrated intensity to prevent white washout)
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envRT = this.pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.45;

    // Multisampled HDR render target prevents post-processing edge/specular strobing & flicker!
    const renderTarget = new THREE.WebGLRenderTarget(width, height, {
      samples: 4,
      type: THREE.HalfFloatType,
    });
    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      initialArena.bloomStrength,
      initialArena.bloomRadius,
      initialArena.bloomThreshold
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // Rig full-coverage stadium lighting (fixes old [-5,5] clipped shadow bug!)
    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x334155, 0.75);
    this.scene.add(this.hemiLight);

    this.dirLight = new THREE.DirectionalLight(0xffffff, 1.35);
    this.dirLight.position.set(18, 38, 20);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(2048, 2048);
    this.dirLight.shadow.camera.near = 6;
    this.dirLight.shadow.camera.far = 95;
    const sBound = 26;
    this.dirLight.shadow.camera.left = -sBound;
    this.dirLight.shadow.camera.right = sBound;
    this.dirLight.shadow.camera.top = sBound;
    this.dirLight.shadow.camera.bottom = -sBound;
    this.dirLight.shadow.bias = -0.0005;
    this.dirLight.shadow.normalBias = 0.05;
    this.scene.add(this.dirLight);

    this.rimLightA = new THREE.PointLight(0x4285f4, 28, 55, 1.5);
    this.rimLightA.position.set(-22, 12, -16);
    this.scene.add(this.rimLightA);

    this.rimLightB = new THREE.PointLight(0xea4335, 28, 55, 1.5);
    this.rimLightB.position.set(22, 12, -16);
    this.scene.add(this.rimLightB);

    this.scene.add(this.arenaGroup);

    // Build Menu showcase pedestals (deep anodized finish so bright tops pop sharply)
    const pedGeo = new THREE.CylinderGeometry(3.2, 3.8, 0.45, 48);
    const pedMat1 = new THREE.MeshStandardMaterial({
      color: 0x334155,
      metalness: 0.55,
      roughness: 0.38,
      emissive: 0xbe123c,
      emissiveIntensity: 0.22,
      envMapIntensity: 0.45,
    });
    const pedMat2 = new THREE.MeshStandardMaterial({
      color: 0x334155,
      metalness: 0.55,
      roughness: 0.38,
      emissive: 0x0369a1,
      emissiveIntensity: 0.22,
      envMapIntensity: 0.45,
    });
    this.pedestal1 = new THREE.Mesh(pedGeo, pedMat1);
    this.pedestal1.position.set(-4.35, 3.2, 0);
    this.pedestal1.receiveShadow = true;

    this.pedestal2 = new THREE.Mesh(pedGeo, pedMat2);
    this.pedestal2.position.set(4.35, 3.2, 0);
    this.pedestal2.receiveShadow = true;

    this.pedestalGroup.add(this.pedestal1, this.pedestal2);
    this.scene.add(this.pedestalGroup);

    this.buildArena(initialArena);
  }

  public setPedestalsVisible(visible: boolean): void {
    this.pedestalGroup.visible = visible;
  }

  public getPedestalPosition(player: 1 | 2): THREE.Vector3 {
    return player === 1 ? new THREE.Vector3(-4.35, 4.55, 0) : new THREE.Vector3(4.35, 4.55, 0);
  }

  private clearArenaResources(): void {
    while (this.arenaGroup.children.length > 0) {
      this.arenaGroup.remove(this.arenaGroup.children[0]);
    }
    for (const g of this.arenaOwnedGeos) g.dispose();
    for (const m of this.arenaOwnedMats) m.dispose();
    for (const t of this.arenaOwnedTexs) t.dispose();
    this.arenaOwnedGeos.length = 0;
    this.arenaOwnedMats.length = 0;
    this.arenaOwnedTexs.length = 0;
    this.animatedArenaMeshes.length = 0;
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.arenaOwnedGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.arenaOwnedMats.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.arenaOwnedTexs.push(t);
    return t;
  }

  public buildArena(arena: ArenaConfig): void {
    this.clearArenaResources();
    this.currentArena = arena;

    // Scene atmosphere & bloom tuning per arena
    const bgCol = new THREE.Color(arena.bgColor);
    this.scene.background = bgCol;
    this.scene.fog = new THREE.FogExp2(arena.fogColor, arena.fogDensity);
    this.bloomPass.strength = arena.bloomStrength;
    this.bloomPass.threshold = arena.bloomThreshold;
    this.bloomPass.radius = arena.bloomRadius;

    // Tune lighting per arena theme (balanced exposure & IBL so colors stay rich & deeply saturated)
    if (arena.id === 'googleplex') {
      this.hemiLight.color.set(0xffffff);
      this.hemiLight.groundColor.set(0x94a3b8);
      this.hemiLight.intensity = 0.48;
      this.dirLight.color.set(0xffffff);
      this.dirLight.intensity = 1.15;
      this.rimLightA.color.set(0x4285f4);
      this.rimLightA.intensity = 10;
      this.rimLightB.color.set(0xea4335);
      this.rimLightB.intensity = 10;
      this.scene.environmentIntensity = 0.42;
    } else if (arena.id === 'cyber') {
      this.hemiLight.color.set(0x7dd3fc);
      this.hemiLight.groundColor.set(0x0f172a);
      this.hemiLight.intensity = 0.34;
      this.dirLight.color.set(0xf0f9ff);
      this.dirLight.intensity = 0.98;
      this.rimLightA.color.set(0x00f0ff);
      this.rimLightA.intensity = 22;
      this.rimLightB.color.set(0xff2a85);
      this.rimLightB.intensity = 22;
      this.scene.environmentIntensity = 0.45;
    } else {
      // Olympus sunset monolith
      this.hemiLight.color.set(0xfde68a);
      this.hemiLight.groundColor.set(0x451a03);
      this.hemiLight.intensity = 0.44;
      this.dirLight.color.set(0xfff7ed);
      this.dirLight.intensity = 1.18;
      this.rimLightA.color.set(0xf59e0b);
      this.rimLightA.intensity = 22;
      this.rimLightB.color.set(0xfb7185);
      this.rimLightB.intensity = 20;
      this.scene.environmentIntensity = 0.48;
    }

    // 1. Exact Mathematical Curved Bowl Geometry (LatheGeometry matching getBowlHeight!)
    const R = arena.arenaRadius;
    const radialSteps = 44;
    const profile: THREE.Vector2[] = [];
    for (let i = 0; i <= radialSteps; i++) {
      const r = (i / radialSteps) * R;
      profile.push(new THREE.Vector2(r, getBowlHeight(arena, r)));
    }
    // Outer thick beveled structural rim lip & underside skirt
    const edgeY = getBowlHeight(arena, R);
    profile.push(new THREE.Vector2(R + 1.35, edgeY + 0.15));
    profile.push(new THREE.Vector2(R + 1.6, edgeY - 1.1));
    profile.push(new THREE.Vector2(R * 0.72, -3.4));
    profile.push(new THREE.Vector2(0, -3.6));

    const bowlGeo = this.trackGeo(new THREE.LatheGeometry(profile, 96));
    // Re-compute planar top-down UVs so our high-res radial floor texture maps cleanly!
    const pos = bowlGeo.attributes.position;
    const uvs = new Float32Array(pos.count * 2);
    const uvScale = R + 1.6;
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = pos.getX(i) / (uvScale * 2) + 0.5;
      uvs[i * 2 + 1] = pos.getZ(i) / (uvScale * 2) + 0.5;
    }
    bowlGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    bowlGeo.computeVertexNormals();

    const bowlTex = this.trackTex(this.createArenaFloorTexture(arena));
    const bowlMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: bowlTex,
        metalness: arena.id === 'googleplex' ? 0.25 : arena.id === 'cyber' ? 0.78 : 0.58,
        roughness: arena.id === 'googleplex' ? 0.24 : arena.id === 'cyber' ? 0.18 : 0.34,
      })
    );

    const bowlMesh = new THREE.Mesh(bowlGeo, bowlMat);
    bowlMesh.receiveShadow = true;
    bowlMesh.castShadow = false; // prevents curved-surface self-shadow acne flicker
    this.arenaGroup.add(bowlMesh);

    // 2. Glowing Perimeter Accent Ring
    const rimRing = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(R + 0.25, 0.22, 16, 96)),
      this.trackMat(
        new THREE.MeshStandardMaterial({
          color: arena.rimColor,
          emissive: arena.rimColor,
          emissiveIntensity: arena.id === 'googleplex' ? 0.55 : 0.95,
          metalness: 0.7,
          roughness: 0.2,
        })
      )
    );
    rimRing.rotation.x = Math.PI / 2;
    rimRing.position.y = edgeY + 0.14;
    this.arenaGroup.add(rimRing);

    // 3. Outer Protective Wall Segments + Knockout Pocket Gates
    if (arena.hasWall) {
      this.buildWallAndPockets(arena, R, edgeY);
    } else {
      // Olympus dramatic warning glow ring & floating monolith ring below the cliff
      this.buildOlympusCliffProps(R, edgeY);
    }

    // 4. Arena-Specific Gameplay Props
    if (arena.hasXDashRail) {
      this.buildXDashGearRail(arena);
    }
    if (arena.hasDualVortex) {
      this.buildCyberVortexProps(arena);
    }
    if (arena.id === 'googleplex') {
      this.buildGoogleplexStadiumRing(R, edgeY);
    }
  }

  private createArenaFloorTexture(arena: ArenaConfig): THREE.CanvasTexture {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size / 2;
    const cy = size / 2;
    const maxR = size * 0.47;

    // Base radial dish shading
    const bgGrad = ctx.createRadialGradient(cx, cy, 10, cx, cy, maxR);
    bgGrad.addColorStop(0, arena.bowlColorA);
    bgGrad.addColorStop(0.68, arena.bowlColorB);
    bgGrad.addColorStop(1, arena.bowlColorA);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, size, size);

    if (arena.id === 'googleplex') {
      // Subtle radial brushed lines
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.055)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * 65, cy + Math.sin(a) * 65);
        ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
        ctx.stroke();
      }
      // Google 4-color center clash ring arcs
      const gColors = ['#4285F4', '#EA4335', '#FBBC05', '#34A853'];
      for (let i = 0; i < 4; i++) {
        ctx.strokeStyle = gColors[i];
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.24, (i * Math.PI) / 2 + 0.08, ((i + 1) * Math.PI) / 2 - 0.08);
        ctx.stroke();

        ctx.globalAlpha = 0.42;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.62, (i * Math.PI) / 2 + 0.05, ((i + 1) * Math.PI) / 2 - 0.05);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // Center crosshair
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * 0.86, 0, Math.PI * 2);
      ctx.stroke();
    } else if (arena.id === 'cyber') {
      // High-tech cyber concentric circuits
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
      ctx.lineWidth = 3;
      for (const ratio of [0.22, 0.42, 0.62, 0.8, 0.92]) {
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * ratio, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Radial circuit traces
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(0, 240, 255, 0.18)' : 'rgba(255, 42, 133, 0.18)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * maxR * 0.22, cy + Math.sin(a) * maxR * 0.22);
        ctx.lineTo(cx + Math.cos(a) * maxR * 0.92, cy + Math.sin(a) * maxR * 0.92);
        ctx.stroke();
      }
      // Glowing center reactor ring
      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * 0.14, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Olympus carved bronze sunburst & hazard edge stripes
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * 0.28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * 0.68, 0, Math.PI * 2);
      ctx.stroke();

      // Danger cliff edge chevrons
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(245, 158, 11, 0.62)' : 'rgba(251, 113, 133, 0.42)';
        ctx.lineWidth = 14;
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.92, a, a + 0.11);
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  private buildWallAndPockets(arena: ArenaConfig, R: number, edgeY: number): void {
    // Build curved wall arcs excluding pocket angular intervals
    const twoPi = Math.PI * 2;
    const pockets = arena.pockets
      .map((p) => ({
        start: ((p.startAngle % twoPi) + twoPi) % twoPi,
        end: ((p.endAngle % twoPi) + twoPi) % twoPi,
        isXtreme: Boolean(p.isXtreme),
      }))
      .sort((a, b) => a.start - b.start);

    // Collect solid intervals between pockets (handling wrap-around pocket spanning 0)
    const blocked: Array<[number, number]> = [];
    for (const p of pockets) {
      if (p.start <= p.end) {
        blocked.push([p.start, p.end]);
      } else {
        blocked.push([0, p.end], [p.start, twoPi]);
      }
    }
    blocked.sort((a, b) => a[0] - b[0]);

    const solidArcs: Array<[number, number]> = [];
    let cursor = 0;
    for (const [bs, be] of blocked) {
      if (bs > cursor + 0.02) solidArcs.push([cursor, bs]);
      cursor = Math.max(cursor, be);
    }
    if (cursor < twoPi - 0.02) solidArcs.push([cursor, twoPi]);

    // Avoid MeshPhysicalMaterial transmission + transparent inside EffectComposer (causes full-screen flicker!)
    const wallMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: arena.id === 'googleplex' ? 0xdbeafe : 0x0ea5e9,
        transparent: true,
        opacity: arena.id === 'googleplex' ? 0.3 : 0.24,
        roughness: 0.16,
        metalness: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );

    const railCapMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: arena.rimColor,
        emissive: arena.rimColor,
        emissiveIntensity: arena.id === 'googleplex' ? 0.55 : 1.5,
        metalness: 0.75,
        roughness: 0.2,
      })
    );

    for (const [s, e] of solidArcs) {
      const arcLen = e - s;
      // Note: CylinderGeometry angle theta starts at +Z towards +X, whereas Math.atan2(z, x) starts at +X towards +Z.
      // Let's build custom curved ribbon wall matching (R*cos(a), y, R*sin(a)) directly so physics & visuals match 100%!
      const segs = Math.max(8, Math.round((arcLen / twoPi) * 72));
      const positions: number[] = [];
      const indices: number[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = s + (i / segs) * arcLen;
        const cx = Math.cos(a) * (R + 0.1);
        const cz = Math.sin(a) * (R + 0.1);
        positions.push(cx, edgeY, cz);
        positions.push(cx, edgeY + arena.wallHeight, cz);
      }
      for (let i = 0; i < segs; i++) {
        const b = i * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
      const wallGeo = this.trackGeo(new THREE.BufferGeometry());
      wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      wallGeo.setIndex(indices);
      wallGeo.computeVertexNormals();
      this.arenaGroup.add(new THREE.Mesh(wallGeo, wallMat));

      // Top glowing structural rail tube along wall crest
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = s + (i / segs) * arcLen;
        pts.push(new THREE.Vector3(Math.cos(a) * (R + 0.12), edgeY + arena.wallHeight, Math.sin(a) * (R + 0.12)));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const tubeGeo = this.trackGeo(new THREE.TubeGeometry(curve, segs, 0.2, 8, false));
      this.arenaGroup.add(new THREE.Mesh(tubeGeo, railCapMat));
    }

    // Glowing Knockout Pocket Arch Posts & Caution Thresholds
    const postGeo = this.trackGeo(new THREE.CylinderGeometry(0.32, 0.38, arena.wallHeight + 0.7, 14));
    for (const p of arena.pockets) {
      const col = p.isXtreme ? 0xfacc15 : 0xef4444;
      const postMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: col,
          emissive: col,
          emissiveIntensity: 1.5,
          metalness: 0.7,
          roughness: 0.2,
        })
      );
      for (const a of [p.startAngle, p.endAngle]) {
        const post = new THREE.Mesh(postGeo, postMat);
        post.position.set(Math.cos(a) * (R + 0.2), edgeY + (arena.wallHeight + 0.5) / 2, Math.sin(a) * (R + 0.2));
        post.castShadow = true;
        this.arenaGroup.add(post);
      }
    }
  }

  private buildXDashGearRail(arena: ArenaConfig): void {
    const r = arena.xDashRadius;
    const railY = getBowlHeight(arena, r) + 0.38;
    const gearMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0ea5e9,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.9,
        metalness: 0.65,
        roughness: 0.24,
      })
    );

    // 72 crisp 3D gear teeth around the X-Dash track (skipping pocket zones)
    const toothGeo = this.trackGeo(new THREE.BoxGeometry(0.36, 0.38, 0.58));
    const count = 84;
    const dummy = new THREE.Object3D();
    const validAngles: number[] = [];

    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      // Leave clear space near pockets
      let nearPocket = false;
      for (const p of arena.pockets) {
        const mid = (p.startAngle + p.endAngle) / 2;
        const diff = Math.abs(Math.atan2(Math.sin(a - mid), Math.cos(a - mid)));
        if (diff < 0.44) nearPocket = true;
      }
      if (!nearPocket) validAngles.push(a);
    }

    const instancedTeeth = new THREE.InstancedMesh(toothGeo, gearMat, validAngles.length);
    validAngles.forEach((a, idx) => {
      dummy.position.set(Math.cos(a) * r, railY, Math.sin(a) * r);
      dummy.rotation.set(0, -a, 0);
      dummy.updateMatrix();
      instancedTeeth.setMatrixAt(idx, dummy.matrix);
    });
    instancedTeeth.instanceMatrix.needsUpdate = true;
    this.arenaGroup.add(instancedTeeth);

    // Continuous glowing base strip under teeth
    const trackRing = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(r, 0.12, 8, 96)),
      this.trackMat(
        new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.85,
        })
      )
    );
    trackRing.rotation.x = Math.PI / 2;
    trackRing.position.y = railY - 0.14;
    this.arenaGroup.add(trackRing);
  }

  private buildCyberVortexProps(arena: ArenaConfig): void {
    // Two glowing concentric vortex acceleration rings rotating in opposite directions!
    const ringConfigs = [
      { r: 9.5, color: 0x00f0ff, speed: 1.6 },
      { r: 14.2, color: 0xff2a85, speed: -1.35 },
    ];

    for (const cfg of ringConfigs) {
      const group = new THREE.Group();
      const mat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: cfg.color,
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );

      // Curved conical arc segments following exact bowl slope (zero Z-fighting!)
      const rIn = cfg.r - 0.55;
      const rOut = cfg.r + 0.55;
      const yIn = getBowlHeight(arena, rIn) + 0.1;
      const yOut = getBowlHeight(arena, rOut) + 0.1;
      for (let i = 0; i < 6; i++) {
        const start = (i / 6) * Math.PI * 2;
        const arcSpan = 0.68;
        const segs = 14;
        const posArr: number[] = [];
        const idxArr: number[] = [];
        for (let s = 0; s <= segs; s++) {
          const a = start + (s / segs) * arcSpan;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          posArr.push(ca * rIn, yIn, sa * rIn);
          posArr.push(ca * rOut, yOut, sa * rOut);
        }
        for (let s = 0; s < segs; s++) {
          const b = s * 2;
          idxArr.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
        const arcGeo = this.trackGeo(new THREE.BufferGeometry());
        arcGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
        arcGeo.setIndex(idxArr);
        const seg = new THREE.Mesh(arcGeo, mat);
        group.add(seg);
      }
      this.arenaGroup.add(group);
      this.animatedArenaMeshes.push({ mesh: group, speed: cfg.speed, pulseMat: mat });
    }

    // Surrounding floating cyber light pylons
    const pylonGeo = this.trackGeo(new THREE.BoxGeometry(0.9, 9, 0.9));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const col = i % 2 === 0 ? 0x00f0ff : 0xff2a85;
      const pylon = new THREE.Mesh(
        pylonGeo,
        this.trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x0f172a,
            emissive: col,
            emissiveIntensity: 1.3,
            metalness: 0.85,
            roughness: 0.2,
          })
        )
      );
      pylon.position.set(Math.cos(a) * 26.5, 2.5, Math.sin(a) * 26.5);
      pylon.rotation.y = -a;
      this.arenaGroup.add(pylon);
    }
  }

  private buildGoogleplexStadiumRing(R: number, edgeY: number): void {
    // Sleek architectural white-and-4-color floating stadium halo outside the bowl
    const haloGeo = this.trackGeo(new THREE.TorusGeometry(R + 4.8, 0.35, 12, 96));
    const haloMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        metalness: 0.65,
        roughness: 0.2,
      })
    );
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.rotation.x = Math.PI / 2;
    halo.position.y = edgeY - 1.5;
    this.arenaGroup.add(halo);

    // 4 floating Google color energy pylons
    const colors = [0x4285f4, 0xea4335, 0xfbbc05, 0x34a853];
    const orbGeo = this.trackGeo(new THREE.OctahedronGeometry(1.1, 0));
    colors.forEach((hex, idx) => {
      const a = (idx / 4) * Math.PI * 2 + Math.PI / 4;
      const orb = new THREE.Mesh(
        orbGeo,
        this.trackMat(
          new THREE.MeshStandardMaterial({
            color: hex,
            emissive: hex,
            emissiveIntensity: 1.1,
            metalness: 0.5,
            roughness: 0.2,
          })
        )
      );
      orb.position.set(Math.cos(a) * (R + 5.5), edgeY + 3.2, Math.sin(a) * (R + 5.5));
      this.arenaGroup.add(orb);
      this.animatedArenaMeshes.push({ mesh: orb, speed: 0.9 + idx * 0.15 });
    });
  }

  private buildOlympusCliffProps(R: number, edgeY: number): void {
    // Floating carved obsidian rings descending into the abyss below the cliff
    const ringRadii = [R + 3.5, R + 7.5];
    ringRadii.forEach((rad, i) => {
      const ring = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(rad, 0.32, 10, 64)),
        this.trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x451a03,
            emissive: i === 0 ? 0xf59e0b : 0xfb7185,
            emissiveIntensity: 1.35,
            metalness: 0.8,
            roughness: 0.3,
          })
        )
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = edgeY - 4.5 - i * 4.5;
      this.arenaGroup.add(ring);
      this.animatedArenaMeshes.push({ mesh: ring, speed: i === 0 ? 0.35 : -0.25 });
    });
  }

  public updateCameraMenu(rawDt: number): void {
    this.targetCamPos.set(0, 12.8, 27.6);
    this.targetLookAt.set(0, 5.4, 0);
    const lerpAlpha = 1 - Math.exp(-5.5 * rawDt);
    this.baseCamPos.lerp(this.targetCamPos, lerpAlpha);
    this.currentLookAt.lerp(this.targetLookAt, lerpAlpha);
  }

  public updateCameraLaunch(rawDt: number): void {
    this.targetCamPos.set(0, 23, 27);
    this.targetLookAt.set(0, 1.8, 0);
    const lerpAlpha = 1 - Math.exp(-5.0 * rawDt);
    this.baseCamPos.lerp(this.targetCamPos, lerpAlpha);
    this.currentLookAt.lerp(this.targetLookAt, lerpAlpha);
  }

  public updateCameraBattle(
    rawDt: number,
    top1: ActiveTopState | null,
    top2: ActiveTopState | null,
    isFinisherFocus: boolean
  ): void {
    if (isFinisherFocus && (top1?.alive || top2?.alive)) {
      const survivor = top1?.alive ? top1 : top2!;
      this.cinematicOrbitAngle += rawDt * 1.1;
      this.targetCamPos.set(
        survivor.x + Math.cos(this.cinematicOrbitAngle) * 12,
        survivor.y + 6.5,
        survivor.z + Math.sin(this.cinematicOrbitAngle) * 12
      );
      this.targetLookAt.set(survivor.x, survivor.y + 1.2, survivor.z);
    } else if (top1 && top2 && top1.alive && top2.alive) {
      const midX = (top1.x + top2.x) * 0.5;
      const midY = (top1.y + top2.y) * 0.5;
      const midZ = (top1.z + top2.z) * 0.5;
      const dist = Math.hypot(top1.x - top2.x, top1.z - top2.z);
      const anyUlt = top1.ultActiveTime > 0 || top2.ultActiveTime > 0;
      const zoomTight = anyUlt ? 0.86 : 1.0;

      if (this.cameraMode === 'topdown') {
        this.targetCamPos.set(midX * 0.25, 42, midZ * 0.25 + 8);
        this.targetLookAt.set(midX * 0.25, 0, midZ * 0.25);
      } else if (this.cameraMode === 'cinematic') {
        this.cinematicOrbitAngle += rawDt * 0.28;
        const camR = (21 + dist * 0.35) * zoomTight;
        this.targetCamPos.set(
          midX * 0.45 + Math.sin(this.cinematicOrbitAngle) * camR,
          10.5 + dist * 0.22,
          midZ * 0.45 + Math.cos(this.cinematicOrbitAngle) * camR
        );
        this.targetLookAt.set(midX * 0.75, midY + 1.2, midZ * 0.75);
      } else {
        // Dynamic esports tracking camera
        this.targetCamPos.set(
          midX * 0.58,
          (15.5 + dist * 0.34) * zoomTight,
          midZ * 0.58 + (24.5 + dist * 0.42) * zoomTight
        );
        this.targetLookAt.set(midX * 0.78, midY + 0.8, midZ * 0.78);
      }
    } else {
      this.targetCamPos.set(0, 21, 28);
      this.targetLookAt.set(0, 1.5, 0);
    }

    const lerpAlpha = 1 - Math.exp(-6.2 * rawDt);
    this.baseCamPos.lerp(this.targetCamPos, lerpAlpha);
    this.currentLookAt.lerp(this.targetLookAt, lerpAlpha);
  }

  public updateEnvironmentAndRender(rawDt: number, vfx: VFXManager): void {
    const t = performance.now() * 0.001;
    for (const item of this.animatedArenaMeshes) {
      item.mesh.rotation.y += item.speed * rawDt;
      if (item.pulseMat) {
        item.pulseMat.opacity = 0.5 + 0.28 * Math.sin(t * 4.0);
      }
    }

    // Apply decoupled spring camera shake RIGHT before rendering so nothing ever overwrites it!
    const shake = vfx.getShakeOffset();
    this.camera.position.copy(this.baseCamPos).add(shake);
    this.camera.lookAt(
      this.currentLookAt.x + shake.x * 0.35,
      this.currentLookAt.y + shake.y * 0.35,
      this.currentLookAt.z + shake.z * 0.35
    );

    this.composer.render();
  }

  public projectToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    return {
      x: (v.x * 0.5 + 0.5) * width,
      y: (-v.y * 0.5 + 0.5) * height,
      visible: v.z < 1,
    };
  }

  public resize(): void {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
  }

  public getCurrentArena(): ArenaConfig {
    return this.currentArena;
  }

  public dispose(): void {
    this.clearArenaResources();
    this.envRT.dispose();
    this.pmremGenerator.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}
