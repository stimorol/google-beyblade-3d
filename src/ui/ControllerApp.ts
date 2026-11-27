import { CHARACTERS, TYPE_META, svgToDataUrl } from '../data/characters';
import { RoomClient } from '../net/RoomClient';
import {
  normalizeRoomCode,
  type HostToClientMsg,
  type RemoteTeamSlotSummary,
} from '../net/protocol';
import type { GamePhase, MatchFormat, SpinDirection, TopType } from '../types';

const NICK_KEY = 'google_beyblade_phone_nick';

function vibrate(pattern: number | number[]): void {
  try {
    if ('vibrate' in navigator) navigator.vibrate(pattern);
  } catch {
    // ignore unsupported browsers
  }
}

export class ControllerApp {
  private root: HTMLElement;
  private client: RoomClient;

  private player: 1 | 2 = 1;
  private roomCode = '';
  private format: MatchFormat = '3v3';
  private team: RemoteTeamSlotSummary[] = [];
  private ready = false;
  private preferredSlot: 0 | 1 | 2 = 0;
  private prevUltReady = false;

  // Throttled joystick state
  private lastMoveSent = 0;

  // DOM refs
  private views!: {
    join: HTMLElement;
    lobby: HTMLElement;
    launch: HTMLElement;
    gamepad: HTMLElement;
    over: HTMLElement;
  };

  constructor(initialRoomCode: string) {
    this.root = document.createElement('div');
    this.root.className = 'ctrl-root';
    document.body.appendChild(this.root);

    this.client = new RoomClient({
      onStatus: (status, detail) => this.handleConnectionStatus(status, detail),
      onMessage: (msg) => this.handleHostMessage(msg),
    });

    this.renderShell(initialRoomCode);
    this.bindEvents();
  }

  private renderShell(initialRoomCode: string): void {
    const savedNick = localStorage.getItem(NICK_KEY) || '';
    const preCode = normalizeRoomCode(initialRoomCode);

    this.root.innerHTML = `
      <!-- 1. JOIN VIEW -->
      <div id="cv-join" class="ctrl-view">
        <div class="ctrl-join-wrap">
          <div class="ctrl-join-card">
            <h1 class="ctrl-join-title">Google 陀螺生死鬥</h1>
            <input id="c-code" class="ctrl-code-input" type="text" maxlength="6" placeholder="輸入 4 碼" value="${preCode}" autocomplete="off" />
            <input id="c-nick" class="ctrl-text-input" type="text" maxlength="12" placeholder="輸入參賽暱稱" value="${savedNick}" />
            <div class="ctrl-slot-picker">
              <button type="button" class="ctrl-slot-opt active" data-slot="0">自動分配</button>
              <button type="button" class="ctrl-slot-opt" data-slot="1">紅方 P1</button>
              <button type="button" class="ctrl-slot-opt" data-slot="2">藍方 P2</button>
            </div>
            <button type="button" id="c-btn-join" class="ctrl-primary-btn">連線加入對戰室</button>
            <div id="c-join-status" class="ctrl-status-msg"></div>
            <button type="button" id="c-btn-back-host" class="ctrl-ghost-btn">切換回大螢幕主機畫面</button>
          </div>
        </div>
      </div>

      <!-- 2. LOBBY / CHARACTER SELECT VIEW -->
      <div id="cv-lobby" class="ctrl-view hidden">
        <div class="ctrl-topbar">
          <span id="c-team-badge" class="ctrl-team-pill">紅方 P1</span>
          <span id="c-room-tag" class="ctrl-room-tag">房號 ----</span>
          <button type="button" id="c-btn-leave" class="ctrl-chip-btn">離開</button>
        </div>

        <div class="ctrl-lobby-slots">
          <div id="c-slots-row" class="ctrl-slots-row"></div>
          <div class="ctrl-lobby-tools">
            <button type="button" id="c-btn-rand" class="ctrl-chip-btn">🎲 隨機</button>
            <label class="ctrl-chip-btn" for="c-custom-file">📷 自訂圖</label>
            <input type="file" id="c-custom-file" accept="image/*" hidden />
          </div>
        </div>

        <div class="ctrl-roster-scroll">
          <div id="c-roster-grid" class="ctrl-roster-grid"></div>
        </div>

        <div class="ctrl-ready-bar">
          <div id="c-opp-note" class="ctrl-opp-note">等待對手加入或由大螢幕開戰</div>
          <button type="button" id="c-btn-ready" class="ctrl-ready-btn" disabled>選擇滿陀螺後準備</button>
        </div>
      </div>

      <!-- 3. LAUNCH MINI-GAME VIEW -->
      <div id="cv-launch" class="ctrl-view hidden">
        <div class="ctrl-topbar">
          <span id="c-launch-badge" class="ctrl-team-pill">發射準備</span>
          <span class="ctrl-room-tag">看大螢幕倒數！</span>
        </div>
        <div class="ctrl-launch-body">
          <div class="ctrl-launch-title">3 · 2 · 1 · GO SHOOT!</div>
          <div class="ctrl-launch-stance">
            <button type="button" class="ctrl-stance-btn active" data-cstance="outer">⚡ 外圈強攻</button>
            <button type="button" class="ctrl-stance-btn" data-cstance="inner">🛡 內圈穩守</button>
          </div>
          <div class="ctrl-power-track">
            <div class="ctrl-power-perfect"></div>
            <div id="c-power-cursor" class="ctrl-power-cursor" style="left:50%"></div>
          </div>
          <button type="button" id="c-btn-fire" class="ctrl-launch-fire">⚡ 拉繩發射！</button>
          <div id="c-launch-msg" class="ctrl-status-msg"></div>
        </div>
      </div>

      <!-- 4. WIRELESS GAMEPAD VIEW -->
      <div id="cv-gamepad" class="ctrl-view hidden">
        <div class="ctrl-gamepad-wrap">
          <div class="ctrl-hud-strip">
            <div class="ctrl-hud-row">
              <div class="ctrl-hud-top">
                <img id="c-hud-icon" alt="" />
                <span id="c-hud-topname">Chrome</span>
              </div>
              <span id="c-hud-hp">1200 / 1200</span>
            </div>
            <div class="ctrl-bar"><i id="c-hud-hp-bar" style="width:100%;background:var(--team-col,#ff3b5c)"></i></div>
            <div class="ctrl-hud-row" style="font-size:0.75rem;color:#cbd5e1">
              <span id="c-hud-rpm">8,000 RPM</span>
              <span id="c-hud-opp">對手 100%</span>
            </div>
          </div>

          <div class="ctrl-pad-arena">
            <div id="c-joy-zone" class="joy-zone">
              <div id="c-joy-knob" class="joy-knob"></div>
            </div>
            <div class="ctrl-action-col">
              <button type="button" id="c-btn-dash" class="ctrl-big-btn dash">
                <strong>⚡ 衝刺</strong>
                <small id="c-dash-pct">100%</small>
              </button>
              <button type="button" id="c-btn-ult" class="ctrl-big-btn ult" disabled>
                <strong>🔥 必殺</strong>
                <small id="c-ult-txt">0%</small>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 5. GAME OVER VIEW -->
      <div id="cv-over" class="ctrl-view hidden">
        <div class="ctrl-over-body">
          <h2 id="c-over-title" class="ctrl-over-title">🏆 你贏了！</h2>
          <div id="c-over-score" style="font-size:1.1rem;font-weight:800;color:#cbd5e1"></div>
          <div id="c-over-mvp" style="font-size:0.9rem;color:#facc15;font-weight:800"></div>
          <p style="font-size:0.84rem;color:#94a3b8;margin-top:8px">保持此頁面不關閉，大螢幕按「再戰」或「重新選角」會自動同步下一場！</p>
        </div>
      </div>
    `;

    this.views = {
      join: this.root.querySelector('#cv-join')!,
      lobby: this.root.querySelector('#cv-lobby')!,
      launch: this.root.querySelector('#cv-launch')!,
      gamepad: this.root.querySelector('#cv-gamepad')!,
      over: this.root.querySelector('#cv-over')!,
    };

    this.buildPhoneRosterGrid();
  }

  private showView(key: keyof ControllerApp['views']): void {
    (Object.keys(this.views) as Array<keyof ControllerApp['views']>).forEach((k) => {
      this.views[k].classList.toggle('hidden', k !== key);
    });
  }

  private buildPhoneRosterGrid(): void {
    const grid = this.root.querySelector('#c-roster-grid')!;
    grid.innerHTML = '';
    for (const char of CHARACTERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctrl-char-card';
      const meta = TYPE_META[char.type];
      btn.innerHTML = `<img alt="${char.name}" /><strong>${char.name}</strong><small style="color:${meta.color}">${meta.label}${char.spinDir === -1 ? ' ↺' : ''}</small>`;
      const img = btn.querySelector('img')!;
      const primary = char.imageUrl ?? (char.svgMarkup ? svgToDataUrl(char.svgMarkup) : '');
      const proxy = char.imageUrl ? `https://wsrv.nl/?url=${encodeURIComponent(char.imageUrl)}` : '';
      let retried = false;
      img.onerror = () => {
        if (!retried && proxy) {
          retried = true;
          img.src = proxy;
        }
      };
      img.src = primary;

      btn.addEventListener('click', () => {
        vibrate(15);
        this.client.send({ type: 'pick_char', charId: char.id });
      });
      grid.appendChild(btn);
    }
  }

  private bindEvents(): void {
    const codeInput = this.root.querySelector('#c-code') as HTMLInputElement;
    const nickInput = this.root.querySelector('#c-nick') as HTMLInputElement;
    const btnJoin = this.root.querySelector('#c-btn-join') as HTMLButtonElement;

    codeInput.addEventListener('input', () => {
      codeInput.value = normalizeRoomCode(codeInput.value);
    });

    this.root.querySelectorAll<HTMLButtonElement>('.ctrl-slot-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.preferredSlot = Number(btn.dataset.slot) as 0 | 1 | 2;
        this.root.querySelectorAll('.ctrl-slot-opt').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    btnJoin.addEventListener('click', () => {
      const nick = nickInput.value.trim();
      if (nick) localStorage.setItem(NICK_KEY, nick);
      this.client.connect(codeInput.value, nick || 'PLAYER', this.preferredSlot);
    });

    this.root.querySelector('#c-btn-back-host')!.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.delete('join');
      window.location.href = url.toString();
    });

    this.root.querySelector('#c-btn-leave')!.addEventListener('click', () => {
      this.client.disconnect();
      this.showView('join');
    });

    this.root.querySelector('#c-btn-rand')!.addEventListener('click', () => {
      vibrate(20);
      this.client.send({ type: 'randomize_team' });
    });

    this.root.querySelector('#c-btn-ready')!.addEventListener('click', () => {
      vibrate(30);
      this.client.send({ type: 'ready_toggle', ready: !this.ready });
    });

    // Phone photo / gallery custom spinning top upload!
    const fileInput = this.root.querySelector('#c-custom-file') as HTMLInputElement;
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const customName = file.name.replace(/\.[^.]+$/, '').slice(0, 10) || '手機自訂';
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          // Compress neatly to 256x256 PNG for fast WebRTC transfer
          const c = document.createElement('canvas');
          c.width = 256;
          c.height = 256;
          const ctx = c.getContext('2d')!;
          const sc = Math.min(256 / img.width, 256 / img.height);
          const w = img.width * sc;
          const h = img.height * sc;
          ctx.drawImage(img, (256 - w) / 2, (256 - h) / 2, w, h);
          const dataUrl = c.toDataURL('image/png');
          const defaultType: TopType = 'balance';
          const defaultSpin: SpinDirection = 1;
          this.client.send({
            type: 'custom_char',
            name: customName,
            dataUrl,
            chosenType: defaultType,
            spinDir: defaultSpin,
          });
          vibrate([20, 30, 20]);
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
      fileInput.value = '';
    });

    // Launch stance & fire
    this.root.querySelectorAll<HTMLButtonElement>('[data-cstance]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stance = btn.dataset.cstance as 'outer' | 'inner';
        this.root.querySelectorAll('[data-cstance]').forEach((b) => b.classList.toggle('active', b === btn));
        this.client.send({ type: 'launch_stance', stance });
        vibrate(15);
      });
    });

    this.root.querySelector('#c-btn-fire')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      vibrate(40);
      this.client.send({ type: 'launch_lock' });
    });

    // Smooth Multi-Touch Analog Virtual Joystick!
    const joyZone = this.root.querySelector('#c-joy-zone') as HTMLElement;
    const joyKnob = this.root.querySelector('#c-joy-knob') as HTMLElement;
    let activePointerId: number | null = null;

    const updateJoystick = (clientX: number, clientY: number) => {
      const rect = joyZone.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxR = rect.width * 0.36;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;

      const now = performance.now();
      if (now - this.lastMoveSent >= 32) {
        this.lastMoveSent = now;
        this.client.send({ type: 'move', x: dx / maxR, z: dy / maxR });
      }
    };

    const releaseJoystick = () => {
      activePointerId = null;
      joyKnob.style.transform = 'translate(0px, 0px)';
      this.client.send({ type: 'move', x: 0, z: 0 });
    };

    joyZone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      activePointerId = e.pointerId;
      joyZone.setPointerCapture(e.pointerId);
      updateJoystick(e.clientX, e.clientY);
    });

    joyZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== activePointerId) return;
      e.preventDefault();
      updateJoystick(e.clientX, e.clientY);
    });

    joyZone.addEventListener('pointerup', (e) => {
      if (e.pointerId === activePointerId) releaseJoystick();
    });
    joyZone.addEventListener('pointercancel', (e) => {
      if (e.pointerId === activePointerId) releaseJoystick();
    });

    // Dash & Ultimate Tactile Buttons
    this.root.querySelector('#c-btn-dash')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      vibrate(25);
      this.client.send({ type: 'dash' });
    });

    this.root.querySelector('#c-btn-ult')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      vibrate([40, 30, 80]);
      this.client.send({ type: 'ult' });
    });
  }

  private handleConnectionStatus(status: 'connecting' | 'connected' | 'disconnected' | 'error', detail?: string): void {
    const statusEl = this.root.querySelector('#c-join-status')!;
    const btnJoin = this.root.querySelector('#c-btn-join') as HTMLButtonElement;

    if (status === 'connecting') {
      btnJoin.disabled = true;
      statusEl.className = 'ctrl-status-msg';
      statusEl.textContent = detail || '連線中...';
    } else if (status === 'connected') {
      btnJoin.disabled = false;
      statusEl.className = 'ctrl-status-msg';
      statusEl.textContent = '已連線！正在同步大螢幕...';
    } else if (status === 'error') {
      btnJoin.disabled = false;
      statusEl.className = 'ctrl-status-msg err';
      statusEl.textContent = detail || '連線失敗';
      this.showView('join');
    } else {
      btnJoin.disabled = false;
      statusEl.className = 'ctrl-status-msg';
      statusEl.textContent = detail || '';
      this.showView('join');
    }
  }

  private applyTeamTheme(player: 1 | 2): void {
    this.player = player;
    const col = player === 1 ? '#ff3b5c' : '#00a8ff';
    this.root.style.setProperty('--team-col', col);
    const label = player === 1 ? '紅方 PLAYER 1' : '藍方 PLAYER 2';
    this.root.querySelector('#c-team-badge')!.textContent = label;
    this.root.querySelector('#c-launch-badge')!.textContent = label;
    this.root.querySelector('#c-room-tag')!.textContent = `房號 ${this.roomCode}`;
  }

  private renderLobbySlots(): void {
    const cap = this.format === '3v3' ? 3 : 1;
    const row = this.root.querySelector('#c-slots-row')!;
    row.innerHTML = '';
    for (let i = 0; i < cap; i++) {
      const slot = this.team[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ctrl-slot ${slot ? 'filled' : ''}`;
      if (slot) {
        btn.innerHTML = `<img src="${slot.iconUrl}" alt="${slot.name}" />`;
        btn.addEventListener('click', () => {
          vibrate(15);
          this.client.send({ type: 'remove_slot', index: i });
        });
      } else {
        btn.textContent = `#${i + 1}`;
      }
      row.appendChild(btn);
    }

    const readyBtn = this.root.querySelector('#c-btn-ready') as HTMLButtonElement;
    const full = this.team.length >= cap;
    readyBtn.disabled = !full;
    readyBtn.classList.toggle('is-ready', this.ready);
    if (!full) {
      readyBtn.textContent = `請再選 ${cap - this.team.length} 顆陀螺`;
    } else if (this.ready) {
      readyBtn.textContent = '✅ 已準備完成（點擊取消）';
    } else {
      readyBtn.textContent = '確認陣容・準備開戰！';
    }
  }

  private handleHostMessage(msg: HostToClientMsg): void {
    switch (msg.type) {
      case 'room_full': {
        this.client.disconnect(true);
        this.handleConnectionStatus('error', msg.reason);
        break;
      }
      case 'welcome': {
        this.roomCode = msg.roomCode;
        this.format = msg.format;
        this.team = msg.team;
        this.ready = msg.ready;
        this.applyTeamTheme(msg.player);
        this.renderLobbySlots();
        vibrate([25, 30, 25]);
        this.syncViewForPhase(msg.phase);
        break;
      }
      case 'lobby_sync': {
        this.format = msg.format;
        this.team = msg.team;
        this.ready = msg.ready;
        this.renderLobbySlots();
        const oppNote = this.root.querySelector('#c-opp-note')!;
        if (msg.opponentConnected) {
          oppNote.textContent = `對手已連線：${msg.opponentName} ${msg.opponentReady ? '✅ 已就緒' : '選角中...'}`;
        } else {
          oppNote.textContent = '等待另一位玩家掃碼加入（大螢幕也可隨時用 AI 補位開戰）';
        }
        this.syncViewForPhase(msg.phase);
        break;
      }
      case 'launch_sync': {
        this.showView('launch');
        const cursor = this.root.querySelector('#c-power-cursor') as HTMLElement;
        const fireBtn = this.root.querySelector('#c-btn-fire') as HTMLButtonElement;
        const launchMsg = this.root.querySelector('#c-launch-msg')!;
        cursor.style.left = `${msg.cursor}%`;
        fireBtn.disabled = msg.locked;
        if (msg.locked) {
          fireBtn.textContent = msg.isPerfect ? '⚡ PERFECT LAUNCH!' : `已鎖定 (${Math.round(msg.power * 100)}%)`;
          launchMsg.textContent = msg.isPerfect ? '完美發射！初始轉速 +15%' : '準備迎戰！';
        } else {
          fireBtn.textContent = '⚡ 拉繩發射！';
          launchMsg.textContent = '抓準白色黃金區間按下發射！';
        }
        this.root.querySelectorAll<HTMLButtonElement>('[data-cstance]').forEach((b) =>
          b.classList.toggle('active', b.dataset.cstance === msg.stance)
        );
        break;
      }
      case 'battle_hud': {
        this.showView('gamepad');
        const s = msg.self;
        (this.root.querySelector('#c-hud-icon') as HTMLImageElement).src = s.topIcon;
        this.root.querySelector('#c-hud-topname')!.textContent = s.topName;
        this.root.querySelector('#c-hud-hp')!.textContent = s.alive ? `${Math.ceil(s.hp)} / ${s.maxHp}` : 'KO';
        (this.root.querySelector('#c-hud-hp-bar') as HTMLElement).style.width = `${Math.max(0, (s.hp / Math.max(1, s.maxHp)) * 100)}%`;
        const rpmEl = this.root.querySelector('#c-hud-rpm') as HTMLElement;
        rpmEl.textContent = `${Math.round(s.rpm).toLocaleString()} RPM`;
        rpmEl.style.color = s.rpm / Math.max(1, s.maxRpm) < 0.25 ? '#fb7185' : '#cbd5e1';
        this.root.querySelector('#c-hud-opp')!.textContent = `${msg.oppName} ${Math.round(msg.oppHpPct)}%`;

        const dashBtn = this.root.querySelector('#c-btn-dash') as HTMLButtonElement;
        dashBtn.disabled = !s.alive || s.dashEnergy < 42;
        this.root.querySelector('#c-dash-pct')!.textContent = `${Math.floor(s.dashEnergy)}%`;

        const ultBtn = this.root.querySelector('#c-btn-ult') as HTMLButtonElement;
        ultBtn.disabled = !s.alive || !s.ultReady;
        ultBtn.classList.toggle('ready', s.alive && s.ultReady);
        this.root.querySelector('#c-ult-txt')!.textContent = s.ultReady ? s.ultName : `${Math.floor(s.ultGauge)}%`;
        if (s.ultReady && !this.prevUltReady) {
          vibrate([30, 40, 30]);
        }
        this.prevUltReady = s.ultReady;
        break;
      }
      case 'haptic': {
        vibrate(msg.pattern);
        break;
      }
      case 'match_over': {
        this.showView('over');
        const titleEl = this.root.querySelector('#c-over-title') as HTMLElement;
        if (msg.winner === 0) {
          titleEl.textContent = '⚖️ 勢均力敵平手！';
          titleEl.style.color = '#facc15';
        } else if (msg.winner === this.player) {
          titleEl.textContent = '🏆 恭喜獲勝！';
          titleEl.style.color = '#4ade80';
          vibrate([60, 40, 60, 40, 120]);
        } else {
          titleEl.textContent = '💥 惜敗！再接再厲';
          titleEl.style.color = '#fb7185';
        }
        this.root.querySelector('#c-over-score')!.textContent = `${msg.p1Name}  ${msg.p1Score} : ${msg.p2Score}  ${msg.p2Name}`;
        this.root.querySelector('#c-over-mvp')!.textContent = msg.mvpName ? `MVP：${msg.mvpName}` : '';
        break;
      }
    }
  }

  private syncViewForPhase(phase: GamePhase): void {
    if (phase === 'MENU') this.showView('lobby');
    else if (phase === 'LAUNCH') this.showView('launch');
    else if (phase === 'PLAYING' || phase === 'ROUND_TRANSITION') this.showView('gamepad');
    else if (phase === 'GAMEOVER') this.showView('over');
  }
}
