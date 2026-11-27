import type {
  ActiveTopState,
  ArenaConfig,
  ArenaId,
  CameraMode,
  CharacterDef,
  ControlMode,
  GamePhase,
  LaunchConfig,
  MatchFormat,
  MatchStats,
  SpinDirection,
  TopType,
} from '../types';
import QRCode from 'qrcode';
import { CHARACTERS, TYPE_META, getCharacterById, svgToDataUrl } from '../data/characters';
import { buildCustomCharacter, processCustomImage, type ProcessedImageResult } from '../core/ImageProcessor';
import type { FloatingTextPayload, GameController, RemoteLobbyState } from '../core/GameController';
import { buildJoinUrl } from '../net/protocol';
import { downloadMatchReportPng } from './ReportExporter';
import { loadProfile, saveProfile, updateProfilePreferences } from '../utils/Storage';

// ==================== MODERN WEB GUIDANCE: TOP-LAYER DIALOG EXIT FALLBACK ====================
let supportsDisplayTransitionCache: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit(): boolean {
  return Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

async function closeTopLayerDialog(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close();
}

function enhanceDialog(dialog: HTMLDialogElement): void {
  // Light-dismiss fallback for browsers without native closedby="any" (e.g. Safari)
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) void closeTopLayerDialog(dialog);
    });
  }
  // Route Esc / native cancel through top-layer exit animation helper
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    void closeTopLayerDialog(dialog);
  });
}

export class UIManager {
  private game!: GameController;
  private lastStats: MatchStats | null = null;
  private bannerHideTimer: number | null = null;
  private ultHideTimer: number | null = null;

  // Custom image forge state
  private loadedCustomImg: HTMLImageElement | null = null;
  private processedCustom: ProcessedImageResult | null = null;

  // Cached frequently updated DOM elements
  private el = {
    menuScreen: document.getElementById('menu-screen')!,
    launchOverlay: document.getElementById('launch-overlay')!,
    battleHud: document.getElementById('battle-hud')!,
    pauseOverlay: document.getElementById('pause-overlay')!,
    victoryScreen: document.getElementById('victory-screen')!,
    floatingLayer: document.getElementById('floating-layer')!,
    impactFlash: document.getElementById('impact-flash')!,
    ultCutin: document.getElementById('ult-cutin')!,
    ultCutinIcon: document.getElementById('ult-cutin-icon') as HTMLImageElement,
    ultCutinOwner: document.getElementById('ult-cutin-owner')!,
    ultCutinName: document.getElementById('ult-cutin-name')!,
    centerBanner: document.getElementById('center-banner')!,
    centerBannerMain: document.getElementById('center-banner-main')!,
    centerBannerSub: document.getElementById('center-banner-sub')!,

    arenaSpecName: document.getElementById('arena-spec-name')!,
    arenaSpecTag: document.getElementById('arena-spec-tag')!,
    p1NameInput: document.getElementById('p1-name-input') as HTMLInputElement,
    p2NameInput: document.getElementById('p2-name-input') as HTMLInputElement,
    p1Slots: document.getElementById('p1-slots')!,
    p2Slots: document.getElementById('p2-slots')!,
    p1Inspector: document.getElementById('p1-inspector')!,
    p2Inspector: document.getElementById('p2-inspector')!,
    startCtaWrap: document.getElementById('start-cta-wrap')!,
    selectTurnBadge: document.getElementById('select-turn-badge')!,
    characterGrid: document.getElementById('character-grid')!,

    // Launch
    launchP1Panel: document.getElementById('launch-p1-panel')!,
    launchP2Panel: document.getElementById('launch-p2-panel')!,
    launchP1Name: document.getElementById('launch-p1-name')!,
    launchP2Name: document.getElementById('launch-p2-name')!,
    launchP1Cursor: document.getElementById('launch-p1-cursor')!,
    launchP2Cursor: document.getElementById('launch-p2-cursor')!,
    launchP1Status: document.getElementById('launch-p1-status')!,
    launchP2Status: document.getElementById('launch-p2-status')!,
    btnLaunchP1: document.getElementById('btn-launch-p1') as HTMLButtonElement,
    btnLaunchP2: document.getElementById('btn-launch-p2') as HTMLButtonElement,

    // Battle HUD
    hudP1Player: document.getElementById('hud-p1-player')!,
    hudP2Player: document.getElementById('hud-p2-player')!,
    hudP1Top: document.getElementById('hud-p1-top')!,
    hudP2Top: document.getElementById('hud-p2-top')!,
    hudP1HpNum: document.getElementById('hud-p1-hp-num')!,
    hudP2HpNum: document.getElementById('hud-p2-hp-num')!,
    hudP1HpFill: document.getElementById('hud-p1-hp-fill')!,
    hudP2HpFill: document.getElementById('hud-p2-hp-fill')!,
    hudP1HpTrail: document.getElementById('hud-p1-hp-trail')!,
    hudP2HpTrail: document.getElementById('hud-p2-hp-trail')!,
    hudP1Rpm: document.getElementById('hud-p1-rpm')!,
    hudP2Rpm: document.getElementById('hud-p2-rpm')!,
    hudP1RpmFill: document.getElementById('hud-p1-rpm-fill')!,
    hudP2RpmFill: document.getElementById('hud-p2-rpm-fill')!,
    hudP1DashFill: document.getElementById('hud-p1-dash-fill')!,
    hudP2DashFill: document.getElementById('hud-p2-dash-fill')!,
    hudP1UltWrap: document.getElementById('hud-p1-ult-wrap')!,
    hudP2UltWrap: document.getElementById('hud-p2-ult-wrap')!,
    hudP1UltFill: document.getElementById('hud-p1-ult-fill')!,
    hudP2UltFill: document.getElementById('hud-p2-ult-fill')!,
    hudP1UltLabel: document.getElementById('hud-p1-ult-label')!,
    hudP2UltLabel: document.getElementById('hud-p2-ult-label')!,
    hudP1Roster: document.getElementById('hud-p1-roster')!,
    hudP2Roster: document.getElementById('hud-p2-roster')!,
    hudTimer: document.getElementById('hud-timer')!,
    btnCamMode: document.getElementById('btn-cam-mode')!,
    btnQuickMute: document.getElementById('btn-quick-mute')!,
    p1TouchPad: document.getElementById('p1-touch-pad')!,
    p2TouchPad: document.getElementById('p2-touch-pad')!,
    spectatorBadge: document.getElementById('spectator-badge')!,
    btnP1Ult: document.getElementById('btn-p1-ult') as HTMLButtonElement,
    btnP2Ult: document.getElementById('btn-p2-ult') as HTMLButtonElement,

    // Dialogs
    uploadDialog: document.getElementById('upload-dialog') as HTMLDialogElement,
    settingsDialog: document.getElementById('settings-dialog') as HTMLDialogElement,
    qrDialog: document.getElementById('qr-dialog') as HTMLDialogElement,

    // Remote Lobby
    remoteLobbyBar: document.getElementById('remote-lobby-bar')!,
    remoteQrThumb: document.getElementById('remote-qr-thumb') as HTMLImageElement,
    remoteRoomCode: document.getElementById('remote-room-code')!,
    remoteP1Badge: document.getElementById('remote-p1-badge')!,
    remoteP2Badge: document.getElementById('remote-p2-badge')!,
    qrModalImg: document.getElementById('qr-modal-img') as HTMLImageElement,
    qrModalCode: document.getElementById('qr-modal-code')!,
    qrModalUrl: document.getElementById('qr-modal-url')!,
  };

  private lastQrRoomCode = '';

  public bindController(game: GameController): void {
    this.game = game;
    enhanceDialog(this.el.uploadDialog);
    enhanceDialog(this.el.settingsDialog);
    enhanceDialog(this.el.qrDialog);

    const profile = loadProfile();
    this.el.p1NameInput.value = profile.p1Name;
    this.el.p2NameInput.value = profile.p2Name;

    this.buildCharacterGrid();
    this.wireMenuEvents();
    this.wireRemoteEvents();
    this.wireLaunchEvents();
    this.wireHudAndTouchEvents();
    this.wireUploadDialog();
    this.wireSettingsDialog();
    this.wireVictoryEvents();

    // Sync active segmented controls from profile
    this.syncSegmentedButtons();
    this.renderInspector(1, CHARACTERS.find((c) => c.id === 'chrome') ?? CHARACTERS[0]);
    this.renderInspector(2, CHARACTERS.find((c) => c.id === 'gemini') ?? CHARACTERS[5]);
  }

  private getCharIconUrl(char: CharacterDef): string {
    return (
      char.customDataUrl ??
      char.imageUrl ??
      (char.svgMarkup ? svgToDataUrl(char.svgMarkup) : '')
    );
  }

  private attachResilientIcon(imgEl: HTMLImageElement, char: CharacterDef): void {
    const primarySrc = this.getCharIconUrl(char);
    const proxySrc = char.imageUrl ? `https://wsrv.nl/?url=${encodeURIComponent(char.imageUrl)}` : '';
    const fallbackSvg = char.svgMarkup ? svgToDataUrl(char.svgMarkup) : '';
    let retryStep = 0;
    imgEl.onerror = () => {
      if (retryStep === 0 && proxySrc && imgEl.src !== proxySrc) {
        retryStep = 1;
        imgEl.src = proxySrc;
      } else if (retryStep <= 1 && fallbackSvg) {
        retryStep = 2;
        imgEl.src = fallbackSvg;
      }
    };
    imgEl.src = primarySrc;
  }

  private buildCharacterGrid(): void {
    this.el.characterGrid.innerHTML = '';
    for (const char of CHARACTERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'char-btn';
      btn.setAttribute('role', 'listitem');
      btn.title = `${char.name} (${TYPE_META[char.type].label})`;

      const typeDot = `<span class="c-dot" style="background:${TYPE_META[char.type].color}"></span>`;
      const spinBadge = char.spinDir === -1 ? `<span class="c-spin" title="左旋">↺</span>` : '';
      btn.innerHTML = `${spinBadge}${typeDot}<img alt="${char.name}" /><span class="cname">${char.name}</span>`;
      this.attachResilientIcon(btn.querySelector('img')!, char);

      btn.addEventListener('mouseenter', () => {
        const target = this.game.getNextPickTarget();
        const side = target?.player ?? 1;
        this.renderInspector(side, char);
        void this.game.setPreviewCharacter(side, char);
      });

      btn.addEventListener('click', () => {
        const target = this.game.getNextPickTarget();
        if (!target) return;
        this.renderInspector(target.player, char);
        this.game.addCharacterToNextSlot(char);
      });

      this.el.characterGrid.appendChild(btn);
    }
  }

  private wireMenuEvents(): void {
    // Format switcher
    document.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const format = btn.dataset.format as MatchFormat;
        this.game.audio.playUiClick(680);
        this.game.setFormat(format);
        updateProfilePreferences({ preferredFormat: format });
        this.syncSegmentedButtons();
      });
    });

    // Control mode switcher
    document.querySelectorAll<HTMLButtonElement>('[data-control]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.control as ControlMode;
        this.game.audio.playUiClick(700);
        this.game.setControlMode(mode);
        updateProfilePreferences({ preferredControl: mode });
        this.syncSegmentedButtons();
      });
    });

    // Arena switcher
    document.querySelectorAll<HTMLButtonElement>('[data-arena]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const arena = btn.dataset.arena as ArenaId;
        this.game.audio.playUiClick(760);
        this.game.setArena(arena);
        updateProfilePreferences({ preferredArena: arena });
        this.syncSegmentedButtons();
      });
    });

    // Name inputs
    this.el.p1NameInput.addEventListener('input', () => {
      this.game.p1Name = this.el.p1NameInput.value.trim() || 'PLAYER 1';
      updateProfilePreferences({ p1Name: this.game.p1Name });
      this.renderTeamSlots();
    });
    this.el.p2NameInput.addEventListener('input', () => {
      this.game.p2Name = this.el.p2NameInput.value.trim() || 'PLAYER 2';
      updateProfilePreferences({ p2Name: this.game.p2Name });
      this.renderTeamSlots();
    });

    document.getElementById('btn-p1-random')!.addEventListener('click', () => this.game.randomizeTeam(1));
    document.getElementById('btn-p2-random')!.addEventListener('click', () => this.game.randomizeTeam(2));
    document.getElementById('btn-random-all')!.addEventListener('click', () => this.game.randomizeBothTeams());
    document.getElementById('btn-start-match')!.addEventListener('click', () => this.game.startMatch());
  }

  private wireRemoteEvents(): void {
    document.getElementById('btn-join-room-mode')!.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('join', '');
      window.location.href = url.toString();
    });

    const openQr = () => {
      if (!this.game.roomHost.roomCode) return;
      this.game.audio.playUiClick(700);
      this.el.qrDialog.showModal();
    };
    this.el.remoteQrThumb.addEventListener('click', openQr);
    document.getElementById('btn-enlarge-qr')!.addEventListener('click', openQr);
    document.getElementById('btn-close-qr')!.addEventListener('click', () => {
      void closeTopLayerDialog(this.el.qrDialog);
    });

    document.getElementById('btn-copy-join-url')!.addEventListener('click', async () => {
      const code = this.game.roomHost.roomCode;
      if (!code) return;
      const btn = document.getElementById('btn-copy-join-url')!;
      try {
        await navigator.clipboard.writeText(buildJoinUrl(code));
        btn.textContent = '✅ 已複製連結！';
        setTimeout(() => { btn.textContent = '📋 複製加入連結'; }, 1800);
      } catch {
        btn.textContent = '請直接複製上方網址';
      }
    });

    document.getElementById('btn-refresh-room')!.addEventListener('click', () => {
      this.game.audio.playUiClick(650);
      this.game.refreshRemoteRoom();
    });
  }

  public onRemoteLobbyChange(state: RemoteLobbyState): void {
    this.el.remoteLobbyBar.classList.toggle('hidden', !state.active);
    if (!state.active) return;

    this.el.p1NameInput.value = this.game.p1Name;
    this.el.p2NameInput.value = this.game.p2Name;

    if (state.error) {
      this.el.remoteRoomCode.textContent = 'ERR';
      this.el.remoteP1Badge.textContent = state.error.slice(0, 18);
      return;
    }

    const code = state.roomCode || '....';
    this.el.remoteRoomCode.textContent = code;
    this.el.qrModalCode.textContent = code;

    if (state.roomCode && state.roomCode !== this.lastQrRoomCode) {
      this.lastQrRoomCode = state.roomCode;
      const joinUrl = buildJoinUrl(state.roomCode);
      this.el.qrModalUrl.textContent = joinUrl;
      void QRCode.toDataURL(joinUrl, {
        width: 320,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      }).then((dataUrl) => {
        this.el.remoteQrThumb.src = dataUrl;
        this.el.qrModalImg.src = dataUrl;
      });
    }

    this.el.remoteP1Badge.className = `peer-badge p1 ${state.p1Connected ? 'connected' : ''}`;
    this.el.remoteP1Badge.textContent = state.p1Connected
      ? `📱 ${this.game.p1Name} ${state.p1Ready ? '✅' : '選角中'}`
      : '⏳ P1 等待掃碼';

    this.el.remoteP2Badge.className = `peer-badge p2 ${state.p2Connected ? 'connected' : ''}`;
    this.el.remoteP2Badge.textContent = state.p2Connected
      ? `📱 ${this.game.p2Name} ${state.p2Ready ? '✅' : '選角中'}`
      : '⏳ P2 等待 (AI代打)';
  }

  private syncSegmentedButtons(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((b) =>
      b.classList.toggle('active', b.dataset.format === this.game.format)
    );
    document.querySelectorAll<HTMLButtonElement>('[data-control]').forEach((b) =>
      b.classList.toggle('active', b.dataset.control === this.game.controlMode)
    );
    document.querySelectorAll<HTMLButtonElement>('[data-arena]').forEach((b) =>
      b.classList.toggle('active', b.dataset.arena === this.game.arenaId)
    );
  }

  private wireLaunchEvents(): void {
    document.querySelectorAll<HTMLButtonElement>('.stance-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = Number(btn.dataset.p) as 1 | 2;
        const stance = btn.dataset.stance as 'outer' | 'inner';
        this.game.setLaunchStance(p, stance);
        document.querySelectorAll<HTMLButtonElement>(`.stance-btn[data-p="${p}"]`).forEach((b) =>
          b.classList.toggle('active', b.dataset.stance === stance)
        );
      });
    });

    this.el.btnLaunchP1.addEventListener('click', () => this.game.lockLaunch(1));
    this.el.btnLaunchP2.addEventListener('click', () => this.game.lockLaunch(2));
  }

  private wireHudAndTouchEvents(): void {
    this.el.btnCamMode.addEventListener('click', () => this.game.cycleCameraMode());
    document.getElementById('btn-pause')!.addEventListener('click', () => this.game.togglePause());
    document.getElementById('btn-hud-menu')!.addEventListener('click', () => this.game.returnToMenu());
    document.getElementById('btn-resume')!.addEventListener('click', () => this.game.togglePause());
    document.getElementById('btn-pause-restart')!.addEventListener('click', () => this.game.startMatch());
    document.getElementById('btn-pause-menu')!.addEventListener('click', () => this.game.returnToMenu());

    this.el.btnQuickMute.addEventListener('click', () => {
      const p = loadProfile();
      const nextMute = !(p.sfxMuted && p.bgmMuted);
      updateProfilePreferences({ sfxMuted: nextMute, bgmMuted: nextMute });
      this.game.audio.configure(p.sfxVolume, p.bgmVolume, nextMute, nextMute);
      this.el.btnQuickMute.textContent = nextMute ? '🔇' : '🔊';
    });

    // Touch D-Pad pointer events
    document.querySelectorAll<HTMLElement>('.dpad').forEach((pad) => {
      const player = Number(pad.dataset.player) as 1 | 2;
      pad.querySelectorAll<HTMLButtonElement>('.dp').forEach((btn) => {
        const dir = btn.dataset.dir;
        const setDir = (active: boolean) => {
          btn.classList.toggle('pressed', active);
          if (!active) {
            this.game.setTouchMove(player, 0, 0);
            return;
          }
          const x = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
          const z = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
          this.game.setTouchMove(player, x, z);
        };
        btn.addEventListener('pointerdown', (e) => { e.preventDefault(); setDir(true); });
        btn.addEventListener('pointerup', () => setDir(false));
        btn.addEventListener('pointerleave', () => setDir(false));
        btn.addEventListener('pointercancel', () => setDir(false));
      });
    });

    document.getElementById('btn-p1-dash')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.game.triggerTouchDash(1);
    });
    this.el.btnP1Ult.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.game.triggerTouchUlt(1);
    });
    document.getElementById('btn-p2-dash')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.game.triggerTouchDash(2);
    });
    this.el.btnP2Ult.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.game.triggerTouchUlt(2);
    });
  }

  private wireUploadDialog(): void {
    const dlg = this.el.uploadDialog;
    const fileInput = document.getElementById('custom-file-input') as HTMLInputElement;
    const previewCanvas = document.getElementById('forge-preview-canvas') as HTMLCanvasElement;
    const dropHint = document.getElementById('forge-drop-hint')!;
    const chkRemoveBg = document.getElementById('forge-remove-bg') as HTMLInputElement;
    const tolSlider = document.getElementById('forge-tolerance') as HTMLInputElement;
    const tolVal = document.getElementById('forge-tol-val')!;
    const nameInput = document.getElementById('forge-name') as HTMLInputElement;
    const typeSelect = document.getElementById('forge-type') as HTMLSelectElement;
    const spinSelect = document.getElementById('forge-spin') as HTMLSelectElement;
    const statsContainer = document.getElementById('forge-stats-bars')!;
    const confirmBtn = document.getElementById('btn-confirm-forge') as HTMLButtonElement;

    const recompute = () => {
      if (!this.loadedCustomImg) return;
      const res = processCustomImage(this.loadedCustomImg, chkRemoveBg.checked, Number(tolSlider.value));
      this.processedCustom = res;
      const ctx = previewCanvas.getContext('2d')!;
      ctx.clearRect(0, 0, 256, 256);
      ctx.drawImage(res.canvas, 0, 0);
      dropHint.classList.add('hidden');
      typeSelect.value = res.suggestedType;
      spinSelect.value = String(res.suggestedSpin);
      confirmBtn.disabled = false;

      statsContainer.innerHTML = this.renderStatBarsHtml(res.stats);
    };

    document.getElementById('btn-open-upload')!.addEventListener('click', () => {
      this.game.audio.playUiClick(680);
      if (!this.game.getNextPickTarget()) {
        // Free last slot on P2 if both teams are already full so user can always forge a custom top!
        this.game.removeCharacterAt(2, this.game.p2Team.length - 1);
      }
      dlg.showModal();
    });

    document.getElementById('btn-close-upload')!.addEventListener('click', () => {
      void closeTopLayerDialog(dlg);
    });

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      nameInput.value = file.name.replace(/\.[^.]+$/, '').slice(0, 12);
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          this.loadedCustomImg = img;
          recompute();
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
      fileInput.value = '';
    });

    chkRemoveBg.addEventListener('change', recompute);
    tolSlider.addEventListener('input', () => {
      tolVal.textContent = tolSlider.value;
      recompute();
    });

    confirmBtn.addEventListener('click', () => {
      if (!this.processedCustom) return;
      const customChar = buildCustomCharacter(
        nameInput.value,
        this.processedCustom,
        typeSelect.value as TopType,
        Number(spinSelect.value) as SpinDirection
      );
      const target = this.game.getNextPickTarget();
      if (target) {
        this.renderInspector(target.player, customChar);
        this.game.addCharacterToNextSlot(customChar);
      }
      void closeTopLayerDialog(dlg);
    });
  }

  private wireSettingsDialog(): void {
    const dlg = this.el.settingsDialog;
    const sfxSlider = document.getElementById('slider-sfx') as HTMLInputElement;
    const bgmSlider = document.getElementById('slider-bgm') as HTMLInputElement;
    const sfxVal = document.getElementById('val-sfx')!;
    const bgmVal = document.getElementById('val-bgm')!;
    const btnSfx = document.getElementById('btn-toggle-sfx')!;
    const btnBgm = document.getElementById('btn-toggle-bgm')!;
    const profileView = document.getElementById('profile-stats-view')!;

    const refreshSettingsView = () => {
      const p = loadProfile();
      sfxSlider.value = String(Math.round(p.sfxVolume * 100));
      bgmSlider.value = String(Math.round(p.bgmVolume * 100));
      sfxVal.textContent = `${sfxSlider.value}%`;
      bgmVal.textContent = `${bgmSlider.value}%`;
      btnSfx.textContent = p.sfxMuted ? 'SFX 🔇' : 'SFX 🔊';
      btnBgm.textContent = p.bgmMuted ? 'BGM 🔇' : 'BGM 🎵';
      this.el.btnQuickMute.textContent = p.sfxMuted && p.bgmMuted ? '🔇' : '🔊';

      const topChars = Object.entries(p.charWins)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([id, wins]) => `${getCharacterById(id)?.name ?? id} (${wins}勝)`)
        .join(' · ');

      profileView.innerHTML = `
        <div class="report-stat"><small>總場數</small><strong>${p.totalMatches}</strong></div>
        <div class="report-stat"><small>P1 / P2 勝場</small><strong>${p.p1Wins} : ${p.p2Wins}</strong></div>
        <div class="report-stat"><small>最強王牌</small><strong style="font-size:0.86rem">${topChars || '尚無紀錄'}</strong></div>
      `;
    };

    const syncAudio = () => {
      const p = loadProfile();
      this.game.audio.configure(p.sfxVolume, p.bgmVolume, p.sfxMuted, p.bgmMuted);
      refreshSettingsView();
    };

    document.getElementById('btn-open-settings')!.addEventListener('click', () => {
      this.game.audio.playUiClick(650);
      refreshSettingsView();
      dlg.showModal();
    });

    document.getElementById('btn-close-settings')!.addEventListener('click', () => {
      void closeTopLayerDialog(dlg);
    });

    sfxSlider.addEventListener('input', () => {
      updateProfilePreferences({ sfxVolume: Number(sfxSlider.value) / 100, sfxMuted: false });
      syncAudio();
    });
    bgmSlider.addEventListener('input', () => {
      updateProfilePreferences({ bgmVolume: Number(bgmSlider.value) / 100, bgmMuted: false });
      syncAudio();
    });
    btnSfx.addEventListener('click', () => {
      const p = loadProfile();
      updateProfilePreferences({ sfxMuted: !p.sfxMuted });
      syncAudio();
    });
    btnBgm.addEventListener('click', () => {
      const p = loadProfile();
      updateProfilePreferences({ bgmMuted: !p.bgmMuted });
      syncAudio();
    });

    document.getElementById('btn-reset-records')!.addEventListener('click', () => {
      const p = loadProfile();
      p.totalMatches = 0;
      p.p1Wins = 0;
      p.p2Wins = 0;
      p.charWins = {};
      p.charPicks = {};
      saveProfile(p);
      refreshSettingsView();
    });
  }

  private wireVictoryEvents(): void {
    document.getElementById('btn-rematch')!.addEventListener('click', () => this.game.startMatch());
    document.getElementById('btn-back-select')!.addEventListener('click', () => this.game.returnToMenu());
    document.getElementById('btn-export-png')!.addEventListener('click', () => {
      if (this.lastStats) downloadMatchReportPng(this.lastStats);
    });
  }

  // ==================== RENDERING HELPERS & CALLBACK HANDLERS ====================

  private renderStatBarsHtml(stats: CharacterDef['stats']): string {
    const rows = [
      { label: '攻擊', val: stats.attack, col: '#ef4444' },
      { label: '防禦', val: stats.defense, col: '#3b82f6' },
      { label: '持久', val: stats.stamina, col: '#22c55e' },
      { label: '重量', val: stats.weight, col: '#f59e0b' },
    ];
    return rows
      .map(
        (r) => `<div class="stat-row">
          <span>${r.label}</span>
          <div class="stat-bar"><i style="width:${r.val}%;background:${r.col}"></i></div>
          <b>${r.val}</b>
        </div>`
      )
      .join('');
  }

  private renderInspector(player: 1 | 2, char: CharacterDef): void {
    const host = player === 1 ? this.el.p1Inspector : this.el.p2Inspector;
    const meta = TYPE_META[char.type];
    const spinStr = char.spinDir === -1 ? '↺左旋' : '↻右旋';
    host.innerHTML = `
      <div class="insp-head">
        <span class="insp-name">${char.name}</span>
        <div class="insp-badges">
          <span class="type-chip" style="background:${meta.color}">${meta.label}</span>
          <span class="spin-chip">${spinStr}</span>
        </div>
      </div>
      ${this.renderStatBarsHtml(char.stats)}
      <div class="insp-ult" style="border-left-color:${char.ultimate.color}">
        <strong>⚡ ${char.ultimate.name}</strong>
        <small>${char.ultimate.effect}</small>
      </div>
    `;
  }

  public renderTeamSlots(): void {
    const cap = this.game.getTeamCapacity();
    const target = this.game.getNextPickTarget();

    const buildRail = (player: 1 | 2, container: HTMLElement, team: CharacterDef[]) => {
      container.innerHTML = '';
      for (let i = 0; i < cap; i++) {
        const char = team[i];
        const btn = document.createElement('button');
        btn.type = 'button';
        const isCurrent = target?.player === player && target.slotIndex === i;
        btn.className = `team-slot p${player} ${char ? 'filled' : ''} ${isCurrent ? 'active-pick' : ''}`;
        if (char) {
          btn.title = `${char.name}（點擊移除）`;
          btn.innerHTML = `<img alt="${char.name}" /><span class="slot-remove">✕</span>`;
          this.attachResilientIcon(btn.querySelector('img')!, char);
          btn.addEventListener('click', () => this.game.removeCharacterAt(player, i));
          btn.addEventListener('mouseenter', () => {
            this.renderInspector(player, char);
            void this.game.setPreviewCharacter(player, char);
          });
        } else {
          btn.innerHTML = `<span class="slot-num">#${i + 1}</span>`;
        }
        container.appendChild(btn);
      }
    };

    buildRail(1, this.el.p1Slots, this.game.p1Team);
    buildRail(2, this.el.p2Slots, this.game.p2Team);

    // Update turn indicator badge & start CTA
    const badge = this.el.selectTurnBadge;
    if (target) {
      const name = target.player === 1 ? this.game.p1Name : this.game.p2Name;
      badge.textContent = `${name} 選擇第 ${target.slotIndex + 1} 顆陀螺`;
      badge.className = `turn-badge p${target.player}-turn`;
      this.el.startCtaWrap.classList.add('hidden');
    } else {
      badge.textContent = `雙方 ${this.game.format.toUpperCase()} 陣容就緒！`;
      badge.className = 'turn-badge ready-turn';
      this.el.startCtaWrap.classList.remove('hidden');
    }
  }

  public onArenaChange(arena: ArenaConfig): void {
    // Sync <meta name="color-scheme"> so CSS :root:has(...) adapts light/dark seamlessly
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = arena.uiTheme;
    this.el.arenaSpecName.textContent = arena.name;
    this.el.arenaSpecTag.textContent = arena.tag;
  }

  public onPhaseChange(phase: GamePhase): void {
    this.el.menuScreen.classList.toggle('hidden', phase !== 'MENU');
    this.el.launchOverlay.classList.toggle('hidden', phase !== 'LAUNCH');
    this.el.battleHud.classList.toggle('hidden', phase !== 'PLAYING' && phase !== 'ROUND_TRANSITION');
    this.el.victoryScreen.classList.toggle('hidden', phase !== 'GAMEOVER');

    if (phase === 'LAUNCH') {
      if (this.el.qrDialog.open) void closeTopLayerDialog(this.el.qrDialog);
      this.el.launchP1Name.textContent = this.game.p1Name;
      this.el.launchP2Name.textContent = this.game.p2Name;
      this.el.launchP1Status.textContent = '';
      this.el.launchP2Status.textContent = '';
      const isRemote = this.game.controlMode === 'remote';
      this.el.launchP1Panel.classList.toggle('hidden', this.game.controlMode === 'ai_vs_ai');
      this.el.launchP2Panel.classList.toggle(
        'hidden',
        this.game.controlMode !== 'p1_vs_p2' && !(isRemote && this.game.roomHost.isPlayerConnected(2))
      );
      this.el.btnLaunchP1.disabled = false;
      this.el.btnLaunchP2.disabled = false;
    }

    if (phase === 'PLAYING') {
      this.el.hudP1Player.textContent = this.game.p1Name;
      this.el.hudP2Player.textContent = this.game.p2Name;
      this.buildHudRosterPips();

      const mode = this.game.controlMode;
      if (mode === 'remote') {
        this.el.p1TouchPad.classList.add('hidden');
        this.el.p2TouchPad.classList.add('hidden');
        this.el.spectatorBadge.classList.remove('hidden');
        this.el.spectatorBadge.textContent = `📱 手機無線連線對戰中 (房號 ${this.game.roomHost.roomCode}) • 按 C 切換鏡頭`;
      } else {
        this.el.p1TouchPad.classList.toggle('hidden', mode === 'ai_vs_ai');
        this.el.p2TouchPad.classList.toggle('hidden', mode !== 'p1_vs_p2');
        this.el.spectatorBadge.classList.toggle('hidden', mode !== 'ai_vs_ai');
        this.el.spectatorBadge.textContent = 'AI 自動觀戰中 • 按 C 切換鏡頭';
      }
    }
  }

  public onLaunchTick(p1Cursor: number, p2Cursor: number, l1: LaunchConfig, l2: LaunchConfig): void {
    if (!l1.locked) {
      this.el.launchP1Cursor.style.left = `${p1Cursor}%`;
    } else {
      this.el.btnLaunchP1.disabled = true;
      this.el.launchP1Status.textContent = l1.isPerfect ? '⚡ PERFECT LAUNCH! (+15% RPM)' : `已鎖定 (${Math.round(l1.power * 100)}%)`;
      this.el.launchP1Status.style.color = l1.isPerfect ? '#facc15' : '';
    }
    if (!l2.locked) {
      this.el.launchP2Cursor.style.left = `${p2Cursor}%`;
    } else {
      this.el.btnLaunchP2.disabled = true;
      this.el.launchP2Status.textContent = l2.isPerfect ? '⚡ PERFECT LAUNCH! (+15% RPM)' : `已鎖定 (${Math.round(l2.power * 100)}%)`;
      this.el.launchP2Status.style.color = l2.isPerfect ? '#facc15' : '';
    }
  }

  private buildHudRosterPips(): void {
    const build = (team: CharacterDef[], host: HTMLElement, player: 1 | 2) => {
      host.innerHTML = '';
      team.forEach((char, idx) => {
        const div = document.createElement('div');
        div.id = `hud-pip-${player}-${idx}`;
        div.className = 'hud-pip';
        div.innerHTML = `<img alt="${char.name}" />`;
        this.attachResilientIcon(div.querySelector('img')!, char);
        host.appendChild(div);
      });
    };
    build(this.game.p1Team, this.el.hudP1Roster, 1);
    build(this.game.p2Team, this.el.hudP2Roster, 2);
  }

  public onHudUpdate(
    top1: ActiveTopState | null,
    top2: ActiveTopState | null,
    p1Idx: number,
    p2Idx: number,
    elapsedSec: number
  ): void {
    const mins = Math.floor(elapsedSec / 60).toString().padStart(2, '0');
    const secs = Math.floor(elapsedSec % 60).toString().padStart(2, '0');
    this.el.hudTimer.textContent = `${mins}:${secs}`;

    const syncSide = (
      top: ActiveTopState | null,
      idx: number,
      player: 1 | 2,
      topEl: HTMLElement,
      hpNum: HTMLElement,
      hpFill: HTMLElement,
      hpTrail: HTMLElement,
      rpmText: HTMLElement,
      rpmFill: HTMLElement,
      dashFill: HTMLElement,
      ultWrap: HTMLElement,
      ultFill: HTMLElement,
      ultLabel: HTMLElement,
      ultBtn: HTMLButtonElement
    ) => {
      const team = player === 1 ? this.game.p1Team : this.game.p2Team;
      team.forEach((_, i) => {
        const pip = document.getElementById(`hud-pip-${player}-${i}`);
        if (!pip) return;
        pip.classList.toggle('ko', i < idx);
        pip.classList.toggle('active', i === idx && Boolean(top?.alive));
      });

      if (!top) {
        hpFill.style.width = '0%';
        hpTrail.style.width = '0%';
        hpNum.textContent = 'KO';
        rpmText.textContent = '0 RPM';
        rpmFill.style.width = '0%';
        ultBtn.disabled = true;
        return;
      }

      topEl.textContent = `${top.char.name} ${top.spinDir === -1 ? '↺' : '↻'}`;
      const hpPct = Math.max(0, Math.min(100, (top.hp / top.maxHp) * 100));
      hpFill.style.width = `${hpPct}%`;
      hpTrail.style.width = `${hpPct}%`;
      hpNum.textContent = `${Math.ceil(top.hp)} / ${top.maxHp}`;

      const rpmPct = Math.max(0, Math.min(100, (top.rpm / top.maxRpm) * 100));
      rpmText.textContent = `${Math.round(top.rpm).toLocaleString()} RPM`;
      rpmText.style.color = rpmPct < 26 ? '#ef4444' : '';
      rpmFill.style.width = `${rpmPct}%`;

      dashFill.style.width = `${Math.min(100, top.dashEnergy)}%`;
      const ultPct = Math.min(100, Math.floor(top.ultGauge));
      ultFill.style.width = `${ultPct}%`;
      const ready = ultPct >= 100;
      ultWrap.classList.toggle('ready', ready);
      ultLabel.textContent = ready
        ? `⚡ ${top.char.ultimate.name}`
        : `ULT ${ultPct}%`;
      ultBtn.disabled = !ready;
    };

    syncSide(
      top1, p1Idx, 1,
      this.el.hudP1Top, this.el.hudP1HpNum, this.el.hudP1HpFill, this.el.hudP1HpTrail,
      this.el.hudP1Rpm, this.el.hudP1RpmFill, this.el.hudP1DashFill,
      this.el.hudP1UltWrap, this.el.hudP1UltFill, this.el.hudP1UltLabel, this.el.btnP1Ult
    );
    syncSide(
      top2, p2Idx, 2,
      this.el.hudP2Top, this.el.hudP2HpNum, this.el.hudP2HpFill, this.el.hudP2HpTrail,
      this.el.hudP2Rpm, this.el.hudP2RpmFill, this.el.hudP2DashFill,
      this.el.hudP2UltWrap, this.el.hudP2UltFill, this.el.hudP2UltLabel, this.el.btnP2Ult
    );
  }

  public onBanner(main: string, sub: string, color: string): void {
    this.el.centerBanner.classList.remove('hidden');
    this.el.centerBannerSub.textContent = sub;
    this.el.centerBannerMain.textContent = main;
    this.el.centerBannerMain.style.color = color;
    this.el.centerBannerMain.style.animation = 'none';
    void this.el.centerBannerMain.offsetWidth;
    this.el.centerBannerMain.style.animation = '';

    if (this.bannerHideTimer !== null) clearTimeout(this.bannerHideTimer);
    this.bannerHideTimer = window.setTimeout(() => {
      this.el.centerBanner.classList.add('hidden');
    }, 1050);
  }

  public onUltCutIn(player: 1 | 2, char: CharacterDef, iconUrl: string): void {
    this.el.ultCutin.style.setProperty('--ult-col', char.ultimate.color);
    this.el.ultCutinIcon.src = iconUrl;
    this.el.ultCutinOwner.textContent = `${player === 1 ? this.game.p1Name : this.game.p2Name} • ${char.name}`;
    this.el.ultCutinName.textContent = char.ultimate.name;
    this.el.ultCutin.classList.add('show');

    if (this.ultHideTimer !== null) clearTimeout(this.ultHideTimer);
    this.ultHideTimer = window.setTimeout(() => {
      this.el.ultCutin.classList.remove('show');
    }, 1300);
  }

  public onFloatingText(payload: FloatingTextPayload): void {
    const div = document.createElement('div');
    div.className = `float-dmg ${payload.kind}`;
    div.textContent = payload.text;
    div.style.left = `${payload.screenX}px`;
    div.style.top = `${payload.screenY}px`;
    this.el.floatingLayer.appendChild(div);
    window.setTimeout(() => div.remove(), 850);
  }

  public onImpactFlash(color: string, opacity: number): void {
    const f = this.el.impactFlash;
    f.style.transition = 'none';
    f.style.background = color;
    f.style.opacity = String(opacity);
    void f.offsetWidth;
    f.style.transition = 'opacity 0.28s ease-out';
    f.style.opacity = '0';
  }

  public onPauseChange(paused: boolean): void {
    this.el.pauseOverlay.classList.toggle('hidden', !paused);
  }

  public onCameraModeChange(mode: CameraMode): void {
    const labels: Record<CameraMode, string> = {
      dynamic: '動態鏡',
      topdown: '俯視鏡',
      cinematic: '電影鏡',
    };
    this.el.btnCamMode.textContent = labels[mode];
  }

  public onMatchFinished(stats: MatchStats): void {
    this.lastStats = stats;
    const winnerEl = document.getElementById('victory-winner-name')!;
    const eyebrow = document.getElementById('victory-eyebrow')!;
    const scoreline = document.getElementById('victory-scoreline')!;
    const reportGrid = document.getElementById('report-grid')!;
    const reportRounds = document.getElementById('report-rounds')!;

    if (stats.winner === 0) {
      eyebrow.textContent = 'DOUBLE KNOCKOUT';
      winnerEl.textContent = 'DRAW!';
      winnerEl.style.color = '#facc15';
    } else {
      eyebrow.textContent = 'THE WINNER IS';
      winnerEl.textContent = stats.winner === 1 ? stats.p1Name : stats.p2Name;
      winnerEl.style.color = stats.winner === 1 ? '#ff3b5c' : '#38bdf8';
    }

    scoreline.textContent = `${stats.p1Name} ${stats.p1Score} : ${stats.p2Score} ${stats.p2Name}  •  ${stats.arenaName}  •  ${stats.durationSeconds.toFixed(1)}s`;

    reportGrid.innerHTML = `
      <div class="report-stat"><small>總碰撞</small><strong>${stats.totalCollisions}</strong></div>
      <div class="report-stat"><small>最高單擊</small><strong>${stats.maxSingleHit}</strong><em>${stats.maxSingleHitBy || '-'}</em></div>
      <div class="report-stat"><small>最高連擊</small><strong>${stats.maxCombo} HIT</strong></div>
      <div class="report-stat"><small>MVP 陀螺</small><strong>${stats.mvp?.charName ?? '-'}</strong><em>傷 ${stats.mvp?.damageDealt ?? 0} / KO ${stats.mvp?.kos ?? 0}</em></div>
    `;

    const finishTags: Record<string, string> = {
      BURST: '💥 BURST',
      XTREME: '⚡ XTREME',
      OVER: '💨 OVER',
      SPIN: '🌀 SPIN',
      DRAW: '⚖️ DRAW',
    };
    reportRounds.innerHTML = stats.finishes
      .map(
        (f) => `<span class="round-pill">R${f.round} ${finishTags[f.type]} • ${f.winner === 0 ? '平手' : `${f.winnerTop} 勝`}</span>`
      )
      .join('');
  }
}
