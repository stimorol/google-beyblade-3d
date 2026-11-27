import * as THREE from 'three';
import type { BladeStyle, CharacterDef } from '../types';
import { createPaddedTextureCanvas, extractLogoShapes } from './ImageProcessor';

export interface TopVisualAssembly {
  root: THREE.Group;       // moves with (x, y, z) and tilts with (tiltX, tiltZ)
  spinner: THREE.Group;    // spins around local Y by spinAngle
  bitChip: THREE.Group;    // Layer 1: Logo core
  bladeRing: THREE.Group;  // Layer 2: Sculpted attack blade ring
  forgeDisc: THREE.Group;  // Layer 3: Heavy metal weight disc
  driver: THREE.Group;     // Layer 4: Performance tip (bottom at y = 0)
  spinBlurMesh: THREE.Mesh;
  ultAuraMesh: THREE.Mesh;
  shieldMesh: THREE.Mesh;
  phantomMesh: THREE.Mesh;
  teamRingMesh: THREE.Mesh;
  ownedTextures: THREE.Texture[];
  ownedGeometries: THREE.BufferGeometry[];
  ownedMaterials: THREE.Material[];
}

export interface BurstPiece {
  mesh: THREE.Object3D;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  life: number;
  maxLife: number;
}

let cachedSpinBlurTex: THREE.CanvasTexture | null = null;

function getSpinBlurTexture(): THREE.CanvasTexture {
  if (cachedSpinBlurTex) return cachedSpinBlurTex;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  // Radial ring gradient
  const grad = ctx.createRadialGradient(cx, cy, size * 0.24, cx, cy, size * 0.49);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.22)');
  grad.addColorStop(0.75, 'rgba(255,255,255,0.68)');
  grad.addColorStop(0.92, 'rgba(255,255,255,0.28)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Motion streak arcs
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  for (let i = 0; i < 18; i++) {
    const start = (i / 18) * Math.PI * 2;
    const len = 0.14 + (i % 3) * 0.08;
    const r = size * (0.34 + (i % 4) * 0.032);
    ctx.lineWidth = 2 + (i % 2) * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, start, start + len);
    ctx.stroke();
  }

  cachedSpinBlurTex = new THREE.CanvasTexture(canvas);
  cachedSpinBlurTex.colorSpace = THREE.SRGBColorSpace;
  return cachedSpinBlurTex;
}

/**
 * Generates sculpted 2D outer blade silhouette shape per BladeStyle.
 * Guarantees non-collinear, non-duplicate vertices so ExtrudeGeometry bevels never produce NaN normals.
 */
function buildBladeRingShape(style: BladeStyle, outerR: number): THREE.Shape {
  const shape = new THREE.Shape();

  if (style === 'hex') {
    // True 12-vertex chamfered hexagon: 6 crisp flat faces with clean 30-degree corner chamfers
    // (avoids collinear mid-edge vertices that cause 0/0 NaN bevel miters in ExtrudeGeometry!)
    const sides = 6;
    const cornerR = outerR * 1.01;
    const chamferOffset = 0.14; // radians around each hex corner
    for (let s = 0; s < sides; s++) {
      const baseAngle = (s / sides) * Math.PI * 2;
      const a1 = baseAngle - chamferOffset;
      const a2 = baseAngle + chamferOffset;
      const x1 = Math.cos(a1) * cornerR;
      const y1 = Math.sin(a1) * cornerR;
      const x2 = Math.cos(a2) * cornerR;
      const y2 = Math.sin(a2) * cornerR;
      if (s === 0) shape.moveTo(x1, y1);
      else shape.lineTo(x1, y1);
      shape.lineTo(x2, y2);
    }
    shape.closePath();
  } else {
    const segments = 96;
    for (let i = 0; i < segments; i++) {
      const t = i / segments;
      const a = t * Math.PI * 2;
      let r = outerR;

      switch (style) {
        case 'shark': {
          // 3 aggressive swept shark-tooth smash blades with smooth return ramp
          const lobe = (t * 3) % 1;
          const profile = lobe < 0.86 ? Math.pow(lobe / 0.86, 1.7) : (1 - lobe) / 0.14;
          r = outerR * (0.84 + 0.19 * profile);
          break;
        }
        case 'star': {
          // 4 razor star prongs
          const s = Math.abs(Math.cos(a * 2));
          r = outerR * (0.82 + 0.21 * Math.pow(s, 2.0));
          break;
        }
        case 'tri': {
          // 3 heavy triangular upper-cut blades
          const tri = Math.cos(a * 3);
          r = outerR * (0.89 + 0.14 * tri);
          break;
        }
        case 'shield': {
          // 6 thick scalloped shield bumpers
          r = outerR * (0.93 + 0.07 * Math.cos(a * 6));
          break;
        }
        case 'ring': {
          // Sleek aerodynamic high-stamina circular ring with micro-flutes
          r = outerR * (0.96 + 0.025 * Math.cos(a * 12));
          break;
        }
        case 'wing': {
          // 4 swept aerodynamic blades
          const lobe = (t * 4) % 1;
          r = outerR * (0.86 + 0.15 * Math.sin(lobe * Math.PI) * (0.65 + 0.35 * lobe));
          break;
        }
        case 'gear': {
          // 8 smooth serrated teeth
          const wave = Math.sin(a * 8);
          r = outerR * (0.91 + 0.095 * Math.sign(wave) * Math.pow(Math.abs(wave), 0.6));
          break;
        }
      }

      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
    shape.closePath();
  }

  // Hollow inner ring hole so the logo bit-chip sits crisply inside
  const hole = new THREE.Path();
  const innerR = outerR * 0.54;
  hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  return shape;
}

/**
 * Strips any NaN / Infinity values from position or normal attributes so UnrealBloomPass
 * on HalfFloatType RenderTargets can never propagate black NaN blocks across the screen.
 */
function sanitizeBufferGeometry(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  let hadBadPos = false;
  if (pos) {
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) {
        arr[i] = 0;
        hadBadPos = true;
      }
    }
    if (hadBadPos) pos.needsUpdate = true;
  }

  geo.computeVertexNormals();
  const norm = geo.attributes.normal;
  if (norm) {
    const arr = norm.array as Float32Array;
    let hadBadNorm = false;
    for (let i = 0; i < arr.length; i += 3) {
      if (!Number.isFinite(arr[i]) || !Number.isFinite(arr[i + 1]) || !Number.isFinite(arr[i + 2])) {
        arr[i] = 0;
        arr[i + 1] = 1;
        arr[i + 2] = 0;
        hadBadNorm = true;
      }
    }
    if (hadBadNorm) norm.needsUpdate = true;
  }
}

/**
 * Creates a complete 4-layer 3D spinning top with bottom tip aligned exactly at y = 0.
 */
export function createTopAssembly(
  char: CharacterDef,
  logoCanvas: HTMLCanvasElement,
  player: 1 | 2
): TopVisualAssembly {
  const ownedTextures: THREE.Texture[] = [];
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.push(m);
    return m;
  };

  const root = new THREE.Group();
  const spinner = new THREE.Group();
  root.add(spinner);

  const primaryCol = new THREE.Color(char.primaryColor);
  const accentCol = new THREE.Color(char.accentColor);
  const teamCol = new THREE.Color(player === 1 ? '#ff3b5c' : '#00c2ff');

  // ==================== LAYER 4: DRIVER (Performance Tip, y: 0 .. 0.95) ====================
  const driver = new THREE.Group();
  const driverMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.72,
      roughness: 0.28,
    })
  );
  const driverCollarMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: primaryCol,
      metalness: 0.55,
      roughness: 0.3,
    })
  );

  // Tip shape tailored to top type; bottom point rests at y = 0
  let tipGeo: THREE.BufferGeometry;
  if (char.type === 'attack') {
    // Wide flat high-speed rubber-style dash tip
    tipGeo = trackGeo(new THREE.CylinderGeometry(0.55, 0.34, 0.52, 20));
    const tipMesh = new THREE.Mesh(tipGeo, driverCollarMat);
    tipMesh.position.y = 0.26;
    tipMesh.castShadow = true;
    driver.add(tipMesh);
  } else if (char.type === 'defense') {
    // Wide ball tip for stability
    tipGeo = trackGeo(new THREE.SphereGeometry(0.36, 20, 14));
    const tipMesh = new THREE.Mesh(tipGeo, driverMat);
    tipMesh.position.y = 0.36;
    tipMesh.castShadow = true;
    driver.add(tipMesh);
  } else if (char.type === 'stamina') {
    // Sharp precision needle tip
    tipGeo = trackGeo(new THREE.ConeGeometry(0.36, 0.62, 20));
    const tipMesh = new THREE.Mesh(tipGeo, driverMat);
    tipMesh.rotation.x = Math.PI;
    tipMesh.position.y = 0.31;
    tipMesh.castShadow = true;
    driver.add(tipMesh);
  } else {
    // Semi-flat balanced beveled tip
    tipGeo = trackGeo(new THREE.CylinderGeometry(0.46, 0.18, 0.58, 20));
    const tipMesh = new THREE.Mesh(tipGeo, driverMat);
    tipMesh.position.y = 0.29;
    tipMesh.castShadow = true;
    driver.add(tipMesh);
  }

  // Upper driver lock shaft
  const shaftMesh = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.72, 0.48, 0.52, 20)),
    driverMat
  );
  shaftMesh.position.y = 0.72;
  shaftMesh.castShadow = true;
  driver.add(shaftMesh);

  // Gear pinion ring on shaft (classic Beyblade X bit gear)
  const pinionMesh = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.6, 0.6, 0.18, 12)),
    driverCollarMat
  );
  pinionMesh.position.y = 0.52;
  driver.add(pinionMesh);
  spinner.add(driver);

  // ==================== LAYER 3: FORGE DISC (Heavy Metal Weight Ring, y: 0.92 .. 1.38) ====================
  const forgeDisc = new THREE.Group();
  const metalColor = char.spinDir === -1 ? 0x94a3b8 : 0xb8c4d4;
  const metalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: metalColor,
      metalness: 0.88,
      roughness: 0.24,
      envMapIntensity: 1.0,
    })
  );
  const discCore = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.78, 1.48, 0.42, 28)),
    metalMat
  );
  discCore.position.y = 1.12;
  discCore.castShadow = true;
  discCore.receiveShadow = true;
  forgeDisc.add(discCore);

  // Weight notch ribs around forge disc
  const ribGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.3, 0.55));
  const ribCount = char.stats.weight > 85 ? 8 : 6;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rib = new THREE.Mesh(ribGeo, metalMat);
    rib.position.set(Math.cos(a) * 1.66, 1.14, Math.sin(a) * 1.66);
    rib.rotation.y = -a;
    rib.castShadow = true;
    forgeDisc.add(rib);
  }
  spinner.add(forgeDisc);

  // ==================== LAYER 2: ENERGY BLADE RING (y: 1.32 .. 1.92) ====================
  const bladeRing = new THREE.Group();
  const bladeOuterR = 2.28 + ((char.stats.weight - 70) / 100) * 0.22;
  const bladeShape = buildBladeRingShape(char.bladeStyle, bladeOuterR);
  const bladeGeo = trackGeo(
    new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.42,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.08,
      bevelSegments: 2,
    })
  );
  bladeGeo.rotateX(-Math.PI / 2);
  sanitizeBufferGeometry(bladeGeo);

  const bladeMainMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: primaryCol,
      metalness: 0.38,
      roughness: 0.34,
      emissive: primaryCol,
      emissiveIntensity: 0.0,
      envMapIntensity: 0.65,
    })
  );
  const bladeSideMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentCol,
      metalness: 0.58,
      roughness: 0.28,
      emissive: accentCol,
      emissiveIntensity: 0.04,
      envMapIntensity: 0.75,
    })
  );

  const bladeMesh = new THREE.Mesh(bladeGeo, [bladeMainMat, bladeSideMat]);
  bladeMesh.position.y = 1.38;
  bladeMesh.castShadow = true;
  bladeMesh.receiveShadow = true;
  bladeRing.add(bladeMesh);

  // Accent luminous outer energy ring seated cleanly above blade bevel (zero Z-fighting!)
  const energyTrim = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(bladeOuterR * 0.78, 0.042, 10, 48)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: accentCol,
        emissive: accentCol,
        emissiveIntensity: 0.35,
        roughness: 0.3,
        metalness: 0.3,
        envMapIntensity: 0.5,
      })
    )
  );
  energyTrim.rotation.x = Math.PI / 2;
  energyTrim.position.y = 1.9;
  bladeRing.add(energyTrim);
  spinner.add(bladeRing);

  // ==================== LAYER 1: BIT CHIP / EXTRUDED LOGO CORE (y: 1.72 .. 2.34) ====================
  const bitChip = new THREE.Group();

  // Polished circular backing bezel so intricate logos always sit cleanly on the core
  const bezelMesh = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.48, 1.54, 0.26, 36)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf1f5f9,
        metalness: 0.06,
        roughness: 0.48,
        envMapIntensity: 0.28,
      })
    )
  );
  bezelMesh.position.y = 1.84;
  bezelMesh.castShadow = true;
  bitChip.add(bezelMesh);

  // Extruded TRUE multi-contour + hollow-hole 3D silhouette of the Google / custom logo!
  // Carves concave bays (Google "G", Gmail "M", Photos) and interior holes (Drive, NotebookLM, Slides)!
  const logoLoops = extractLogoShapes(logoCanvas, char.isCustom ? undefined : char.id);
  const logoScale = 1.38;
  const shapes: THREE.Shape[] = [];

  for (const loop of logoLoops) {
    const s = new THREE.Shape();
    loop.outer.forEach((pt, idx) => {
      const x = pt.x * logoScale;
      const y = pt.y * logoScale;
      if (idx === 0) s.moveTo(x, y);
      else s.lineTo(x, y);
    });
    s.closePath();

    for (const holePts of loop.holes) {
      const h = new THREE.Path();
      holePts.forEach((pt, idx) => {
        const x = pt.x * logoScale;
        const y = pt.y * logoScale;
        if (idx === 0) h.moveTo(x, y);
        else h.lineTo(x, y);
      });
      h.closePath();
      s.holes.push(h);
    }
    shapes.push(s);
  }

  const logoGeo = trackGeo(
    new THREE.ExtrudeGeometry(shapes, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.022,
      bevelSize: 0.012,
      bevelSegments: 1,
    })
  );

  // Planar top UV mapping aligned to canvas [-logoScale, logoScale]
  const posAttr = logoGeo.attributes.position;
  const uvs = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i++) {
    uvs[i * 2] = Math.max(0, Math.min(1, posAttr.getX(i) / (logoScale * 2) + 0.5));
    uvs[i * 2 + 1] = Math.max(0, Math.min(1, posAttr.getY(i) / (logoScale * 2) + 0.5));
  }
  logoGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  logoGeo.rotateX(-Math.PI / 2);
  sanitizeBufferGeometry(logoGeo);

  // Use edge-color-dilated + white-matted texture so zero transparent-black fringes ever appear!
  const paddedCanvas = createPaddedTextureCanvas(logoCanvas);
  const logoTex = new THREE.CanvasTexture(paddedCanvas);
  logoTex.colorSpace = THREE.SRGBColorSpace;
  logoTex.anisotropy = 4;
  ownedTextures.push(logoTex);

  const logoTopMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: logoTex,
      roughness: 0.58,
      metalness: 0.0,
      envMapIntensity: 0.18,
    })
  );
  const logoSideMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: primaryCol,
      metalness: 0.42,
      roughness: 0.36,
      envMapIntensity: 0.55,
    })
  );

  const logoMesh = new THREE.Mesh(logoGeo, [logoTopMat, logoSideMat]);
  logoMesh.position.y = 2.02;
  logoMesh.castShadow = true;
  bitChip.add(logoMesh);

  // Spin-direction indicator ring cleanly seated on outer bezel edge
  const spinRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(1.5, 0.048, 8, 36)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: char.spinDir === -1 ? 0x0ea5e9 : 0x94a3b8,
        emissive: char.spinDir === -1 ? 0x0284c7 : primaryCol,
        emissiveIntensity: char.spinDir === -1 ? 0.55 : 0.12,
        metalness: 0.65,
        roughness: 0.28,
        envMapIntensity: 0.6,
      })
    )
  );
  spinRing.rotation.x = Math.PI / 2;
  spinRing.position.y = 1.98;
  bitChip.add(spinRing);

  spinner.add(bitChip);

  // ==================== DYNAMIC OVERLAYS (Team Halo, Spin Blur, Ult Aura, Shield, Phantom) ====================
  const teamRingMesh = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(bladeOuterR + 0.12, bladeOuterR + 0.34, 48)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: teamCol,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    )
  );
  teamRingMesh.rotation.x = -Math.PI / 2;
  teamRingMesh.position.y = 0.24;
  root.add(teamRingMesh);

  const spinBlurMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(bladeOuterR * 2.55, bladeOuterR * 2.55)),
    trackMat(
      new THREE.MeshBasicMaterial({
        map: getSpinBlurTexture(),
        color: accentCol,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    )
  );
  spinBlurMesh.rotation.x = -Math.PI / 2;
  spinBlurMesh.position.y = 1.62;
  spinBlurMesh.visible = false;
  spinner.add(spinBlurMesh);

  const ultColor = new THREE.Color(char.ultimate.color);
  const ultAuraMesh = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(bladeOuterR * 1.18, 0.12, 12, 48)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: ultColor,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
  );
  ultAuraMesh.rotation.x = Math.PI / 2;
  ultAuraMesh.position.y = 1.5;
  ultAuraMesh.visible = false;
  root.add(ultAuraMesh);

  // Hexagonal energy dome shield for defensive ultimates
  const shieldMesh = new THREE.Mesh(
    trackGeo(new THREE.IcosahedronGeometry(bladeOuterR * 1.25, 1)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: ultColor,
        wireframe: true,
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
  );
  shieldMesh.position.y = 1.25;
  shieldMesh.visible = false;
  root.add(shieldMesh);

  // Phantom duplicate ring for Docs / multi-hit ultimates
  const phantomMesh = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(bladeOuterR * 1.45, 0.18, 8, 36)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
  );
  phantomMesh.rotation.x = Math.PI / 2;
  phantomMesh.position.y = 1.65;
  phantomMesh.visible = false;
  root.add(phantomMesh);

  return {
    root,
    spinner,
    bitChip,
    bladeRing,
    forgeDisc,
    driver,
    spinBlurMesh,
    ultAuraMesh,
    shieldMesh,
    phantomMesh,
    teamRingMesh,
    ownedTextures,
    ownedGeometries,
    ownedMaterials,
  };
}

/**
 * Detaches the 4 physical layers of a Beyblade into world space as explosive flying burst pieces!
 */
export function detachTopIntoBurstPieces(
  assembly: TopVisualAssembly,
  scene: THREE.Scene,
  impactDirX: number,
  impactDirZ: number
): BurstPiece[] {
  assembly.root.updateMatrixWorld(true);
  const parts = [assembly.bitChip, assembly.bladeRing, assembly.forgeDisc, assembly.driver];
  const pieces: BurstPiece[] = [];

  parts.forEach((part, idx) => {
    const worldPos = new THREE.Vector3();
    const worldQuat = new THREE.Quaternion();
    const worldScale = new THREE.Vector3();
    part.getWorldPosition(worldPos);
    part.getWorldQuaternion(worldQuat);
    part.getWorldScale(worldScale);

    // Clone geometry references into a lightweight wrapper so original assembly can still dispose cleanly after burst ends
    const wrapper = new THREE.Group();
    part.removeFromParent();
    wrapper.add(part);
    part.position.set(0, 0, 0);
    part.rotation.set(0, 0, 0);
    part.scale.set(1, 1, 1);

    wrapper.position.copy(worldPos);
    wrapper.quaternion.copy(worldQuat);
    wrapper.scale.copy(worldScale);
    scene.add(wrapper);

    const spreadAngle = (idx / parts.length) * Math.PI * 2 + Math.random() * 0.8;
    const speed = 13 + idx * 3.5 + Math.random() * 6;
    pieces.push({
      mesh: wrapper,
      vx: Math.cos(spreadAngle) * speed + impactDirX * 14,
      vy: 14 + idx * 4.5 + Math.random() * 6,
      vz: Math.sin(spreadAngle) * speed + impactDirZ * 14,
      rx: (Math.random() - 0.5) * 16,
      ry: (Math.random() - 0.5) * 24,
      rz: (Math.random() - 0.5) * 16,
      life: 2.8,
      maxLife: 2.8,
    });
  });

  return pieces;
}

/**
 * Fully disposes every GPU buffer, texture, and material belonging to a top assembly.
 */
export function disposeTopAssembly(assembly: TopVisualAssembly): void {
  assembly.root.removeFromParent();
  for (const g of assembly.ownedGeometries) g.dispose();
  for (const t of assembly.ownedTextures) t.dispose();
  for (const m of assembly.ownedMaterials) m.dispose();
  assembly.ownedGeometries.length = 0;
  assembly.ownedTextures.length = 0;
  assembly.ownedMaterials.length = 0;
}
