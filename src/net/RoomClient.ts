import Peer, { type DataConnection } from 'peerjs';
import {
  normalizeRoomCode,
  roomCodeToPeerId,
  type ClientToHostMsg,
  type HostToClientMsg,
} from './protocol';

export interface RoomClientCallbacks {
  onStatus: (status: 'connecting' | 'connected' | 'disconnected' | 'error', detail?: string) => void;
  onMessage: (msg: HostToClientMsg) => void;
}

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

export class RoomClient {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private connectTimeout: number | null = null;
  private cb: RoomClientCallbacks;

  constructor(callbacks: RoomClientCallbacks) {
    this.cb = callbacks;
  }

  public connect(rawCode: string, playerName: string, preferredSlot: 0 | 1 | 2): void {
    this.disconnect();
    const code = normalizeRoomCode(rawCode);
    if (code.length < 4) {
      this.cb.onStatus('error', '請輸入完整的 4 碼房間代碼');
      return;
    }

    this.cb.onStatus('connecting', `正在連線至房間 ${code}...`);

    const peer = new Peer({
      debug: 0,
      config: ICE_CONFIG,
    });
    this.peer = peer;

    this.connectTimeout = window.setTimeout(() => {
      if (!this.conn?.open) {
        this.cb.onStatus(
          'error',
          '連線逾時：請確認大螢幕已開啟「手機連線」且代碼正確（部分校園 Wi-Fi 可能阻擋 P2P，可改用行動網路重試）'
        );
        this.disconnect(true);
      }
    }, 12000);

    peer.on('open', () => {
      if (this.peer !== peer) return;
      const targetId = roomCodeToPeerId(code);
      const conn = peer.connect(targetId, { reliable: true });
      this.conn = conn;

      conn.on('open', () => {
        if (this.connectTimeout !== null) {
          clearTimeout(this.connectTimeout);
          this.connectTimeout = null;
        }
        this.cb.onStatus('connected', code);
        this.send({ type: 'join', name: playerName.trim() || 'PLAYER', preferredSlot });
      });

      conn.on('data', (raw) => {
        const msg = raw as HostToClientMsg;
        if (msg && typeof msg === 'object' && 'type' in msg) {
          this.cb.onMessage(msg);
        }
      });

      conn.on('close', () => {
        this.clearTimeout();
        this.cb.onStatus('disconnected', '已與大螢幕中斷連線');
      });

      conn.on('error', () => {
        this.clearTimeout();
        this.cb.onStatus('error', '與大螢幕連線失敗，請確認房間代碼並重試');
      });
    });

    peer.on('error', (err: { type?: string; message?: string }) => {
      this.clearTimeout();
      if (err.type === 'peer-unavailable') {
        this.cb.onStatus('error', `找不到房間 ${code}，請確認大螢幕已切換至「手機連線」模式`);
      } else {
        this.cb.onStatus('error', err.message || '無法連線至配對伺服器，請稍後再試');
      }
    });
  }

  public send(msg: ClientToHostMsg): void {
    if (!this.conn || !this.conn.open) return;
    try {
      this.conn.send(msg);
    } catch {
      // ignore
    }
  }

  private clearTimeout(): void {
    if (this.connectTimeout !== null) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  public disconnect(silent = false): void {
    this.clearTimeout();
    if (this.conn) {
      try { this.conn.close(); } catch { /* ignore */ }
      this.conn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch { /* ignore */ }
      this.peer = null;
    }
    if (!silent) {
      this.cb.onStatus('disconnected');
    }
  }
}
