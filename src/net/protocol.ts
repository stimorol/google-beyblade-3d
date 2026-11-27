import type { GamePhase, MatchFormat, SpinDirection, TopType } from '../types';

export const PEER_ID_PREFIX = 'gbey26-';

// Avoid visually ambiguous characters (0/O, 1/I/L) for big-screen projector readability
const ROOM_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRoomCode(length = 4): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
  }
  return code;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function roomCodeToPeerId(code: string): string {
  return `${PEER_ID_PREFIX}${normalizeRoomCode(code)}`;
}

export function buildJoinUrl(code: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('join', normalizeRoomCode(code));
  return url.toString();
}

export interface RemoteTeamSlotSummary {
  id: string;
  name: string;
  iconUrl: string;
}

export interface RemotePlayerHudSnapshot {
  connected: boolean;
  name: string;
  topName: string;
  topIcon: string;
  hp: number;
  maxHp: number;
  rpm: number;
  maxRpm: number;
  dashEnergy: number;
  ultGauge: number;
  ultName: string;
  ultReady: boolean;
  alive: boolean;
  activeIdx: number;
  teamSize: number;
}

export type ClientToHostMsg =
  | { type: 'join'; name: string; preferredSlot: 0 | 1 | 2 }
  | { type: 'rename'; name: string }
  | { type: 'pick_char'; charId: string }
  | { type: 'remove_slot'; index: number }
  | { type: 'randomize_team' }
  | {
      type: 'custom_char';
      name: string;
      dataUrl: string;
      chosenType: TopType;
      spinDir: SpinDirection;
    }
  | { type: 'ready_toggle'; ready: boolean }
  | { type: 'launch_stance'; stance: 'outer' | 'inner' }
  | { type: 'launch_lock' }
  | { type: 'move'; x: number; z: number }
  | { type: 'dash' }
  | { type: 'ult' };

export type HostToClientMsg =
  | {
      type: 'welcome';
      player: 1 | 2;
      roomCode: string;
      format: MatchFormat;
      phase: GamePhase;
      team: RemoteTeamSlotSummary[];
      ready: boolean;
    }
  | { type: 'room_full'; reason: string }
  | {
      type: 'lobby_sync';
      format: MatchFormat;
      phase: GamePhase;
      team: RemoteTeamSlotSummary[];
      ready: boolean;
      opponentConnected: boolean;
      opponentName: string;
      opponentReady: boolean;
    }
  | {
      type: 'launch_sync';
      cursor: number;
      stance: 'outer' | 'inner';
      locked: boolean;
      isPerfect: boolean;
      power: number;
    }
  | {
      type: 'battle_hud';
      phase: GamePhase;
      self: RemotePlayerHudSnapshot;
      oppName: string;
      oppHpPct: number;
    }
  | { type: 'haptic'; pattern: number | number[] }
  | {
      type: 'match_over';
      winner: 0 | 1 | 2;
      p1Name: string;
      p2Name: string;
      p1Score: number;
      p2Score: number;
      mvpName: string;
    };
