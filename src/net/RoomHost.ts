import Peer, { type DataConnection } from 'peerjs';
import type { SpinDirection, TopType } from '../types';
import {
  generateRoomCode,
  roomCodeToPeerId,
  type ClientToHostMsg,
  type HostToClientMsg,
} from './protocol';

export interface RoomHostCallbacks {
  onRoomOpen: (roomCode: string) => void;
  onRoomError: (message: string) => void;
  onPlayerConnected: (player: 1 | 2, name: string) => void;
  onPlayerDisconnected: (player: 1 | 2) => void;
  onPlayerRename: (player: 1 | 2, name: string) => void;
  onPlayerPickChar: (player: 1 | 2, charId: string) => void;
  onPlayerRemoveSlot: (player: 1 | 2, index: number) => void;
  onPlayerRandomize: (player: 1 | 2) => void;
  onPlayerCustomChar: (
    player: 1 | 2,
    payload: { name: string; dataUrl: string; chosenType: TopType; spinDir: SpinDirection }
  ) => void;
  onPlayerReadyToggle: (player: 1 | 2, ready: boolean) => void;
  onPlayerLaunchStance: (player: 1 | 2, stance: 'outer' | 'inner') => void;
  onPlayerLaunchLock: (player: 1 | 2) => void;
  onPlayerMove: (player: 1 | 2, x: number, z: number) => void;
  onPlayerDash: (player: 1 | 2) => void;
  onPlayerUlt: (player: 1 | 2) => void;
}

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

export class RoomHost {
  private peer: Peer | null = null;
  private conns: Partial<Record<1 | 2, DataConnection>> = {};
  private readyState: Record<1 | 2, boolean> = { 1: false, 2: false };
  private cb: RoomHostCallbacks;

  public roomCode = '';
  public isOpen = false;
  private retryCount = 0;

  constructor(callbacks: RoomHostCallbacks) {
    this.cb = callbacks;
  }

  public start(): void {
    this.stop();
    this.retryCount = 0;
    this.openNewPeer();
  }

  private openNewPeer(): void {
    this.roomCode = generateRoomCode(4);
    const peerId = roomCodeToPeerId(this.roomCode);

    const peer = new Peer(peerId, {
      debug: 0,
      config: ICE_CONFIG,
    });
    this.peer = peer;

    peer.on('open', () => {
      if (this.peer !== peer) return;
      this.isOpen = true;
      this.cb.onRoomOpen(this.roomCode);
    });

    peer.on('connection', (conn) => {
      if (this.peer !== peer) return;
      this.setupIncomingConnection(conn);
    });

    peer.on('error', (err: { type?: string; message?: string }) => {
      if (this.peer !== peer) return;
      if (err.type === 'unavailable-id' && this.retryCount < 4) {
        this.retryCount++;
        peer.destroy();
        this.openNewPeer();
        return;
      }
      this.cb.onRoomError(err.message || '連線伺服器異常，請稍後重試');
    });
  }

  private setupIncomingConnection(conn: DataConnection): void {
    let assignedPlayer: 1 | 2 | null = null;

    conn.on('data', (raw) => {
      const msg = raw as ClientToHostMsg;
      if (!msg || typeof msg !== 'object' || !('type' in msg)) return;

      if (msg.type === 'join') {
        if (assignedPlayer !== null) return;
        const slot = this.allocateSlot(msg.preferredSlot);
        if (!slot) {
          this.safeSend(conn, { type: 'room_full', reason: '房間已滿（已有 P1 與 P2）' });
          setTimeout(() => conn.close(), 300);
          return;
        }
        assignedPlayer = slot;
        this.conns[slot] = conn;
        this.readyState[slot] = false;
        const cleanName = (msg.name || `PLAYER ${slot}`).trim().slice(0, 12) || `PLAYER ${slot}`;
        this.cb.onPlayerConnected(slot, cleanName);
        return;
      }

      if (assignedPlayer === null) return;
      const p = assignedPlayer;

      switch (msg.type) {
        case 'rename':
          this.cb.onPlayerRename(p, (msg.name || `PLAYER ${p}`).trim().slice(0, 12) || `PLAYER ${p}`);
          break;
        case 'pick_char':
          this.readyState[p] = false;
          this.cb.onPlayerPickChar(p, msg.charId);
          break;
        case 'remove_slot':
          this.readyState[p] = false;
          this.cb.onPlayerRemoveSlot(p, msg.index);
          break;
        case 'randomize_team':
          this.readyState[p] = false;
          this.cb.onPlayerRandomize(p);
          break;
        case 'custom_char':
          this.readyState[p] = false;
          this.cb.onPlayerCustomChar(p, msg);
          break;
        case 'ready_toggle':
          this.readyState[p] = Boolean(msg.ready);
          this.cb.onPlayerReadyToggle(p, this.readyState[p]);
          break;
        case 'launch_stance':
          this.cb.onPlayerLaunchStance(p, msg.stance);
          break;
        case 'launch_lock':
          this.cb.onPlayerLaunchLock(p);
          break;
        case 'move':
          this.cb.onPlayerMove(
            p,
            Math.max(-1, Math.min(1, Number(msg.x) || 0)),
            Math.max(-1, Math.min(1, Number(msg.z) || 0))
          );
          break;
        case 'dash':
          this.cb.onPlayerDash(p);
          break;
        case 'ult':
          this.cb.onPlayerUlt(p);
          break;
      }
    });

    const handleClose = () => {
      if (assignedPlayer !== null && this.conns[assignedPlayer] === conn) {
        const p = assignedPlayer;
        delete this.conns[p];
        this.readyState[p] = false;
        this.cb.onPlayerDisconnected(p);
      }
    };

    conn.on('close', handleClose);
    conn.on('error', handleClose);
  }

  private allocateSlot(preferred: 0 | 1 | 2): 1 | 2 | null {
    if (preferred === 1 && !this.conns[1]) return 1;
    if (preferred === 2 && !this.conns[2]) return 2;
    if (!this.conns[1]) return 1;
    if (!this.conns[2]) return 2;
    return null;
  }

  public isPlayerConnected(player: 1 | 2): boolean {
    const conn = this.conns[player];
    return Boolean(conn && conn.open);
  }

  public isPlayerReady(player: 1 | 2): boolean {
    return this.isPlayerConnected(player) && this.readyState[player];
  }

  public setPlayerReady(player: 1 | 2, ready: boolean): void {
    this.readyState[player] = ready;
  }

  public resetReadyStates(): void {
    this.readyState[1] = false;
    this.readyState[2] = false;
  }

  public sendTo(player: 1 | 2, msg: HostToClientMsg): void {
    const conn = this.conns[player];
    if (conn) this.safeSend(conn, msg);
  }

  public broadcast(msg: HostToClientMsg): void {
    this.sendTo(1, msg);
    this.sendTo(2, msg);
  }

  private safeSend(conn: DataConnection, msg: HostToClientMsg): void {
    if (!conn.open) return;
    try {
      conn.send(msg);
    } catch {
      // Ignore transient disconnected send
    }
  }

  public kickPlayer(player: 1 | 2): void {
    const conn = this.conns[player];
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore
      }
      delete this.conns[player];
      this.readyState[player] = false;
      this.cb.onPlayerDisconnected(player);
    }
  }

  public stop(): void {
    this.isOpen = false;
    this.roomCode = '';
    this.readyState[1] = false;
    this.readyState[2] = false;
    for (const p of [1, 2] as const) {
      const c = this.conns[p];
      if (c) {
        try { c.close(); } catch { /* ignore */ }
        delete this.conns[p];
      }
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch { /* ignore */ }
      this.peer = null;
    }
  }
}
