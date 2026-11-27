export type SpinDirection = 1 | -1; // 1 = 右旋 (順時針), -1 = 左旋 (逆時針)

export type TopType = 'attack' | 'defense' | 'stamina' | 'balance';

export type ArenaId = 'googleplex' | 'cyber' | 'olympus';

export type ControlMode = 'p1_vs_ai' | 'p1_vs_p2' | 'ai_vs_ai' | 'remote';

export type MatchFormat = '3v3' | '1v1';

export type GamePhase = 'MENU' | 'LAUNCH' | 'PLAYING' | 'ROUND_TRANSITION' | 'GAMEOVER';

export type FinishType = 'BURST' | 'OVER' | 'XTREME' | 'SPIN' | 'DRAW';

export type CameraMode = 'dynamic' | 'topdown' | 'cinematic';

export type BladeStyle = 'shark' | 'star' | 'tri' | 'hex' | 'shield' | 'ring' | 'wing' | 'gear';

export type UltimateId =
  | 'chrome_ram'
  | 'youtube_algo'
  | 'gemini_nova'
  | 'android_overclock'
  | 'play_break'
  | 'auth_2fa'
  | 'drive_anchor'
  | 'cloud_absorb'
  | 'sheets_matrix'
  | 'gmail_endless'
  | 'calendar_slow'
  | 'keep_drain'
  | 'photos_shutter'
  | 'search_lucky'
  | 'maps_reroute'
  | 'translate_mirror'
  | 'meet_mute'
  | 'docs_phantom'
  | 'custom_attack'
  | 'custom_defense'
  | 'custom_stamina'
  | 'custom_balance';

export interface TopStats {
  attack: number;  // 1-100
  defense: number; // 1-100
  stamina: number; // 1-100
  weight: number;  // 1-100
}

export interface UltimateDef {
  id: UltimateId;
  name: string;
  effect: string;
  duration: number; // seconds (0 = instant burst effect)
  color: string;
}

export interface CharacterDef {
  id: string;
  name: string;
  type: TopType;
  spinDir: SpinDirection;
  primaryColor: string;
  accentColor: string;
  bladeStyle: BladeStyle;
  stats: TopStats;
  ultimate: UltimateDef;
  imageUrl?: string;
  svgMarkup?: string;
  customCanvas?: HTMLCanvasElement;
  customDataUrl?: string;
  contourPoints?: Array<{ x: number; y: number }>;
  isCustom?: boolean;
}

export interface PocketArc {
  startAngle: number; // radians
  endAngle: number;   // radians
  isXtreme?: boolean;
}

export interface ArenaConfig {
  id: ArenaId;
  name: string;
  tag: string;
  uiTheme: 'light' | 'dark';
  bgColor: string;
  fogColor: string;
  fogDensity: number;
  bowlColorA: string;
  bowlColorB: string;
  rimColor: string;
  accentColors: string[];
  bloomStrength: number;
  bloomThreshold: number;
  bloomRadius: number;
  arenaRadius: number;
  bowlDepth: number;
  bowlExponent: number;
  hasWall: boolean;
  wallHeight: number;
  pockets: PocketArc[];
  hasXDashRail: boolean;
  xDashRadius: number;
  hasDualVortex: boolean;
  floorFriction: number;
}

export interface PlayerInput {
  moveX: number; // -1..1
  moveZ: number; // -1..1
  dash: boolean;
  ult: boolean;
}

export interface LaunchConfig {
  power: number;      // 0.45..1.18
  isPerfect: boolean;
  stance: 'outer' | 'inner';
  locked: boolean;
}

export interface ActiveTopState {
  player: 1 | 2;
  char: CharacterDef;
  // Spatial kinematics
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  // Rotation & gyroscopic attitude
  spinAngle: number;
  rpm: number;       // 0..10000 display scale, physical rad/s derived
  maxRpm: number;
  spinDir: SpinDirection;
  tiltX: number;     // radians
  tiltZ: number;     // radians
  wobblePhase: number;
  // Combat metrics
  hp: number;
  maxHp: number;
  dashEnergy: number; // 0..100
  ultGauge: number;   // 0..100
  radius: number;
  mass: number;
  // Active states / buffs
  ultActiveTime: number;
  ultMaxDuration: number;
  dashBurstTime: number;
  dashCooldown: number;
  xDashTime: number;
  xDashDir: number; // 1 or -1 around perimeter
  xDashCooldown: number;
  stunTime: number;
  slowTime: number;
  guaranteedCrit: boolean;
  comboCount: number;
  comboTimer: number;
  algoHitsLeft: number;
  algoHitTimer: number;
  grounded: boolean;
  inPocket: boolean;
  alive: boolean;
  scaleMultiplier: number;
  hitRadiusBonus: number;
}

export interface CollisionEvent {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  impact: number;
  dmg1: number;
  dmg2: number;
  isCrit1: boolean;
  isCrit2: boolean;
  isXDash: boolean;
  spinSteal: number; // positive = P1 stole from P2, negative = P2 stole from P1
  blocked1: boolean;
  blocked2: boolean;
}

export interface WallHitEvent {
  player: 1 | 2;
  x: number;
  y: number;
  z: number;
  speed: number;
  triggeredXDash: boolean;
}

export interface TopBattleContribution {
  charId: string;
  charName: string;
  player: 1 | 2;
  damageDealt: number;
  kos: number;
  crits: number;
  ultsUsed: number;
  xDashes: number;
}

export interface MatchStats {
  winner: 0 | 1 | 2;
  p1Name: string;
  p2Name: string;
  arenaId: ArenaId;
  arenaName: string;
  format: MatchFormat;
  controlMode: ControlMode;
  durationSeconds: number;
  totalCollisions: number;
  maxSingleHit: number;
  maxSingleHitBy: string;
  maxCombo: number;
  p1Score: number;
  p2Score: number;
  finishes: Array<{
    round: number;
    winner: 0 | 1 | 2;
    type: FinishType;
    winnerTop: string;
    loserTop: string;
  }>;
  contributions: TopBattleContribution[];
  mvp: TopBattleContribution | null;
}

export interface SavedProfile {
  p1Name: string;
  p2Name: string;
  preferredArena: ArenaId;
  preferredFormat: MatchFormat;
  preferredControl: ControlMode;
  sfxVolume: number;
  bgmVolume: number;
  sfxMuted: boolean;
  bgmMuted: boolean;
  totalMatches: number;
  p1Wins: number;
  p2Wins: number;
  charWins: Record<string, number>;
  charPicks: Record<string, number>;
}
