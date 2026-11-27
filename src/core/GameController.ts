import * as THREE from 'three';
import type {
  ActiveTopState,
  ArenaConfig,
  ArenaId,
  CameraMode,
  CharacterDef,
  CollisionEvent,
  ControlMode,
  FinishType,
  GamePhase,
  LaunchConfig,
  MatchFormat,
  MatchStats,
  PlayerInput,
  TopBattleContribution,
  WallHitEvent,
} from '../types';
import { ARENAS } from '../data/arenas';
import { CHARACTERS, getCharacterById, svgToDataUrl } from '../data/characters';
import { buildCustomCharacter, processCustomImage, renderCharacterCanvas } from './ImageProcessor';
import { createTopAssembly, detachTopIntoBurstPieces, disposeTopAssembly, type TopVisualAssembly } from './TopFactory';
import { SceneManager } from './SceneManager';
import { VFXManager } from './VFXManager';
import { PhysicsEngine } from './PhysicsEngine';
import { AudioEngine } from './AudioEngine';
import { loadProfile, recordMatchToProfile } from '../utils/Storage';
import { RoomHost } from '../net/RoomHost';
import type { RemotePlayerHudSnapshot, RemoteTeamSlotSummary } from '../net/protocol';

export interface RemoteLobbyState {
  active: boolean;
  roomCode: string;
  error: string;
  p1Connected: boolean;
  p2Connected: boolean;
  p1Ready: boolean;
  p2Ready: boolean;
}

export interface FloatingTextPayload {
  screenX: number;
  screenY: number;
  text: string;
  kind: 'normal' | 'crit' | 'xdash' | 'steal';
}

export interface GameUICallbacks {
  onPhaseChange: (phase: GamePhase) => void;
  onArenaChange: (arena: ArenaConfig) => void;
  onTeamsChanged: () => void;
  onLaunchTick: (p1Cursor: number, p2Cursor: number, l1: LaunchConfig, l2: LaunchConfig) => void;
  onBanner: (main: string, sub: string, color: string) => void;
  onUltCutIn: (player: 1 | 2, char: CharacterDef, iconUrl: string) => void;
  onFloatingText: (payload: FloatingTextPayload) => void;
  onImpactFlash: (color: string, opacity: number) => void;
  onHudUpdate: (
    top1: ActiveTopState | null,
    top2: ActiveTopState | null,
    p1Idx: number,
    p2Idx: number,
    elapsedSec: number
  ) => void;
  onPauseChange: (paused: boolean) => void;
  onCameraModeChange: (mode: CameraMode) => void;
  onMatchFinished: (stats: MatchStats) => void;
  onRemoteLobbyChange: (state: RemoteLobbyState) => void;
}

interface ScheduledTimer {
  remaining: number;
  fn: () => void;
}

export class GameController {
  public sceneManager: SceneManager;
  public vfx: VFXManager;
  public physics: PhysicsEngine;
  public audio: AudioEngine;
  public roomHost: RoomHost;
  private cb: GameUICallbacks;
  private remoteError = '';
  private remoteHudAccum = 0;
  private remoteLaunchAccum = 0;

  public phase: GamePhase = 'MENU';
  public paused = false;
  public arenaId: ArenaId;
  public format: MatchFormat;
  public controlMode: ControlMode;
  public p1Name: string;
  public p2Name: string;

  public p1Team: CharacterDef[] = [];
  public p2Team: CharacterDef[] = [];
  public p1ActiveIdx = 0;
  public p2ActiveIdx = 0;

  // Live Battle Entities
  private top1State: ActiveTopState | null = null;
  private top2State: ActiveTopState | null = null;
  private top1Mesh: TopVisualAssembly | null = null;
  private top2Mesh: TopVisualAssembly | null = null;

  // Menu 3D Showcase Previews (with sequence tokens & dedupe to eliminate async races & hover flicker!)
  private previewMesh1: TopVisualAssembly | null = null;
  private previewMesh2: TopVisualAssembly | null = null;
  private previewCharId1 = '';
  private previewCharId2 = '';
  private previewSeq1 = 0;
  private previewSeq2 = 0;
  private previewYaw1 = 0;
  private previewYaw2 = 0;
  private previewTilt1 = 0.25;
  private previewTilt2 = 0.25;
  private draggingPlayer: 1 | 2 | null = null;
  private dragLastX = 0;
  private dragLastY = 0;

  // Launch mini-game state
  private launchElapsed = 0;
  private launchP1: LaunchConfig = { power: 0.85, isPerfect: false, stance: 'outer', locked: false };
  private launchP2: LaunchConfig = { power: 0.85, isPerfect: false, stance: 'outer', locked: false };
  private countdownStep = -1;

  // Input state
  private keys = new Set<string>();
  private queuedDash: Record<1 | 2, boolean> = { 1: false, 2: false };
  private queuedUlt: Record<1 | 2, boolean> = { 1: false, 2: false };
  private touchMove: Record<1 | 2, { x: number; z: number }> = {
    1: { x: 0, z: 0 },
    2: { x: 0, z: 0 },
  };

  // Match timers & analytics
  private timers: ScheduledTimer[] = [];
  private matchElapsed = 0;
  private roundNumber = 1;
  private totalCollisions = 0;
  private maxSingleHit = 0;
  private maxSingleHitBy = '';
  private maxCombo = 0;
  private p1Score = 0;
  private p2Score = 0;
  private finishes: MatchStats['finishes'] = [];
  private contributions = new Map<string, TopBattleContribution>();
  private roundEndedThisStep = false;
  private roundLosers: Array<{ loser: 1 | 2; type: FinishType }> = [];

  private rafId = 0;
  private lastFrameTime = performance.now();
  private hudAccum = 0;

  constructor(canvasContainer: HTMLElement, callbacks: GameUICallbacks) {
    this.cb = callbacks;
    const profile = loadProfile();

    this.arenaId = profile.preferredArena;
    this.format = profile.preferredFormat;
    this.controlMode = profile.preferredControl;
    this.p1Name = profile.p1Name;
    this.p2Name = profile.p2Name;

    this.sceneManager = new SceneManager(canvasContainer, ARENAS[this.arenaId]);
    this.vfx = new VFXManager(this.sceneManager.scene);
    this.physics = new PhysicsEngine();
    this.audio = new AudioEngine();
    this.audio.configure(profile.sfxVolume, profile.bgmVolume, profile.sfxMuted, profile.bgmMuted);

    this.roomHost = new RoomHost({
      onRoomOpen: () => {
        this.remoteError = '';
        this.emitRemoteLobby();
      },
      onRoomError: (msg) => {
        this.remoteError = msg;
        this.emitRemoteLobby();
      },
      onPlayerConnected: (p, name) => {
        if (p === 1) this.p1Name = name;
        else this.p2Name = name;
        this.audio.playUiClick(820);
        this.roomHost.sendTo(p, {
          type: 'welcome',
          player: p,
          roomCode: this.roomHost.roomCode,
          format: this.format,
          phase: this.phase,
          team: this.serializeTeam(p),
          ready: false,
        });
        this.syncRemoteLobbies();
        this.cb.onTeamsChanged();
        this.emitRemoteLobby();
      },
      onPlayerDisconnected: (p) => {
        this.touchMove[p].x = 0;
        this.touchMove[p].z = 0;
        this.syncRemoteLobbies();
        this.emitRemoteLobby();
      },
      onPlayerRename: (p, name) => {
        if (p === 1) this.p1Name = name;
        else this.p2Name = name;
        this.cb.onTeamsChanged();
        this.syncRemoteLobbies();
        this.emitRemoteLobby();
      },
      onPlayerPickChar: (p, charId) => {
        if (this.phase !== 'MENU') return;
        const char = getCharacterById(charId);
        if (!char) return;
        this.addCharacterToPlayer(p, char);
      },
      onPlayerRemoveSlot: (p, idx) => {
        if (this.phase !== 'MENU') return;
        this.removeCharacterAt(p, idx);
      },
      onPlayerRandomize: (p) => {
        if (this.phase !== 'MENU') return;
        this.randomizeTeam(p);
      },
      onPlayerCustomChar: (p, payload) => {
        if (this.phase !== 'MENU') return;
        const img = new Image();
        img.onload = () => {
          const processed = processCustomImage(img, true, 34);
          const customChar = buildCustomCharacter(
            payload.name,
            processed,
            processed.suggestedType,
            processed.suggestedSpin
          );
          this.addCharacterToPlayer(p, customChar);
        };
        img.src = payload.dataUrl;
      },
      onPlayerReadyToggle: (p, ready) => {
        if (this.phase !== 'MENU') return;
        this.roomHost.setPlayerReady(p, ready);
        this.audio.playUiClick(ready ? 880 : 520);
        this.syncRemoteLobbies();
        this.emitRemoteLobby();
        // Auto-start when BOTH connected phones are ready and teams are full!
        if (
          this.roomHost.isPlayerConnected(1) &&
          this.roomHost.isPlayerConnected(2) &&
          this.roomHost.isPlayerReady(1) &&
          this.roomHost.isPlayerReady(2) &&
          this.canStartMatch()
        ) {
          this.schedule(0.55, () => {
            if (this.phase === 'MENU' && this.canStartMatch()) this.startMatch();
          });
        }
      },
      onPlayerLaunchStance: (p, stance) => this.setLaunchStance(p, stance),
      onPlayerLaunchLock: (p) => this.lockLaunch(p),
      onPlayerMove: (p, x, z) => this.setTouchMove(p, x, z),
      onPlayerDash: (p) => this.triggerTouchDash(p),
      onPlayerUlt: (p) => this.triggerTouchUlt(p),
    });

    this.bindGlobalEvents(canvasContainer);
  }

  public init(): void {
    // Show iconic initial preview tops on pedestals (Chrome vs Gemini!)
    const defaultP1 = CHARACTERS.find((c) => c.id === 'chrome') ?? CHARACTERS[0];
    const defaultP2 = CHARACTERS.find((c) => c.id === 'gemini') ?? CHARACTERS[5];
    void this.setPreviewCharacter(1, defaultP1);
    void this.setPreviewCharacter(2, defaultP2);

    this.cb.onArenaChange(ARENAS[this.arenaId]);
    this.cb.onPhaseChange('MENU');
    this.cb.onTeamsChanged();

    if (this.controlMode === 'remote') {
      this.roomHost.start();
    }
    this.emitRemoteLobby();

    this.lastFrameTime = performance.now();
    this.loop(this.lastFrameTime);
  }

  private bindGlobalEvents(canvasContainer: HTMLElement): void {
    window.addEventListener('resize', () => this.sceneManager.resize());

    window.addEventListener('keydown', (e) => {
      // Ignore keyboard shortcuts while typing in text inputs or dialogs
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const code = e.code;
      this.keys.add(code);

      if (code === 'KeyC' && (this.phase === 'PLAYING' || this.phase === 'ROUND_TRANSITION')) {
        this.cycleCameraMode();
        return;
      }
      if (code === 'KeyP' && (this.phase === 'PLAYING' || this.phase === 'ROUND_TRANSITION')) {
        this.togglePause();
        return;
      }

      if (this.phase === 'LAUNCH') {
        if (code === 'Space' && this.controlMode !== 'ai_vs_ai') {
          e.preventDefault();
          this.lockLaunch(1);
        }
        if (code === 'Enter' && this.controlMode === 'p1_vs_p2') {
          e.preventDefault();
          this.lockLaunch(2);
        }
        return;
      }

      if (this.phase === 'PLAYING' && !this.paused) {
        if (code === 'Space') {
          e.preventDefault();
          if (this.controlMode !== 'ai_vs_ai') this.queuedDash[1] = true;
        }
        if (code === 'KeyE') {
          if (this.controlMode !== 'ai_vs_ai') this.queuedUlt[1] = true;
        }
        if (code === 'ShiftRight' || code === 'ControlRight') {
          if (this.controlMode === 'p1_vs_p2') this.queuedDash[2] = true;
        }
        if (code === 'Enter' || code === 'NumpadEnter') {
          if (this.controlMode === 'p1_vs_p2') this.queuedUlt[2] = true;
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    // 360-degree drag inspection of 3D preview tops in MENU mode!
    canvasContainer.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'MENU') return;
      this.draggingPlayer = e.clientX < window.innerWidth / 2 ? 1 : 2;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (this.draggingPlayer === null || this.phase !== 'MENU') return;
      const dx = e.clientX - this.dragLastX;
      const dy = e.clientY - this.dragLastY;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;

      if (this.draggingPlayer === 1) {
        this.previewYaw1 += dx * 0.014;
        this.previewTilt1 = Math.max(-0.5, Math.min(0.85, this.previewTilt1 + dy * 0.01));
      } else {
        this.previewYaw2 += dx * 0.014;
        this.previewTilt2 = Math.max(-0.5, Math.min(0.85, this.previewTilt2 + dy * 0.01));
      }
    });

    window.addEventListener('pointerup', () => {
      this.draggingPlayer = null;
    });
  }

  // ==================== PUBLIC CONFIGURATION & ROSTER API ====================

  public getTeamCapacity(): number {
    return this.format === '3v3' ? 3 : 1;
  }

  public setArena(id: ArenaId): void {
    this.arenaId = id;
    const arena = ARENAS[id];
    this.sceneManager.buildArena(arena);
    this.cb.onArenaChange(arena);
  }

  public setFormat(format: MatchFormat): void {
    this.format = format;
    const cap = this.getTeamCapacity();
    if (this.p1Team.length > cap) this.p1Team.length = cap;
    if (this.p2Team.length > cap) this.p2Team.length = cap;
    this.roomHost.resetReadyStates();
    this.cb.onTeamsChanged();
    this.syncRemoteLobbies();
    this.emitRemoteLobby();
  }

  public setControlMode(mode: ControlMode): void {
    const prev = this.controlMode;
    this.controlMode = mode;
    if (mode === 'remote' && prev !== 'remote') {
      this.remoteError = '';
      this.roomHost.start();
    } else if (mode !== 'remote' && prev === 'remote') {
      this.roomHost.stop();
    }
    this.cb.onTeamsChanged();
    this.emitRemoteLobby();
  }

  public refreshRemoteRoom(): void {
    if (this.controlMode !== 'remote') return;
    this.remoteError = '';
    this.roomHost.start();
    this.emitRemoteLobby();
  }

  private getCharIconUrl(char: CharacterDef): string {
    return char.customDataUrl ?? char.imageUrl ?? (char.svgMarkup ? svgToDataUrl(char.svgMarkup) : '');
  }

  private serializeTeam(player: 1 | 2): RemoteTeamSlotSummary[] {
    const team = player === 1 ? this.p1Team : this.p2Team;
    return team.map((c) => ({ id: c.id, name: c.name, iconUrl: this.getCharIconUrl(c) }));
  }

  private syncRemoteLobbies(): void {
    if (this.controlMode !== 'remote') return;
    for (const p of [1, 2] as const) {
      if (!this.roomHost.isPlayerConnected(p)) continue;
      const opp: 1 | 2 = p === 1 ? 2 : 1;
      this.roomHost.sendTo(p, {
        type: 'lobby_sync',
        format: this.format,
        phase: this.phase,
        team: this.serializeTeam(p),
        ready: this.roomHost.isPlayerReady(p),
        opponentConnected: this.roomHost.isPlayerConnected(opp),
        opponentName: opp === 1 ? this.p1Name : this.p2Name,
        opponentReady: this.roomHost.isPlayerReady(opp),
      });
    }
  }

  private emitRemoteLobby(): void {
    this.cb.onRemoteLobbyChange({
      active: this.controlMode === 'remote',
      roomCode: this.roomHost.roomCode,
      error: this.remoteError,
      p1Connected: this.roomHost.isPlayerConnected(1),
      p2Connected: this.roomHost.isPlayerConnected(2),
      p1Ready: this.roomHost.isPlayerReady(1),
      p2Ready: this.roomHost.isPlayerReady(2),
    });
  }

  public addCharacterToPlayer(player: 1 | 2, char: CharacterDef): boolean {
    const cap = this.getTeamCapacity();
    const team = player === 1 ? this.p1Team : this.p2Team;
    if (team.length >= cap) return false;
    this.audio.playUiClick(player === 1 ? 620 : 740);
    team.push(char);
    this.roomHost.setPlayerReady(player, false);
    void this.setPreviewCharacter(player, char);
    this.cb.onTeamsChanged();
    this.syncRemoteLobbies();
    this.emitRemoteLobby();
    return true;
  }

  public getNextPickTarget(): { player: 1 | 2; slotIndex: number } | null {
    const cap = this.getTeamCapacity();
    if (this.p1Team.length < cap) return { player: 1, slotIndex: this.p1Team.length };
    if (this.p2Team.length < cap) return { player: 2, slotIndex: this.p2Team.length };
    return null;
  }

  public addCharacterToNextSlot(char: CharacterDef): boolean {
    const target = this.getNextPickTarget();
    if (!target) return false;
    return this.addCharacterToPlayer(target.player, char);
  }

  public removeCharacterAt(player: 1 | 2, idx: number): void {
    const team = player === 1 ? this.p1Team : this.p2Team;
    if (idx < 0 || idx >= team.length) return;
    this.audio.playUiClick(440);
    team.splice(idx, 1);
    this.roomHost.setPlayerReady(player, false);
    const last = team[team.length - 1] ?? CHARACTERS[player === 1 ? 2 : 5];
    void this.setPreviewCharacter(player, last);
    this.cb.onTeamsChanged();
    this.syncRemoteLobbies();
    this.emitRemoteLobby();
  }

  public randomizeTeam(player: 1 | 2): void {
    this.audio.playUiClick(780);
    const cap = this.getTeamCapacity();
    const pool = [...CHARACTERS].sort(() => Math.random() - 0.5);
    const picked = pool.slice(0, cap);
    if (player === 1) {
      this.p1Team = picked;
      void this.setPreviewCharacter(1, picked[0]);
    } else {
      this.p2Team = picked;
      void this.setPreviewCharacter(2, picked[0]);
    }
    this.roomHost.setPlayerReady(player, false);
    this.cb.onTeamsChanged();
    this.syncRemoteLobbies();
    this.emitRemoteLobby();
  }

  public randomizeBothTeams(): void {
    this.randomizeTeam(1);
    this.randomizeTeam(2);
  }

  public async setPreviewCharacter(player: 1 | 2, char: CharacterDef): Promise<void> {
    if (this.phase !== 'MENU') return;
    if ((player === 1 && this.previewCharId1 === char.id && this.previewMesh1) ||
        (player === 2 && this.previewCharId2 === char.id && this.previewMesh2)) {
      return;
    }
    if (player === 1) this.previewCharId1 = char.id;
    else this.previewCharId2 = char.id;

    const seq = player === 1 ? ++this.previewSeq1 : ++this.previewSeq2;
    const canvas = await renderCharacterCanvas(char);

    // Discard stale async render if player already hovered/picked another top or started match!
    if (this.phase !== 'MENU') return;
    if ((player === 1 && seq !== this.previewSeq1) || (player === 2 && seq !== this.previewSeq2)) return;

    const assembly = createTopAssembly(char, canvas, player);
    assembly.teamRingMesh.visible = false; // pedestal already indicates P1/P2 team color cleanly
    const pos = this.sceneManager.getPedestalPosition(player);
    assembly.root.position.copy(pos);
    assembly.root.scale.setScalar(1.16);

    if (player === 1) {
      if (this.previewMesh1) disposeTopAssembly(this.previewMesh1);
      this.previewMesh1 = assembly;
    } else {
      if (this.previewMesh2) disposeTopAssembly(this.previewMesh2);
      this.previewMesh2 = assembly;
    }
    this.sceneManager.scene.add(assembly.root);
  }

  // ==================== MATCH LIFECYCLE ====================

  public canStartMatch(): boolean {
    const cap = this.getTeamCapacity();
    return this.p1Team.length === cap && this.p2Team.length === cap;
  }

  public startMatch(): void {
    if (!this.canStartMatch()) return;
    this.audio.unlock();
    this.clearTimers();
    this.vfx.clearAll();
    this.physics.reset();
    this.clearBattleTops();
    this.clearPreviews();
    this.sceneManager.setPedestalsVisible(false);

    // Reset match stats
    this.paused = false;
    this.p1ActiveIdx = 0;
    this.p2ActiveIdx = 0;
    this.matchElapsed = 0;
    this.roundNumber = 1;
    this.totalCollisions = 0;
    this.maxSingleHit = 0;
    this.maxSingleHitBy = '';
    this.maxCombo = 0;
    this.p1Score = 0;
    this.p2Score = 0;
    this.finishes = [];
    this.contributions.clear();
    this.roundEndedThisStep = false;
    this.roundLosers = [];

    // Prepare interactive Launch phase
    this.phase = 'LAUNCH';
    this.launchElapsed = 0;
    this.countdownStep = -1;
    this.launchP1 = {
      power: 0.9,
      isPerfect: false,
      stance: this.p1Team[0].type === 'attack' ? 'outer' : 'inner',
      locked: false,
    };
    this.launchP2 = {
      power: 0.9,
      isPerfect: false,
      stance: this.p2Team[0].type === 'attack' ? 'outer' : 'inner',
      locked: false,
    };

    this.cb.onPauseChange(false);
    this.cb.onPhaseChange('LAUNCH');
    this.audio.setBgmIntensity(0.15);
    this.audio.startBgm();
  }

  public setLaunchStance(player: 1 | 2, stance: 'outer' | 'inner'): void {
    if (this.phase !== 'LAUNCH') return;
    const cfg = player === 1 ? this.launchP1 : this.launchP2;
    if (cfg.locked) return;
    cfg.stance = stance;
    this.audio.playUiClick(580);
  }

  public lockLaunch(player: 1 | 2): void {
    if (this.phase !== 'LAUNCH') return;
    const cfg = player === 1 ? this.launchP1 : this.launchP2;
    if (cfg.locked) return;

    const cursor = this.getLaunchCursorPercent(player);
    // Perfect golden zone is 74%..89%
    const isPerfect = cursor >= 74 && cursor <= 89;
    const power = isPerfect ? 1.12 : 0.55 + (cursor / 100) * 0.52;

    cfg.power = power;
    cfg.isPerfect = isPerfect;
    cfg.locked = true;
    this.audio.playLaunchRipcord(isPerfect);
  }

  private getLaunchCursorPercent(player: 1 | 2): number {
    const speed = player === 1 ? 2.55 : 2.72;
    const phase = this.launchElapsed * speed + (player === 2 ? 0.8 : 0);
    // Triangle wave smoothly oscillating 0..100
    const mod = phase % 2;
    const tri = mod <= 1 ? mod : 2 - mod;
    return tri * 100;
  }

  private async beginBattleFromLaunch(): Promise<void> {
    if (!this.launchP1.locked) this.lockLaunch(1);
    if (!this.launchP2.locked) this.lockLaunch(2);

    await Promise.all([
      this.spawnActiveTop(1, this.p1ActiveIdx, this.launchP1),
      this.spawnActiveTop(2, this.p2ActiveIdx, this.launchP2),
    ]);

    this.phase = 'PLAYING';
    this.cb.onPhaseChange('PLAYING');
    this.audio.startSpinVoices();
    this.cb.onHudUpdate(this.top1State, this.top2State, this.p1ActiveIdx, this.p2ActiveIdx, this.matchElapsed);
    if (this.controlMode === 'remote') this.pushRemoteBattleHud();
  }

  private async spawnActiveTop(player: 1 | 2, idx: number, launch?: LaunchConfig): Promise<void> {
    const char = player === 1 ? this.p1Team[idx] : this.p2Team[idx];
    if (!char) return;
    const canvas = await renderCharacterCanvas(char);
    const arena = ARENAS[this.arenaId];

    const state = this.physics.createTopState(player, char, arena, launch);
    const assembly = createTopAssembly(char, canvas, player);
    assembly.root.position.set(state.x, state.y, state.z);
    this.sceneManager.scene.add(assembly.root);

    if (player === 1) {
      if (this.top1Mesh) disposeTopAssembly(this.top1Mesh);
      this.top1State = state;
      this.top1Mesh = assembly;
    } else {
      if (this.top2Mesh) disposeTopAssembly(this.top2Mesh);
      this.top2State = state;
      this.top2Mesh = assembly;
    }

    // Register contribution record
    const key = `${player}_${idx}_${char.id}`;
    if (!this.contributions.has(key)) {
      this.contributions.set(key, {
        charId: char.id,
        charName: char.name,
        player,
        damageDealt: 0,
        kos: 0,
        crits: 0,
        ultsUsed: 0,
        xDashes: 0,
      });
    }
  }

  private getContribution(player: 1 | 2): TopBattleContribution | undefined {
    const idx = player === 1 ? this.p1ActiveIdx : this.p2ActiveIdx;
    const char = player === 1 ? this.p1Team[idx] : this.p2Team[idx];
    if (!char) return undefined;
    return this.contributions.get(`${player}_${idx}_${char.id}`);
  }

  // ==================== TOUCH & SYSTEM CONTROLS ====================

  public setTouchMove(player: 1 | 2, x: number, z: number): void {
    this.touchMove[player].x = x;
    this.touchMove[player].z = z;
  }

  public triggerTouchDash(player: 1 | 2): void {
    if (this.phase === 'PLAYING' && !this.paused) this.queuedDash[player] = true;
  }

  public triggerTouchUlt(player: 1 | 2): void {
    if (this.phase === 'PLAYING' && !this.paused) this.queuedUlt[player] = true;
  }

  public cycleCameraMode(): void {
    const order: CameraMode[] = ['dynamic', 'topdown', 'cinematic'];
    const idx = order.indexOf(this.sceneManager.cameraMode);
    const next = order[(idx + 1) % order.length];
    this.sceneManager.cameraMode = next;
    this.audio.playUiClick(700);
    this.cb.onCameraModeChange(next);
  }

  public togglePause(): void {
    if (this.phase !== 'PLAYING' && this.phase !== 'ROUND_TRANSITION') return;
    this.paused = !this.paused;
    this.cb.onPauseChange(this.paused);
    if (this.paused) {
      this.audio.stopSpinVoices();
    } else if (this.phase === 'PLAYING') {
      this.audio.startSpinVoices();
    }
  }

  public returnToMenu(): void {
    this.clearTimers();
    this.paused = false;
    this.audio.stopSpinVoices();
    this.audio.stopBgm();
    this.vfx.clearAll();
    this.clearBattleTops();
    this.sceneManager.setPedestalsVisible(true);

    this.phase = 'MENU';
    this.roomHost.resetReadyStates();
    this.cb.onPauseChange(false);
    this.cb.onPhaseChange('MENU');
    this.syncRemoteLobbies();
    this.emitRemoteLobby();

    const p1Show = this.p1Team[this.p1Team.length - 1] ?? CHARACTERS.find((c) => c.id === 'chrome') ?? CHARACTERS[0];
    const p2Show = this.p2Team[this.p2Team.length - 1] ?? CHARACTERS.find((c) => c.id === 'gemini') ?? CHARACTERS[5];
    void this.setPreviewCharacter(1, p1Show);
    void this.setPreviewCharacter(2, p2Show);
  }

  private clearBattleTops(): void {
    if (this.top1Mesh) { disposeTopAssembly(this.top1Mesh); this.top1Mesh = null; }
    if (this.top2Mesh) { disposeTopAssembly(this.top2Mesh); this.top2Mesh = null; }
    this.top1State = null;
    this.top2State = null;
  }

  private clearPreviews(): void {
    if (this.previewMesh1) { disposeTopAssembly(this.previewMesh1); this.previewMesh1 = null; }
    if (this.previewMesh2) { disposeTopAssembly(this.previewMesh2); this.previewMesh2 = null; }
    this.previewCharId1 = '';
    this.previewCharId2 = '';
  }

  private schedule(delaySec: number, fn: () => void): void {
    this.timers.push({ remaining: delaySec, fn });
  }

  private clearTimers(): void {
    this.timers.length = 0;
  }

  // ==================== INPUT & PERSONALITY AI ====================

  private buildInputFor(player: 1 | 2): PlayerInput {
    const isHuman =
      this.controlMode === 'remote'
        ? this.roomHost.isPlayerConnected(player) || (player === 1 && !this.roomHost.isPlayerConnected(2))
        : (player === 1 && this.controlMode !== 'ai_vs_ai') ||
          (player === 2 && this.controlMode === 'p1_vs_p2');

    if (!isHuman) {
      const me = player === 1 ? this.top1State : this.top2State;
      const opp = player === 1 ? this.top2State : this.top1State;
      return this.computeAIInput(me, opp);
    }

    let moveX = this.touchMove[player].x;
    let moveZ = this.touchMove[player].z;

    if (player === 1) {
      if (this.keys.has('KeyA')) moveX -= 1;
      if (this.keys.has('KeyD')) moveX += 1;
      if (this.keys.has('KeyW')) moveZ -= 1;
      if (this.keys.has('KeyS')) moveZ += 1;
    } else {
      if (this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('ArrowRight')) moveX += 1;
      if (this.keys.has('ArrowUp')) moveZ -= 1;
      if (this.keys.has('ArrowDown')) moveZ += 1;
    }

    const dash = this.queuedDash[player];
    const ult = this.queuedUlt[player];
    this.queuedDash[player] = false;
    this.queuedUlt[player] = false;

    return { moveX, moveZ, dash, ult };
  }

  private computeAIInput(me: ActiveTopState | null, opp: ActiveTopState | null): PlayerInput {
    if (!me || !opp || !me.alive || !opp.alive) {
      return { moveX: 0, moveZ: 0, dash: false, ult: false };
    }

    const arena = ARENAS[this.arenaId];
    const r = Math.hypot(me.x, me.z);
    const dx = opp.x - me.x;
    const dz = opp.z - me.z;
    const dist = Math.hypot(dx, dz) || 1;

    let moveX = 0;
    let moveZ = 0;
    let dash = false;
    let ult = false;

    // 1. High-priority cliff/pocket survival instinct!
    const dangerR = arena.hasWall ? arena.arenaRadius * 0.84 : arena.arenaRadius * 0.72;
    if (r > dangerR) {
      moveX = -me.x / (r || 1);
      moveZ = -me.z / (r || 1);
      if (!arena.hasWall && r > arena.arenaRadius * 0.82 && me.dashEnergy >= 45) {
        dash = true;
      }
    } else if (me.char.type === 'attack') {
      // Aggressive pursuit & X-Dash hunting
      moveX = dx / dist;
      moveZ = dz / dist;
      if (dist > 6 && dist < 17 && me.dashEnergy >= 62 && Math.random() < 0.04) {
        dash = true;
      }
    } else if (me.char.type === 'defense') {
      // Hold strong center position & counter-dash if opponent approaches close
      moveX = -me.x * 0.09 + (dx / dist) * 0.35;
      moveZ = -me.z * 0.09 + (dz / dist) * 0.35;
      if (dist < 7 && opp.dashBurstTime > 0 && me.dashEnergy >= 55) dash = true;
    } else if (me.char.type === 'stamina') {
      // Smooth orbital evasion near inner dish
      const tx = -me.z / (r || 1);
      const tz = me.x / (r || 1);
      moveX = tx * 0.65 - me.x * 0.06;
      moveZ = tz * 0.65 - me.z * 0.06;
    } else {
      // Adaptive balance AI
      moveX = (dx / dist) * 0.75 - me.x * 0.04;
      moveZ = (dz / dist) * 0.75 - me.z * 0.04;
      if (dist > 7 && me.dashEnergy >= 72 && Math.random() < 0.025) dash = true;
    }

    // Smart Ultimate timing!
    if (me.ultGauge >= 100) {
      const uid = me.char.ultimate.id;
      const isDefUlt = uid === 'auth_2fa' || uid === 'drive_anchor' || uid === 'cloud_absorb' || uid === 'translate_mirror';
      const isHealUlt = uid === 'gmail_endless' || uid === 'photos_shutter';
      if (isDefUlt && (dist < 10 || opp.ultActiveTime > 0 || opp.dashBurstTime > 0)) {
        ult = true;
      } else if (isHealUlt && (me.rpm < me.maxRpm * 0.65 || me.hp < me.maxHp * 0.7)) {
        ult = true;
      } else if (!isDefUlt && !isHealUlt && dist < 15 && Math.random() < 0.08) {
        ult = true;
      }
    }

    return { moveX, moveZ, dash, ult };
  }

  // ==================== PHYSICS EVENT HANDLERS ====================

  private handleCollision(ev: CollisionEvent): void {
    this.totalCollisions++;

    const c1 = this.getContribution(1);
    const c2 = this.getContribution(2);
    if (c1) {
      c1.damageDealt += ev.dmg2;
      if (ev.isCrit2) c1.crits++;
    }
    if (c2) {
      c2.damageDealt += ev.dmg1;
      if (ev.isCrit1) c2.crits++;
    }

    if (ev.dmg2 > this.maxSingleHit && this.top1State) {
      this.maxSingleHit = ev.dmg2;
      this.maxSingleHitBy = this.top1State.char.name;
    }
    if (ev.dmg1 > this.maxSingleHit && this.top2State) {
      this.maxSingleHit = ev.dmg1;
      this.maxSingleHitBy = this.top2State.char.name;
    }
    this.maxCombo = Math.max(this.maxCombo, this.top1State?.comboCount ?? 0, this.top2State?.comboCount ?? 0);

    const anyCrit = ev.isCrit1 || ev.isCrit2;

    // 1. Audio clash synthesis
    this.audio.playMetalClash(ev.impact, ev.x, anyCrit, ev.isXDash);

    // 2. Sparks, shockwave, Hit-Stop & decoupled Spring Camera Shake!
    const sparkCount = anyCrit || ev.isXDash ? 38 : Math.min(26, Math.round(10 + ev.impact * 0.25));
    const sparkColor = ev.isXDash ? '#38bdf8' : anyCrit ? '#facc15' : '#ff9f43';
    this.vfx.spawnSparks(ev.x, ev.y, ev.z, sparkCount, sparkColor, anyCrit ? 34 : 24, anyCrit ? 18 : 11);

    if (anyCrit || ev.isXDash || ev.impact > 36) {
      this.vfx.spawnShockwave(ev.x, ev.y, ev.z, sparkColor, anyCrit ? 8.5 : 5.8, 0.34);
      this.vfx.addShake(anyCrit ? 1.85 : ev.isXDash ? 1.55 : 0.85);
      this.cb.onImpactFlash(sparkColor, anyCrit ? 0.22 : 0.12);
      if (this.controlMode === 'remote') {
        this.roomHost.broadcast({ type: 'haptic', pattern: anyCrit ? [35, 25, 55] : 28 });
      }
    } else {
      this.vfx.addShake(0.35);
    }

    if (anyCrit || ev.isXDash) {
      this.vfx.triggerHitStop(anyCrit ? 0.062 : 0.044);
    }

    // 3. Project 3D clash position to 2D floating numbers!
    const proj = this.sceneManager.projectToScreen(ev.x, ev.y + 1.8, ev.z);
    if (proj.visible) {
      if (ev.isXDash) {
        this.cb.onFloatingText({ screenX: proj.x, screenY: proj.y - 34, text: 'X-DASH CLASH!', kind: 'xdash' });
      }
      if (ev.isCrit2) {
        this.cb.onFloatingText({ screenX: proj.x + 28, screenY: proj.y - 12, text: `CRIT -${ev.dmg2}!`, kind: 'crit' });
      } else if (ev.dmg2 > 0) {
        this.cb.onFloatingText({ screenX: proj.x + 24, screenY: proj.y, text: `-${ev.dmg2}`, kind: 'normal' });
      }
      if (ev.isCrit1) {
        this.cb.onFloatingText({ screenX: proj.x - 28, screenY: proj.y - 12, text: `CRIT -${ev.dmg1}!`, kind: 'crit' });
      } else if (ev.dmg1 > 0) {
        this.cb.onFloatingText({ screenX: proj.x - 24, screenY: proj.y + 14, text: `-${ev.dmg1}`, kind: 'normal' });
      }
      if (Math.abs(ev.spinSteal) > 220) {
        const stealer = ev.spinSteal > 0 ? 'P1' : 'P2';
        this.cb.onFloatingText({
          screenX: proj.x,
          screenY: proj.y + 32,
          text: `${stealer} +${Math.round(Math.abs(ev.spinSteal))} RPM`,
          kind: 'steal',
        });
      }
    }
  }

  private handleWallHit(ev: WallHitEvent): void {
    this.audio.playWallHit(ev.speed, ev.x, ev.triggeredXDash);
    if (ev.triggeredXDash) {
      const c = this.getContribution(ev.player);
      if (c) c.xDashes++;
      this.vfx.spawnSparks(ev.x, ev.y, ev.z, 26, '#38bdf8', 28, 12);
      this.vfx.spawnShockwave(ev.x, ev.y, ev.z, '#38bdf8', 7, 0.35);
      const proj = this.sceneManager.projectToScreen(ev.x, ev.y + 2, ev.z);
      if (proj.visible) {
        this.cb.onFloatingText({ screenX: proj.x, screenY: proj.y, text: '⚡ XTREME DASH!', kind: 'xdash' });
      }
    } else {
      this.vfx.spawnSparks(ev.x, ev.y, ev.z, 9, '#e2e8f0', 16, 6);
    }
  }

  private handleUltimateActivated(player: 1 | 2, top: ActiveTopState): void {
    const c = this.getContribution(player);
    if (c) c.ultsUsed++;
    this.audio.playUltimate();
    this.vfx.triggerHitStop(0.055);
    this.vfx.addShake(1.1);
    this.vfx.spawnShockwave(top.x, top.y, top.z, top.char.ultimate.color, 12, 0.55);
    this.vfx.spawnSparks(top.x, top.y, top.z, 34, top.char.ultimate.color, 30, 16);
    this.cb.onImpactFlash(top.char.ultimate.color, 0.28);

    const iconUrl =
      top.char.customDataUrl ??
      top.char.imageUrl ??
      (top.char.svgMarkup ? svgToDataUrl(top.char.svgMarkup) : '');
    this.cb.onUltCutIn(player, top.char, iconUrl);
  }

  private handleDashActivated(_player: 1 | 2, top: ActiveTopState): void {
    this.audio.playDash(top.x);
    this.vfx.spawnSparks(top.x, top.y, top.z, 12, top.char.accentColor, 18, 5);
  }

  private processRoundEliminations(): void {
    if (!this.roundEndedThisStep || this.roundLosers.length === 0) return;
    this.roundEndedThisStep = false;
    const events = [...this.roundLosers];
    this.roundLosers.length = 0;

    this.phase = 'ROUND_TRANSITION';
    this.audio.stopSpinVoices();

    const p1Lost = events.find((e) => e.loser === 1);
    const p2Lost = events.find((e) => e.loser === 2);

    let roundWinner: 0 | 1 | 2 = 0;
    let finishType: FinishType = 'DRAW';

    if (p1Lost && p2Lost) {
      roundWinner = 0;
      finishType = 'DRAW';
    } else if (p1Lost) {
      roundWinner = 2;
      finishType = p1Lost.type;
      this.p2Score++;
      const c2 = this.getContribution(2);
      if (c2) c2.kos++;
    } else if (p2Lost) {
      roundWinner = 1;
      finishType = p2Lost.type;
      this.p1Score++;
      const c1 = this.getContribution(1);
      if (c1) c1.kos++;
    }

    const p1TopName = this.p1Team[this.p1ActiveIdx]?.name ?? 'P1';
    const p2TopName = this.p2Team[this.p2ActiveIdx]?.name ?? 'P2';
    this.finishes.push({
      round: this.roundNumber++,
      winner: roundWinner,
      type: finishType,
      winnerTop: roundWinner === 1 ? p1TopName : roundWinner === 2 ? p2TopName : 'DRAW',
      loserTop: roundWinner === 1 ? p2TopName : roundWinner === 2 ? p1TopName : 'DRAW',
    });

    // Dramatic Finish VFX: True 4-Piece Burst Detachment + Finisher Slow-Mo!
    this.audio.playFinish(finishType);
    this.vfx.triggerSlowMo(0.2, 0.95);
    this.vfx.addShake(2.4);
    this.cb.onImpactFlash(roundWinner === 1 ? '#ff3b5c' : roundWinner === 2 ? '#00c2ff' : '#facc15', 0.24);

    if (p1Lost && this.top1State && this.top1Mesh) {
      if (p1Lost.type === 'BURST') {
        const meshRef = this.top1Mesh;
        const pieces = detachTopIntoBurstPieces(meshRef, this.sceneManager.scene, this.top1State.vx * 0.04, this.top1State.vz * 0.04);
        this.vfx.registerBurstPieces(pieces, () => disposeTopAssembly(meshRef));
        this.top1Mesh = null;
        this.vfx.spawnSparks(this.top1State.x, this.top1State.y + 1, this.top1State.z, 55, '#ff3b5c', 36, 22);
        this.vfx.spawnShockwave(this.top1State.x, this.top1State.y, this.top1State.z, '#ff3b5c', 13, 0.55);
      } else {
        disposeTopAssembly(this.top1Mesh);
        this.top1Mesh = null;
      }
      this.top1State = null;
      this.p1ActiveIdx++;
    }

    if (p2Lost && this.top2State && this.top2Mesh) {
      if (p2Lost.type === 'BURST') {
        const meshRef = this.top2Mesh;
        const pieces = detachTopIntoBurstPieces(meshRef, this.sceneManager.scene, this.top2State.vx * 0.04, this.top2State.vz * 0.04);
        this.vfx.registerBurstPieces(pieces, () => disposeTopAssembly(meshRef));
        this.top2Mesh = null;
        this.vfx.spawnSparks(this.top2State.x, this.top2State.y + 1, this.top2State.z, 55, '#00c2ff', 36, 22);
        this.vfx.spawnShockwave(this.top2State.x, this.top2State.y, this.top2State.z, '#00c2ff', 13, 0.55);
      } else {
        disposeTopAssembly(this.top2Mesh);
        this.top2Mesh = null;
      }
      this.top2State = null;
      this.p2ActiveIdx++;
    }

    // Banner callout
    const finishTitles: Record<FinishType, string> = {
      BURST: 'BURST FINISH!!',
      XTREME: 'XTREME FINISH!!',
      OVER: 'OVER FINISH!',
      SPIN: 'SPIN FINISH!',
      DRAW: 'DOUBLE KO!',
    };
    const subStr =
      roundWinner === 1
        ? `${this.p1Name} (${p1TopName}) 獲勝！`
        : roundWinner === 2
        ? `${this.p2Name} (${p2TopName}) 獲勝！`
        : '雙方同時淘汰！';
    const bCol = roundWinner === 1 ? '#ff3b5c' : roundWinner === 2 ? '#38bdf8' : '#facc15';
    this.cb.onBanner(finishTitles[finishType], subStr, bCol);
    this.cb.onHudUpdate(this.top1State, this.top2State, this.p1ActiveIdx, this.p2ActiveIdx, this.matchElapsed);

    // Check overall match completion
    const cap = this.getTeamCapacity();
    const p1Out = this.p1ActiveIdx >= cap;
    const p2Out = this.p2ActiveIdx >= cap;

    if (p1Out || p2Out) {
      const finalWinner: 0 | 1 | 2 = p1Out && p2Out ? 0 : p1Out ? 2 : 1;
      this.finishMatch(finalWinner);
      return;
    }

    // KOF Relay Winner Bonus for surviving champion!
    const survivor = this.top1State ?? this.top2State;
    if (survivor && survivor.alive) {
      survivor.hp = Math.min(survivor.maxHp, survivor.hp + Math.round(survivor.maxHp * 0.15));
      survivor.rpm = Math.min(survivor.maxRpm, survivor.rpm + Math.round(survivor.maxRpm * 0.25));
      survivor.ultGauge = Math.min(100, survivor.ultGauge + 30);
      this.vfx.spawnShockwave(survivor.x, survivor.y, survivor.z, '#facc15', 8, 0.5);
    }

    // Drop in next challenger cleanly after 1.5s
    this.schedule(1.5, () => {
      void this.dropNextChallengers(Boolean(p1Lost), Boolean(p2Lost));
    });
  }

  private async dropNextChallengers(spawnP1: boolean, spawnP2: boolean): Promise<void> {
    if (this.phase !== 'ROUND_TRANSITION') return;
    const jobs: Promise<void>[] = [];
    if (spawnP1 && this.p1ActiveIdx < this.getTeamCapacity()) {
      jobs.push(this.spawnActiveTop(1, this.p1ActiveIdx));
    }
    if (spawnP2 && this.p2ActiveIdx < this.getTeamCapacity()) {
      jobs.push(this.spawnActiveTop(2, this.p2ActiveIdx));
    }
    await Promise.all(jobs);

    this.physics.setClashGracePeriod(0.75);
    this.phase = 'PLAYING';
    this.cb.onPhaseChange('PLAYING');
    this.audio.playLaunchRipcord(false);
    this.audio.startSpinVoices();
  }

  private finishMatch(winner: 0 | 1 | 2): void {
    this.phase = 'GAMEOVER';
    this.audio.stopBgm();
    this.vfx.triggerSlowMo(0.18, 1.5);

    this.schedule(1.65, () => {
      this.audio.playVictoryFanfare();
      const contribList = Array.from(this.contributions.values());
      const mvp =
        contribList.sort((a, b) => b.kos * 500 + b.damageDealt - (a.kos * 500 + a.damageDealt))[0] ?? null;

      const stats: MatchStats = {
        winner,
        p1Name: this.p1Name,
        p2Name: this.p2Name,
        arenaId: this.arenaId,
        arenaName: ARENAS[this.arenaId].name,
        format: this.format,
        controlMode: this.controlMode,
        durationSeconds: this.matchElapsed,
        totalCollisions: this.totalCollisions,
        maxSingleHit: this.maxSingleHit,
        maxSingleHitBy: this.maxSingleHitBy,
        maxCombo: this.maxCombo,
        p1Score: this.p1Score,
        p2Score: this.p2Score,
        finishes: [...this.finishes],
        contributions: contribList,
        mvp,
      };

      recordMatchToProfile(
        stats,
        this.p1Team.map((c) => c.id),
        this.p2Team.map((c) => c.id)
      );

      this.cb.onPhaseChange('GAMEOVER');
      this.cb.onMatchFinished(stats);

      if (this.controlMode === 'remote') {
        this.roomHost.broadcast({
          type: 'match_over',
          winner,
          p1Name: this.p1Name,
          p2Name: this.p2Name,
          p1Score: this.p1Score,
          p2Score: this.p2Score,
          mvpName: mvp?.charName ?? '',
        });
      }
    });
  }

  // ==================== MAIN 60/120/144Hz FRAME LOOP ====================

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);

    const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    if (this.paused) {
      this.sceneManager.updateEnvironmentAndRender(0, this.vfx);
      return;
    }

    // Advance cancelable timers on real frame dt
    for (let i = this.timers.length - 1; i >= 0; i--) {
      this.timers[i].remaining -= rawDt;
      if (this.timers[i].remaining <= 0) {
        const fn = this.timers[i].fn;
        this.timers.splice(i, 1);
        fn();
      }
    }

    const arena = ARENAS[this.arenaId];
    const gameDt = this.vfx.computeGameDt(rawDt);

    if (this.phase === 'MENU') {
      this.updateMenuLoop(rawDt);
    } else if (this.phase === 'LAUNCH') {
      this.updateLaunchLoop(rawDt);
    } else if (this.phase === 'PLAYING' || this.phase === 'ROUND_TRANSITION' || this.phase === 'GAMEOVER') {
      this.updateBattleLoop(rawDt, gameDt, arena);
    }

    this.vfx.update(rawDt, gameDt, arena);
    this.sceneManager.updateEnvironmentAndRender(rawDt, this.vfx);
  };

  private updateMenuLoop(rawDt: number): void {
    const bob = Math.sin(performance.now() * 0.0022) * 0.1;
    if (this.previewMesh1) {
      this.previewMesh1.spinner.rotation.y -= 1.8 * rawDt;
      this.previewMesh1.root.rotation.set(this.previewTilt1, this.previewYaw1, 0);
      this.previewMesh1.root.position.y = 4.6 + bob;
    }
    if (this.previewMesh2) {
      this.previewMesh2.spinner.rotation.y += 1.8 * rawDt;
      this.previewMesh2.root.rotation.set(this.previewTilt2, this.previewYaw2, 0);
      this.previewMesh2.root.position.y = 4.6 - bob;
    }
    this.sceneManager.updateCameraMenu(rawDt);
  }

  private updateLaunchLoop(rawDt: number): void {
    this.launchElapsed += rawDt;
    this.sceneManager.updateCameraLaunch(rawDt);

    // 3 -> 2 -> 1 -> GO SHOOT! (each beat 0.72s)
    const step = Math.floor(this.launchElapsed / 0.72);
    if (step !== this.countdownStep) {
      this.countdownStep = step;
      if (step === 0) {
        this.audio.playCountdownTick(false);
        this.cb.onBanner('3', 'READY TO LAUNCH', '#ef4444');
      } else if (step === 1) {
        this.audio.playCountdownTick(false);
        this.cb.onBanner('2', 'AIM PERFECT ZONE', '#f59e0b');
      } else if (step === 2) {
        this.audio.playCountdownTick(false);
        this.cb.onBanner('1', 'PULL RIPCORD!', '#38bdf8');
      } else if (step === 3) {
        this.audio.playCountdownTick(true);
        this.cb.onBanner('GO SHOOT!!', '', '#22c55e');
        void this.beginBattleFromLaunch();
        return;
      }
    }

    // Auto-lock AI players smoothly near the sweet spot around 1.2s..1.7s
    const p1IsAI =
      this.controlMode === 'ai_vs_ai' ||
      (this.controlMode === 'remote' && !this.roomHost.isPlayerConnected(1) && this.roomHost.isPlayerConnected(2));
    const p2IsAI =
      this.controlMode === 'ai_vs_ai' ||
      this.controlMode === 'p1_vs_ai' ||
      (this.controlMode === 'remote' && !this.roomHost.isPlayerConnected(2));

    if (p1IsAI && !this.launchP1.locked && this.launchElapsed > 1.05) {
      const c1 = this.getLaunchCursorPercent(1);
      if ((c1 >= 73 && c1 <= 90) || this.launchElapsed > 1.85) this.lockLaunch(1);
    }
    if (p2IsAI && !this.launchP2.locked && this.launchElapsed > 1.15) {
      const c2 = this.getLaunchCursorPercent(2);
      if ((c2 >= 72 && c2 <= 91) || this.launchElapsed > 1.9) this.lockLaunch(2);
    }

    // If both players locked early, accelerate straight to GO SHOOT!
    if (this.launchP1.locked && this.launchP2.locked && this.launchElapsed < 1.95) {
      this.launchElapsed = Math.max(this.launchElapsed, 1.96);
    }

    const c1Now = this.getLaunchCursorPercent(1);
    const c2Now = this.getLaunchCursorPercent(2);

    this.cb.onLaunchTick(c1Now, c2Now, this.launchP1, this.launchP2);

    // Sync launch gauge to connected phone controllers at 20Hz
    if (this.controlMode === 'remote') {
      this.remoteLaunchAccum += rawDt;
      if (this.remoteLaunchAccum >= 0.05) {
        this.remoteLaunchAccum = 0;
        this.roomHost.sendTo(1, {
          type: 'launch_sync',
          cursor: c1Now,
          stance: this.launchP1.stance,
          locked: this.launchP1.locked,
          isPerfect: this.launchP1.isPerfect,
          power: this.launchP1.power,
        });
        this.roomHost.sendTo(2, {
          type: 'launch_sync',
          cursor: c2Now,
          stance: this.launchP2.stance,
          locked: this.launchP2.locked,
          isPerfect: this.launchP2.isPerfect,
          power: this.launchP2.power,
        });
      }
    }
  }

  private updateBattleLoop(rawDt: number, gameDt: number, arena: ArenaConfig): void {
    const isPlaying = this.phase === 'PLAYING';
    if (isPlaying) {
      this.matchElapsed += gameDt;
    }

    const input1 = isPlaying ? this.buildInputFor(1) : { moveX: 0, moveZ: 0, dash: false, ult: false };
    const input2 = isPlaying ? this.buildInputFor(2) : { moveX: 0, moveZ: 0, dash: false, ult: false };

    this.physics.step(gameDt, arena, this.top1State, this.top2State, input1, input2, isPlaying, {
      onCollision: (ev) => this.handleCollision(ev),
      onWallHit: (ev) => this.handleWallHit(ev),
      onFloorScrape: (_p, x, y, z) => {
        this.vfx.spawnSparks(x, y, z, 5, '#fbbf24', 12, 6);
      },
      onUltimateActivated: (p, top) => this.handleUltimateActivated(p, top),
      onDashActivated: (p, top) => this.handleDashActivated(p, top),
      onTopEliminated: (loser, type) => {
        this.roundEndedThisStep = true;
        this.roundLosers.push({ loser, type });
      },
    });

    if (this.roundEndedThisStep && this.phase === 'PLAYING') {
      this.processRoundEliminations();
    }

    // Sync 3D visual assemblies + trails + spin blur + ult auras
    this.syncTopVisual(this.top1State, this.top1Mesh, 1, rawDt);
    this.syncTopVisual(this.top2State, this.top2Mesh, 2, rawDt);

    // Dynamic BGM Intensity (heats up when HP < 40% or on last top!)
    if (isPlaying && this.top1State && this.top2State) {
      const minHpRatio = Math.min(
        this.top1State.hp / this.top1State.maxHp,
        this.top2State.hp / this.top2State.maxHp
      );
      const isFinalRound = this.p1ActiveIdx === this.getTeamCapacity() - 1 || this.p2ActiveIdx === this.getTeamCapacity() - 1;
      const intensity = Math.max(isFinalRound ? 0.55 : 0.15, 1 - minHpRatio * 1.4);
      this.audio.setBgmIntensity(intensity);
      this.audio.updateSpinVoices(this.top1State, this.top2State);
    }

    this.sceneManager.updateCameraBattle(rawDt, this.top1State, this.top2State, this.phase === 'GAMEOVER');

    // Update DOM HUD at ~30Hz for crisp, butter-smooth layout performance
    this.hudAccum += rawDt;
    if (this.hudAccum >= 0.032) {
      this.hudAccum = 0;
      this.cb.onHudUpdate(this.top1State, this.top2State, this.p1ActiveIdx, this.p2ActiveIdx, this.matchElapsed);
    }

    // Push live combat HUD snapshots to connected smartphone controllers at ~16Hz
    if (this.controlMode === 'remote' && (this.phase === 'PLAYING' || this.phase === 'ROUND_TRANSITION')) {
      this.remoteHudAccum += rawDt;
      if (this.remoteHudAccum >= 0.062) {
        this.remoteHudAccum = 0;
        this.pushRemoteBattleHud();
      }
    }
  }

  private pushRemoteBattleHud(): void {
    const cap = this.getTeamCapacity();
    const buildSnap = (p: 1 | 2, st: ActiveTopState | null, idx: number): RemotePlayerHudSnapshot => {
      const char = st?.char ?? (p === 1 ? this.p1Team[Math.min(idx, this.p1Team.length - 1)] : this.p2Team[Math.min(idx, this.p2Team.length - 1)]);
      return {
        connected: this.roomHost.isPlayerConnected(p),
        name: p === 1 ? this.p1Name : this.p2Name,
        topName: char?.name ?? '-',
        topIcon: char ? this.getCharIconUrl(char) : '',
        hp: st?.hp ?? 0,
        maxHp: st?.maxHp ?? 1000,
        rpm: st?.rpm ?? 0,
        maxRpm: st?.maxRpm ?? 8000,
        dashEnergy: st?.dashEnergy ?? 0,
        ultGauge: st?.ultGauge ?? 0,
        ultName: char?.ultimate.name ?? 'ULT',
        ultReady: (st?.ultGauge ?? 0) >= 100,
        alive: Boolean(st?.alive),
        activeIdx: idx,
        teamSize: cap,
      };
    };

    const s1 = buildSnap(1, this.top1State, this.p1ActiveIdx);
    const s2 = buildSnap(2, this.top2State, this.p2ActiveIdx);

    if (this.roomHost.isPlayerConnected(1)) {
      this.roomHost.sendTo(1, {
        type: 'battle_hud',
        phase: this.phase,
        self: s1,
        oppName: s2.topName,
        oppHpPct: (s2.hp / Math.max(1, s2.maxHp)) * 100,
      });
    }
    if (this.roomHost.isPlayerConnected(2)) {
      this.roomHost.sendTo(2, {
        type: 'battle_hud',
        phase: this.phase,
        self: s2,
        oppName: s1.topName,
        oppHpPct: (s1.hp / Math.max(1, s1.maxHp)) * 100,
      });
    }
  }

  private syncTopVisual(
    state: ActiveTopState | null,
    mesh: TopVisualAssembly | null,
    player: 1 | 2,
    rawDt: number
  ): void {
    if (!state || !mesh) return;
    mesh.root.position.set(state.x, state.y, state.z);
    mesh.root.rotation.set(state.tiltX, 0, state.tiltZ);
    mesh.root.scale.setScalar(state.scaleMultiplier);
    mesh.spinner.rotation.y = state.spinAngle;

    // Spin blur glow halo intensity proportional to RPM!
    const blurOpacity = Math.max(0, Math.min(0.68, (state.rpm - 2600) / 7500));
    const blurMat = mesh.spinBlurMesh.material as THREE.MeshBasicMaterial;
    blurMat.opacity = blurOpacity;
    mesh.spinBlurMesh.visible = blurOpacity > 0.02;

    // Ultimate visual rings & shield overlays
    const ultOn = state.ultActiveTime > 0;
    mesh.ultAuraMesh.visible = ultOn;
    if (ultOn) {
      const pulse = 1 + 0.14 * Math.sin(performance.now() * 0.018);
      mesh.ultAuraMesh.scale.setScalar(pulse);
      (mesh.ultAuraMesh.material as THREE.MeshBasicMaterial).opacity = 0.85;
    }

    const uid = state.char.ultimate.id;
    const showShield = ultOn && (uid === 'auth_2fa' || uid === 'cloud_absorb' || uid === 'sheets_matrix' || uid === 'custom_defense' || uid === 'translate_mirror');
    mesh.shieldMesh.visible = showShield;
    if (showShield) mesh.shieldMesh.rotation.y += rawDt * 3.5;

    const showPhantom = ultOn && uid === 'docs_phantom';
    mesh.phantomMesh.visible = showPhantom;
    if (showPhantom) mesh.phantomMesh.rotation.z += rawDt * 8;

    // Neon motion ribbon trail
    const spd = Math.hypot(state.vx, state.vz);
    const trailColor =
      state.xDashTime > 0
        ? '#38bdf8'
        : ultOn
        ? state.char.ultimate.color
        : player === 1
        ? '#ff3b5c'
        : '#00c2ff';
    this.vfx.updateTrail(player, state.x, state.y, state.z, spd, trailColor, state.xDashTime > 0 ? 1.55 : 1.0);
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.roomHost.stop();
    this.audio.stopSpinVoices();
    this.audio.stopBgm();
    this.clearBattleTops();
    this.clearPreviews();
    this.sceneManager.dispose();
  }
}
