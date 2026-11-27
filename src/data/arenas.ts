import type { ArenaConfig, ArenaId } from '../types';

export const ARENAS: Record<ArenaId, ArenaConfig> = {
  googleplex: {
    id: 'googleplex',
    name: 'Googleplex 明亮齒輪館',
    tag: 'X-DASH 齒軌 ＋ 雙淘汰口',
    uiTheme: 'light',
    bgColor: '#eef3fb',
    fogColor: '#eef3fb',
    fogDensity: 0.002,
    bowlColorA: '#ffffff',
    bowlColorB: '#e2e8f0',
    rimColor: '#4285F4',
    accentColors: ['#4285F4', '#EA4335', '#FBBC05', '#34A853'],
    bloomStrength: 0.26,
    bloomThreshold: 1.15,
    bloomRadius: 0.24,
    arenaRadius: 20,
    bowlDepth: 3.6,
    bowlExponent: 2.1,
    hasWall: true,
    wallHeight: 3.2,
    pockets: [
      // Left and right knockout pockets
      { startAngle: Math.PI - 0.25, endAngle: Math.PI + 0.25, isXtreme: false },
      { startAngle: -0.25, endAngle: 0.25, isXtreme: true },
    ],
    hasXDashRail: true,
    xDashRadius: 17.8,
    hasDualVortex: false,
    floorFriction: 0.06,
  },
  cyber: {
    id: 'cyber',
    name: 'Cyber 暗夜核心',
    tag: '霓虹輝光 ＋ 雙漩渦加速帶',
    uiTheme: 'dark',
    bgColor: '#050814',
    fogColor: '#050814',
    fogDensity: 0.003,
    bowlColorA: '#0b1224',
    bowlColorB: '#111c38',
    rimColor: '#00f0ff',
    accentColors: ['#00f0ff', '#ff2a85', '#7c3aed', '#22d3ee'],
    bloomStrength: 0.45,
    bloomThreshold: 1.02,
    bloomRadius: 0.34,
    arenaRadius: 20,
    bowlDepth: 3.8,
    bowlExponent: 2.2,
    hasWall: true,
    wallHeight: 2.9,
    pockets: [
      { startAngle: 0.36, endAngle: 0.72, isXtreme: false },
      { startAngle: (Math.PI * 2) / 3 + 0.36, endAngle: (Math.PI * 2) / 3 + 0.72, isXtreme: true },
      { startAngle: (Math.PI * 4) / 3 + 0.36, endAngle: (Math.PI * 4) / 3 + 0.72, isXtreme: false },
    ],
    hasXDashRail: false,
    xDashRadius: 17.6,
    hasDualVortex: true,
    floorFriction: 0.052,
  },
  olympus: {
    id: 'olympus',
    name: 'Olympus 懸崖生死台',
    tag: '無護欄高台 ＋ 極限擊飛',
    uiTheme: 'dark',
    bgColor: '#1a0e16',
    fogColor: '#241219',
    fogDensity: 0.0028,
    bowlColorA: '#291c22',
    bowlColorB: '#3b2420',
    rimColor: '#f59e0b',
    accentColors: ['#f59e0b', '#fb7185', '#fde047', '#f97316'],
    bloomStrength: 0.36,
    bloomThreshold: 1.08,
    bloomRadius: 0.3,
    arenaRadius: 19.2,
    bowlDepth: 3.2,
    bowlExponent: 2.05,
    hasWall: false,
    wallHeight: 0,
    pockets: [],
    hasXDashRail: false,
    xDashRadius: 17,
    hasDualVortex: false,
    floorFriction: 0.065,
  },
};

export const ARENA_LIST: ArenaConfig[] = [
  ARENAS.googleplex,
  ARENAS.cyber,
  ARENAS.olympus,
];

/**
 * Computes exact curved bowl floor height y(r) for any radial distance r from center.
 */
export function getBowlHeight(arena: ArenaConfig, r: number): number {
  const norm = Math.min(r / arena.arenaRadius, 1.05);
  return arena.bowlDepth * Math.pow(norm, arena.bowlExponent);
}

/**
 * Computes radial slope dy/dr for smooth bowl gravity & surface normal tilt.
 */
export function getBowlSlope(arena: ArenaConfig, r: number): number {
  if (r < 0.01) return 0;
  const norm = Math.min(r / arena.arenaRadius, 1.0);
  return (
    (arena.bowlDepth * arena.bowlExponent / arena.arenaRadius) *
    Math.pow(norm, arena.bowlExponent - 1)
  );
}

/**
 * Checks whether angle theta (radians) falls inside an open knockout pocket.
 */
export function getPocketAtAngle(arena: ArenaConfig, angle: number): { inPocket: boolean; isXtreme: boolean } {
  if (!arena.hasWall) return { inPocket: true, isXtreme: true };
  // Normalize angle to [0, 2*PI)
  const twoPi = Math.PI * 2;
  const a = ((angle % twoPi) + twoPi) % twoPi;

  for (const p of arena.pockets) {
    const start = ((p.startAngle % twoPi) + twoPi) % twoPi;
    const end = ((p.endAngle % twoPi) + twoPi) % twoPi;
    const inside = start <= end ? a >= start && a <= end : a >= start || a <= end;
    if (inside) {
      return { inPocket: true, isXtreme: Boolean(p.isXtreme) };
    }
  }
  return { inPocket: false, isXtreme: false };
}
