import type { BladeStyle, CharacterDef, SpinDirection, TopStats, TopType } from '../types';
import { CUSTOM_ULTIMATES, svgToDataUrl } from '../data/characters';

export interface ProcessedImageResult {
  canvas: HTMLCanvasElement;
  dataUrl: string;
  contour: Array<{ x: number; y: number }>; // normalized [-1, 1]
  stats: TopStats;
  suggestedType: TopType;
  suggestedSpin: SpinDirection;
  suggestedBlade: BladeStyle;
  dominantColor: string;
  accentColor: string;
  shapeReport: {
    areaRatio: number;
    spikiness: number;
    symmetry: number;
  };
}

export interface LogoContourLoop {
  outer: Array<{ x: number; y: number }>;
  holes: Array<Array<{ x: number; y: number }>>;
}

const canvasCache = new Map<string, HTMLCanvasElement>();
const contourCache = new Map<string, Array<{ x: number; y: number }>>();
const multiShapeCache = new Map<string, LogoContourLoop[]>();

/**
 * Loads character artwork onto a crisp 256x256 offscreen canvas (cached).
 * Uses the user's original Google Drive URL via wsrv.nl CORS proxy first (matching google.html),
 * with graceful fallback to built-in SVG if offline.
 */
export function renderCharacterCanvas(char: CharacterDef): Promise<HTMLCanvasElement> {
  if (char.customCanvas) return Promise.resolve(char.customCanvas);

  const cached = canvasCache.get(char.id);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

    const drawToCanvas = (img: HTMLImageElement) => {
      const scale = Math.min(256 / img.width, 256 / img.height) * 0.9;
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.clearRect(0, 0, 256, 256);
      ctx.drawImage(img, (256 - w) / 2, (256 - h) / 2, w, h);
      canvasCache.set(char.id, canvas);
      resolve(canvas);
    };

    const loadFallbackSvg = () => {
      if (char.svgMarkup) {
        const svgImg = new Image();
        svgImg.onload = () => drawToCanvas(svgImg);
        svgImg.onerror = () => {
          drawFallbackBadge(ctx, char.name.slice(0, 2).toUpperCase(), char.primaryColor, char.accentColor);
          canvasCache.set(char.id, canvas);
          resolve(canvas);
        };
        svgImg.src = svgToDataUrl(char.svgMarkup);
      } else {
        drawFallbackBadge(ctx, char.name.slice(0, 2).toUpperCase(), char.primaryColor, char.accentColor);
        canvasCache.set(char.id, canvas);
        resolve(canvas);
      }
    };

    const primarySrc = char.imageUrl
      ? char.imageUrl.startsWith('http')
        ? `https://wsrv.nl/?url=${encodeURIComponent(char.imageUrl)}`
        : char.imageUrl
      : char.customDataUrl ?? '';

    if (!primarySrc) {
      loadFallbackSvg();
      return;
    }

    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => drawToCanvas(img);
    img.onerror = () => loadFallbackSvg();
    img.src = primarySrc;
  });
}

function drawFallbackBadge(ctx: CanvasRenderingContext2D, text: string, bg: string, stroke: string): void {
  ctx.beginPath();
  for (let i = 0; i < 24; i++) {
    const r = i % 2 === 0 ? 116 : 96;
    const a = (i / 24) * Math.PI * 2;
    const x = 128 + Math.cos(a) * r;
    const y = 128 + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.font = 'bold 72px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 134);
}

/**
 * Extracts a smooth, normalized [-1, 1] outer radial silhouette from a 256x256 canvas.
 */
export function extractSmoothContour(canvas: HTMLCanvasElement, cacheKey?: string): Array<{ x: number; y: number }> {
  if (cacheKey && contourCache.has(cacheKey)) {
    return contourCache.get(cacheKey)!;
  }

  const size = canvas.width;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const data = ctx.getImageData(0, 0, size, size).data;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = size / 2 - 2;
  const samples = 96;
  const rawRadii = new Float32Array(samples);

  for (let i = 0; i < samples; i++) {
    const angle = (i / samples) * Math.PI * 2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let hitR = 0;
    for (let r = maxR; r > 4; r -= 1.5) {
      const px = Math.round(cx + dx * r);
      const py = Math.round(cy + dy * r);
      if (px >= 0 && px < size && py >= 0 && py < size) {
        if (data[(py * size + px) * 4 + 3] > 42) {
          hitR = r;
          break;
        }
      }
    }
    rawRadii[i] = hitR > 0 ? hitR / (size / 2) : 0.35;
  }

  // Light 3-tap circular smoothing to avoid pixel staircase jaggedness while keeping sharp tips
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < samples; i++) {
    const prev = rawRadii[(i - 1 + samples) % samples];
    const curr = rawRadii[i];
    const next = rawRadii[(i + 1) % samples];
    const smoothedR = Math.max(0.28, Math.min(1.0, prev * 0.2 + curr * 0.6 + next * 0.2));
    const angle = (i / samples) * Math.PI * 2;
    points.push({
      x: Math.cos(angle) * smoothedR,
      y: -Math.sin(angle) * smoothedR, // flip Y for Three.js Shape space
    });
  }

  if (cacheKey) contourCache.set(cacheKey, points);
  return points;
}

/**
 * Extracts exact multi-island outer contours AND interior transparent holes from a canvas
 * using Marching Squares + Chaikin smoothing + Douglas-Peucker simplification.
 * Produces real 3D hollow cutouts for logos like Google "G", Drive, NotebookLM, Gmail, Photos, etc.!
 */
export function extractLogoShapes(canvas: HTMLCanvasElement, cacheKey?: string): LogoContourLoop[] {
  if (cacheKey && multiShapeCache.has(cacheKey)) {
    return multiShapeCache.get(cacheKey)!;
  }

  const srcSize = canvas.width;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const srcData = ctx.getImageData(0, 0, srcSize, srcSize).data;

  // Downsample alpha to a clean 96x96 padded binary grid (1-cell zero border guarantees closed loops)
  const N = 96;
  const W = N + 2;
  const grid = new Uint8Array(W * W);
  const scale = srcSize / N;

  for (let y = 0; y < N; y++) {
    const sy = Math.min(srcSize - 1, Math.floor((y + 0.5) * scale));
    for (let x = 0; x < N; x++) {
      const sx = Math.min(srcSize - 1, Math.floor((x + 0.5) * scale));
      if (srcData[(sy * srcSize + sx) * 4 + 3] > 96) {
        grid[(y + 1) * W + (x + 1)] = 1;
      }
    }
  }

  // Exact integer-keyed Marching Squares directed edge map (solid on right in screen coords)
  const stride = W * 2 + 4;
  const keyOf = (ix: number, iy: number) => iy * stride + ix;
  const nextMap = new Map<number, number[]>();

  const addSeg = (x1: number, y1: number, x2: number, y2: number) => {
    const k1 = keyOf(x1, y1);
    const k2 = keyOf(x2, y2);
    const list = nextMap.get(k1);
    if (list) list.push(k2);
    else nextMap.set(k1, [k2]);
  };

  for (let y = 0; y < W - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const tl = grid[y * W + x];
      const tr = grid[y * W + (x + 1)];
      const br = grid[(y + 1) * W + (x + 1)];
      const bl = grid[(y + 1) * W + x];
      const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (code === 0 || code === 15) continue;

      const tx = x * 2 + 1, ty = y * 2;
      const rx = x * 2 + 2, ry = y * 2 + 1;
      const bx = x * 2 + 1, by = y * 2 + 2;
      const lx = x * 2,     ly = y * 2 + 1;

      switch (code) {
        case 1:  addSeg(lx, ly, bx, by); break;
        case 2:  addSeg(bx, by, rx, ry); break;
        case 3:  addSeg(lx, ly, rx, ry); break;
        case 4:  addSeg(rx, ry, tx, ty); break;
        case 5:  addSeg(rx, ry, tx, ty); addSeg(lx, ly, bx, by); break;
        case 6:  addSeg(bx, by, tx, ty); break;
        case 7:  addSeg(lx, ly, tx, ty); break;
        case 8:  addSeg(tx, ty, lx, ly); break;
        case 9:  addSeg(tx, ty, bx, by); break;
        case 10: addSeg(tx, ty, lx, ly); addSeg(bx, by, rx, ry); break;
        case 11: addSeg(tx, ty, rx, ry); break;
        case 12: addSeg(rx, ry, lx, ly); break;
        case 13: addSeg(rx, ry, bx, by); break;
        case 14: addSeg(bx, by, lx, ly); break;
      }
    }
  }

  // Trace all closed directed loops
  const rawLoops: Array<Array<{ x: number; y: number }>> = [];
  for (const [startKey, targets] of nextMap) {
    while (targets.length > 0) {
      const loop: Array<{ x: number; y: number }> = [];
      let curr = startKey;
      let guard = 0;
      while (guard++ < 10000) {
        const iy = Math.floor(curr / stride);
        const ix = curr - iy * stride;
        // Map doubled grid coords [2..2*N+2] back to normalized Three.js Shape [-1, 1] with Y flipped up
        const nx = ((ix / 2 - 1) / N) * 2 - 1;
        const ny = -(((iy / 2 - 1) / N) * 2 - 1);
        loop.push({ x: nx, y: ny });

        const list = nextMap.get(curr);
        if (!list || list.length === 0) break;
        const next = list.pop()!;
        if (next === startKey) break;
        curr = next;
      }
      if (loop.length >= 4) rawLoops.push(loop);
    }
  }

  // Smooth, simplify, and collect all valid closed loops (discarding sub-pixel dust)
  const validLoops: Array<{ pts: Array<{ x: number; y: number }>; absArea: number }> = [];

  for (const raw of rawLoops) {
    const smoothed = chaikinClosed(chaikinClosed(raw));
    const simplified = simplifyClosedRdp(smoothed, 0.009);
    const cleaned = pruneDegenerateVertices(simplified);
    if (cleaned.length < 3) continue;
    const absArea = Math.abs(signedPolygonArea(cleaned));
    if (absArea < 0.002) continue;
    validLoops.push({ pts: cleaned, absArea });
  }

  // Sort largest-first so containment nesting is strictly hierarchical
  validLoops.sort((a, b) => b.absArea - a.absArea);

  // Even-Odd Containment Depth Classification (100% immune to winding sign flips!):
  // depth 0, 2, 4... = Solid Outer Shape (normalized to CCW: signedArea > 0)
  // depth 1, 3, 5... = Interior Hole of its immediate parent outer shape (normalized to CW: signedArea < 0)
  const loopDepth = new Int32Array(validLoops.length);
  const immediateParent = new Int32Array(validLoops.length).fill(-1);

  for (let i = 0; i < validLoops.length; i++) {
    const sample = validLoops[i].pts[0];
    let depth = 0;
    let parentIdx = -1;
    // Scan larger loops (j < i); the LAST (smallest) enclosing loop is the immediate parent
    for (let j = 0; j < i; j++) {
      if (pointInPolygon(sample, validLoops[j].pts)) {
        depth++;
        parentIdx = j;
      }
    }
    loopDepth[i] = depth;
    immediateParent[i] = parentIdx;
  }

  const outerIndexToResult = new Map<number, number>();
  const result: LogoContourLoop[] = [];

  for (let i = 0; i < validLoops.length; i++) {
    const pts = [...validLoops[i].pts];
    const area = signedPolygonArea(pts);

    if (loopDepth[i] % 2 === 0) {
      // Solid outer contour -> must be CCW (area > 0) for THREE.Shape
      if (area < 0) pts.reverse();
      outerIndexToResult.set(i, result.length);
      result.push({ outer: pts, holes: [] });
    } else {
      // Interior transparent hole -> must be CW (area < 0) for THREE.Shape.holes
      if (area > 0) pts.reverse();
      const parentLoopIdx = immediateParent[i];
      const resIdx = outerIndexToResult.get(parentLoopIdx);
      if (resIdx !== undefined) {
        result[resIdx].holes.push(pts);
      }
    }
  }

  // Fallback to radial contour if nothing was extracted
  if (result.length === 0) {
    result.push({ outer: extractSmoothContour(canvas, cacheKey), holes: [] });
  }

  if (cacheKey) multiShapeCache.set(cacheKey, result);
  return result;
}

/**
 * Creates a color-padded (edge-dilated) opaque canvas from a transparent PNG canvas so WebGL
 * bilinear filtering along 3D carved edges NEVER bleeds transparent black (0,0,0,0) fringes.
 */
export function createPaddedTextureCanvas(srcCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const size = srcCanvas.width;
  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(srcCanvas, 0, 0);

  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;

  // Track which pixels hold valid RGB colors
  let filled = new Uint8Array(size * size);
  for (let p = 0; p < size * size; p++) {
    const idx = p * 4;
    if (d[idx + 3] >= 64) {
      // Un-premultiply blend against white for clean bright semi-transparent fringes
      const a = d[idx + 3] / 255;
      d[idx] = Math.round(d[idx] * a + 255 * (1 - a));
      d[idx + 1] = Math.round(d[idx + 1] * a + 255 * (1 - a));
      d[idx + 2] = Math.round(d[idx + 2] * a + 255 * (1 - a));
      d[idx + 3] = 255;
      filled[p] = 1;
    }
  }

  // 5-pass neighbor color bleed outward into transparent rim pixels
  for (let pass = 0; pass < 5; pass++) {
    const nextFilled = new Uint8Array(filled);
    const nextData = new Uint8ClampedArray(d);
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const p = y * size + x;
        if (filled[p]) continue;
        let r = 0, g = 0, b = 0, c = 0;
        const neighbors = [p - 1, p + 1, p - size, p + size];
        for (const np of neighbors) {
          if (filled[np]) {
            const nIdx = np * 4;
            r += d[nIdx];
            g += d[nIdx + 1];
            b += d[nIdx + 2];
            c++;
          }
        }
        if (c > 0) {
          const idx = p * 4;
          nextData[idx] = Math.round(r / c);
          nextData[idx + 1] = Math.round(g / c);
          nextData[idx + 2] = Math.round(b / c);
          nextData[idx + 3] = 255;
          nextFilled[p] = 1;
        }
      }
    }
    d.set(nextData);
    filled = nextFilled;
  }

  // Fill any remaining far-background transparent pixels with pure white (never black!)
  for (let p = 0; p < size * size; p++) {
    if (!filled[p]) {
      const idx = p * 4;
      d[idx] = 255;
      d[idx + 1] = 255;
      d[idx + 2] = 255;
      d[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return out;
}

function signedPolygonArea(pts: Array<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function pointInPolygon(pt: { x: number; y: number }, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function chaikinClosed(pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  const n = pts.length;
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
    out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
  }
  return out;
}

function simplifyClosedRdp(pts: Array<{ x: number; y: number }>, eps: number): Array<{ x: number; y: number }> {
  if (pts.length <= 4) return pts;
  // Split at the two farthest points so closed-loop simplification preserves both extremes
  let maxDistSq = -1;
  let splitIdx = 1;
  const p0 = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i].x - p0.x) ** 2 + (pts[i].y - p0.y) ** 2;
    if (d > maxDistSq) {
      maxDistSq = d;
      splitIdx = i;
    }
  }
  const part1 = rdpOpen(pts.slice(0, splitIdx + 1), eps);
  const part2 = rdpOpen([...pts.slice(splitIdx), pts[0]], eps);
  return [...part1.slice(0, -1), ...part2.slice(0, -1)];
}

function rdpOpen(pts: Array<{ x: number; y: number }>, eps: number): Array<{ x: number; y: number }> {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const lenSq = dx * dx + dy * dy;

  let maxDist = 0;
  let maxIdx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    let dist: number;
    if (lenSq < 1e-12) {
      dist = Math.hypot(pts[i].x - first.x, pts[i].y - first.y);
    } else {
      dist = Math.abs(dy * pts[i].x - dx * pts[i].y + last.x * first.y - last.y * first.x) / Math.sqrt(lenSq);
    }
    if (dist > maxDist) {
      maxDist = dist;
      maxIdx = i;
    }
  }

  if (maxDist > eps) {
    const left = rdpOpen(pts.slice(0, maxIdx + 1), eps);
    const right = rdpOpen(pts.slice(maxIdx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function pruneDegenerateVertices(pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  const minDistSq = 0.012 * 0.012;
  for (const p of pts) {
    if (out.length === 0) {
      out.push(p);
    } else {
      const prev = out[out.length - 1];
      if ((p.x - prev.x) ** 2 + (p.y - prev.y) ** 2 >= minDistSq) {
        out.push(p);
      }
    }
  }
  // Remove closing duplicate if too close to start
  while (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if ((first.x - last.x) ** 2 + (first.y - last.y) ** 2 < minDistSq) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

/**
 * Processes an uploaded user image:
 * 1) Optional automatic flood-fill background removal from corners (with adjustable tolerance)
 * 2) Extracts smooth silhouette contour
 * 3) Runs Shape-to-Stats analysis (area -> weight, spikiness -> attack, symmetry -> stamina/defense)
 * 4) Extracts dominant & accent colors for 3D lighting/blade ring
 */
export function processCustomImage(
  img: HTMLImageElement,
  removeBg: boolean,
  tolerance: number // 0..95
): ProcessedImageResult {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const scale = Math.min(size / img.width, size / img.height) * 0.88;
  const drawW = img.width * scale;
  const drawH = img.height * scale;
  const ox = (size - drawW) / 2;
  const oy = (size - drawH) / 2;
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(img, ox, oy, drawW, drawH);

  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;

  // Detect whether image already has meaningful transparency
  let transparentCorners = 0;
  const cornerCoords = [
    [Math.max(0, Math.floor(ox) + 2), Math.max(0, Math.floor(oy) + 2)],
    [Math.min(size - 1, Math.ceil(ox + drawW) - 3), Math.max(0, Math.floor(oy) + 2)],
    [Math.max(0, Math.floor(ox) + 2), Math.min(size - 1, Math.ceil(oy + drawH) - 3)],
    [Math.min(size - 1, Math.ceil(ox + drawW) - 3), Math.min(size - 1, Math.ceil(oy + drawH) - 3)],
  ];
  for (const [cx, cy] of cornerCoords) {
    if (d[(cy * size + cx) * 4 + 3] < 40) transparentCorners++;
  }

  if (removeBg && transparentCorners < 3 && tolerance > 0) {
    floodFillRemoveBackground(d, size, cornerCoords, tolerance);
    ctx.putImageData(imgData, 0, 0);
  }

  // Re-center cropped opaque bounding box so the spinning top is balanced
  const cropped = recenterOpaqueContent(canvas);
  const contour = extractSmoothContour(cropped);
  const analysis = analyzeShapeAndColors(cropped, contour);

  return {
    canvas: cropped,
    dataUrl: cropped.toDataURL('image/png'),
    contour,
    ...analysis,
  };
}

function floodFillRemoveBackground(
  data: Uint8ClampedArray,
  size: number,
  seeds: number[][],
  tolerance: number
): void {
  const visited = new Uint8Array(size * size);
  const tolSq = (tolerance * 2.55) ** 2 * 3;
  const featherSq = ((tolerance + 14) * 2.55) ** 2 * 3;

  // Sample average corner background color
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgCount = 0;
  for (const [sx, sy] of seeds) {
    const idx = (sy * size + sx) * 4;
    if (data[idx + 3] > 128) {
      bgR += data[idx];
      bgG += data[idx + 1];
      bgB += data[idx + 2];
      bgCount++;
    }
  }
  if (bgCount === 0) return;
  bgR /= bgCount;
  bgG /= bgCount;
  bgB /= bgCount;

  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;

  // Seed entire perimeter of drawn canvas
  for (let x = 0; x < size; x++) {
    for (const y of [0, size - 1]) {
      const p = y * size + x;
      if (!visited[p]) {
        visited[p] = 1;
        queue[tail++] = p;
      }
    }
  }
  for (let y = 1; y < size - 1; y++) {
    for (const x of [0, size - 1]) {
      const p = y * size + x;
      if (!visited[p]) {
        visited[p] = 1;
        queue[tail++] = p;
      }
    }
  }
  for (const [sx, sy] of seeds) {
    const p = sy * size + sx;
    if (!visited[p]) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  }

  while (head < tail) {
    const p = queue[head++];
    const idx = p * 4;
    const alpha = data[idx + 3];

    if (alpha > 10) {
      const dr = data[idx] - bgR;
      const dg = data[idx + 1] - bgG;
      const db = data[idx + 2] - bgB;
      const distSq = dr * dr + dg * dg + db * db;

      if (distSq > featherSq) {
        continue; // hit foreground edge
      }
      if (distSq <= tolSq) {
        data[idx + 3] = 0;
      } else {
        // Soft anti-aliased edge feathering
        const t = (distSq - tolSq) / Math.max(1, featherSq - tolSq);
        data[idx + 3] = Math.round(alpha * t);
        continue;
      }
    }

    const x = p % size;
    const y = (p - x) / size;
    if (x > 0) {
      const n = p - 1;
      if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
    }
    if (x < size - 1) {
      const n = p + 1;
      if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
    }
    if (y > 0) {
      const n = p - size;
      if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
    }
    if (y < size - 1) {
      const n = p + size;
      if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
    }
  }
}

function recenterOpaqueContent(srcCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const size = srcCanvas.width;
  const ctx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  const d = ctx.getImageData(0, 0, size, size).data;
  let minX = size, minY = size, maxX = 0, maxY = 0;
  let opaqueCount = 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (d[(y * size + x) * 4 + 3] > 35) {
        opaqueCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (opaqueCount < 100) return srcCanvas;

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const outCtx = out.getContext('2d', { willReadFrequently: true })!;
  const scale = Math.min((size * 0.86) / bw, (size * 0.86) / bh);
  const nw = bw * scale;
  const nh = bh * scale;
  outCtx.drawImage(srcCanvas, minX, minY, bw, bh, (size - nw) / 2, (size - nh) / 2, nw, nh);
  return out;
}

function analyzeShapeAndColors(
  canvas: HTMLCanvasElement,
  contour: Array<{ x: number; y: number }>
): Omit<ProcessedImageResult, 'canvas' | 'dataUrl' | 'contour'> {
  const size = canvas.width;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const d = ctx.getImageData(0, 0, size, size).data;

  // 1. Area ratio + vibrant dominant color sampling
  let opaquePixels = 0;
  let sumR = 0, sumG = 0, sumB = 0, colorWeight = 0;
  let bestSat = -1;
  let vibrantRgb: [number, number, number] = [66, 133, 244];

  for (let i = 0; i < d.length; i += 16) { // step 4 pixels for fast analysis
    const a = d[i + 3];
    if (a > 60) {
      opaquePixels++;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const w = 0.2 + sat * 2.5;
      sumR += r * w;
      sumG += g * w;
      sumB += b * w;
      colorWeight += w;
      if (sat > bestSat && maxC > 70) {
        bestSat = sat;
        vibrantRgb = [r, g, b];
      }
    }
  }

  const areaRatio = Math.min(1, (opaquePixels * 4) / (size * size * 0.72));

  // 2. Spikiness (radial variance & gradient roughness) & symmetry
  const n = contour.length;
  const radii = contour.map((p) => Math.hypot(p.x, p.y));
  const meanR = radii.reduce((a, b) => a + b, 0) / n;

  let variance = 0;
  let edgeDiff = 0;
  let symError = 0;
  for (let i = 0; i < n; i++) {
    variance += (radii[i] - meanR) ** 2;
    edgeDiff += Math.abs(radii[i] - radii[(i + 1) % n]);
    symError += Math.abs(radii[i] - radii[(i + n / 2) % n]);
  }
  const stdDev = Math.sqrt(variance / n);
  const spikiness = Math.min(1, stdDev * 4.5 + (edgeDiff / n) * 9.0);
  const symmetry = Math.max(0, Math.min(1, 1 - (symError / n) * 3.8));

  // Map physical shape features to balanced Beyblade stats (total budget ~305-330)
  const attack = Math.round(58 + spikiness * 38);
  const weight = Math.round(58 + areaRatio * 36);
  const stamina = Math.round(56 + symmetry * 38 - spikiness * 8);
  const defense = Math.round(56 + (areaRatio * 0.55 + symmetry * 0.45) * 36);

  const clampStat = (v: number) => Math.max(48, Math.min(98, v));
  const stats: TopStats = {
    attack: clampStat(attack),
    defense: clampStat(defense),
    stamina: clampStat(stamina),
    weight: clampStat(weight),
  };

  let suggestedType: TopType = 'balance';
  if (stats.attack >= stats.defense + 6 && stats.attack >= stats.stamina + 4) {
    suggestedType = 'attack';
  } else if (stats.defense >= stats.attack + 5 && stats.weight >= 76) {
    suggestedType = 'defense';
  } else if (stats.stamina >= stats.attack + 5) {
    suggestedType = 'stamina';
  }

  const bladeMap: Record<TopType, BladeStyle> = {
    attack: 'shark',
    defense: 'shield',
    stamina: 'ring',
    balance: 'star',
  };

  const domRgb: [number, number, number] =
    bestSat > 0.35
      ? vibrantRgb
      : colorWeight > 0
      ? [Math.round(sumR / colorWeight), Math.round(sumG / colorWeight), Math.round(sumB / colorWeight)]
      : [66, 133, 244];

  const dominantColor = rgbToHex(domRgb[0], domRgb[1], domRgb[2]);
  const accentColor = rgbToHex(
    Math.min(255, domRgb[0] + 65),
    Math.min(255, domRgb[1] + 65),
    Math.min(255, domRgb[2] + 65)
  );

  // Asymmetric / sharp shapes lean right-spin; sleek high-symmetry custom shapes can be left-spin
  const suggestedSpin: SpinDirection = symmetry > 0.84 && spikiness < 0.38 ? -1 : 1;

  return {
    stats,
    suggestedType,
    suggestedSpin,
    suggestedBlade: bladeMap[suggestedType],
    dominantColor,
    accentColor,
    shapeReport: {
      areaRatio,
      spikiness,
      symmetry,
    },
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * Builds a playable CharacterDef from processed custom image analysis.
 */
export function buildCustomCharacter(
  name: string,
  processed: ProcessedImageResult,
  chosenType: TopType,
  spinDir: SpinDirection
): CharacterDef {
  return {
    id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || '自訂陀螺',
    type: chosenType,
    spinDir,
    primaryColor: processed.dominantColor,
    accentColor: processed.accentColor,
    bladeStyle: processed.suggestedBlade,
    stats: { ...processed.stats },
    ultimate: { ...CUSTOM_ULTIMATES[chosenType], color: processed.dominantColor },
    customCanvas: processed.canvas,
    customDataUrl: processed.dataUrl,
    contourPoints: processed.contour,
    isCustom: true,
  };
}
