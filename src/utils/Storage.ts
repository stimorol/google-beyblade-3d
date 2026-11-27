import type { ArenaId, ControlMode, MatchFormat, MatchStats, SavedProfile } from '../types';

const STORAGE_KEY = 'google_beyblade_3d_profile_v2';

const DEFAULT_PROFILE: SavedProfile = {
  p1Name: 'PLAYER 1',
  p2Name: 'PLAYER 2',
  preferredArena: 'googleplex',
  preferredFormat: '3v3',
  preferredControl: 'p1_vs_ai',
  sfxVolume: 0.78,
  bgmVolume: 0.42,
  sfxMuted: false,
  bgmMuted: false,
  totalMatches: 0,
  p1Wins: 0,
  p2Wins: 0,
  charWins: {},
  charPicks: {},
};

export function loadProfile(): SavedProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE, charWins: {}, charPicks: {} };
    const parsed = JSON.parse(raw) as Partial<SavedProfile>;
    return {
      ...DEFAULT_PROFILE,
      ...parsed,
      charWins: { ...(parsed.charWins ?? {}) },
      charPicks: { ...(parsed.charPicks ?? {}) },
    };
  } catch {
    return { ...DEFAULT_PROFILE, charWins: {}, charPicks: {} };
  }
}

export function saveProfile(profile: SavedProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota or private browsing restrictions
  }
}

export function updateProfilePreferences(
  patch: Partial<{
    p1Name: string;
    p2Name: string;
    preferredArena: ArenaId;
    preferredFormat: MatchFormat;
    preferredControl: ControlMode;
    sfxVolume: number;
    bgmVolume: number;
    sfxMuted: boolean;
    bgmMuted: boolean;
  }>
): SavedProfile {
  const current = loadProfile();
  const next = { ...current, ...patch };
  saveProfile(next);
  return next;
}

export function recordMatchToProfile(stats: MatchStats, p1Ids: string[], p2Ids: string[]): SavedProfile {
  const profile = loadProfile();
  profile.totalMatches += 1;
  if (stats.winner === 1) profile.p1Wins += 1;
  else if (stats.winner === 2) profile.p2Wins += 1;

  for (const id of [...p1Ids, ...p2Ids]) {
    if (!id.startsWith('custom_')) {
      profile.charPicks[id] = (profile.charPicks[id] ?? 0) + 1;
    }
  }

  const winningIds = stats.winner === 1 ? p1Ids : stats.winner === 2 ? p2Ids : [];
  for (const id of winningIds) {
    if (!id.startsWith('custom_')) {
      profile.charWins[id] = (profile.charWins[id] ?? 0) + 1;
    }
  }

  saveProfile(profile);
  return profile;
}
