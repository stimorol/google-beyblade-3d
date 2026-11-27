import type { MatchStats } from '../types';

/**
 * Generates a high-resolution 1200x630 esports battle report card PNG and triggers download.
 */
export function downloadMatchReportPng(stats: MatchStats): void {
  const W = 1200;
  const H = 630;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Background rich esports gradient
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#070b18');
  bg.addColorStop(0.5, '#0f172a');
  bg.addColorStop(1, '#111827');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Google 4-color top accent bar
  const gColors = ['#4285F4', '#EA4335', '#FBBC05', '#34A853'];
  gColors.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect((W / 4) * i, 0, W / 4, 8);
  });

  // Subtle diagonal geometric glow accents
  ctx.save();
  ctx.globalAlpha = 0.14;
  ctx.fillStyle = stats.winner === 1 ? '#ff3b5c' : stats.winner === 2 ? '#00c2ff' : '#facc15';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(540, 0);
  ctx.lineTo(360, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Header metadata
  ctx.fillStyle = '#94a3b8';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(`Google 陀螺生死鬥  •  ${stats.arenaName}  •  ${stats.format.toUpperCase()}`, 52, 62);

  // Winner Headline
  const winnerLabel =
    stats.winner === 0
      ? 'DRAW — 勢均力敵！'
      : `WINNER: ${stats.winner === 1 ? stats.p1Name : stats.p2Name}`;
  ctx.fillStyle = stats.winner === 1 ? '#ff4d6d' : stats.winner === 2 ? '#38bdf8' : '#facc15';
  ctx.font = '900 58px system-ui, -apple-system, sans-serif';
  ctx.fillText(winnerLabel, 52, 140);

  // Match Score & Duration
  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 30px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    `${stats.p1Name}  ${stats.p1Score}  :  ${stats.p2Score}  ${stats.p2Name}`,
    52,
    194
  );
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(`對戰時長 ${stats.durationSeconds.toFixed(1)}s`, 52, 228);

  // 4 Key Metric Cards
  const cards = [
    { label: '總撞擊次數', value: `${stats.totalCollisions}`, color: '#38bdf8' },
    { label: '最高單擊傷害', value: `${stats.maxSingleHit}`, sub: stats.maxSingleHitBy || '-', color: '#fb7185' },
    { label: '最長連擊數', value: `${stats.maxCombo} HIT`, color: '#facc15' },
    { label: 'MVP 陀螺', value: stats.mvp ? stats.mvp.charName : '-', sub: stats.mvp ? `傷 ${stats.mvp.damageDealt} / KO ${stats.mvp.kos}` : '', color: '#34d399' },
  ];

  cards.forEach((c, idx) => {
    const cx = 52 + idx * 278;
    const cy = 266;
    const cw = 260;
    const ch = 148;

    ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
    roundRect(ctx, cx, cy, cw, ch, 16);
    ctx.fill();

    ctx.strokeStyle = c.color;
    ctx.lineWidth = 2;
    roundRect(ctx, cx, cy, cw, ch, 16);
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 18px system-ui, sans-serif';
    ctx.fillText(c.label, cx + 20, cy + 36);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 36px system-ui, sans-serif';
    ctx.fillText(c.value.slice(0, 11), cx + 20, cy + 92);

    if (c.sub) {
      ctx.fillStyle = c.color;
      ctx.font = '700 16px system-ui, sans-serif';
      ctx.fillText(c.sub, cx + 20, cy + 126);
    }
  });

  // Round-by-round finish log
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '800 20px system-ui, sans-serif';
  ctx.fillText('回合決勝紀錄', 52, 462);

  const finishLabels: Record<string, string> = {
    BURST: 'BURST 爆裂',
    XTREME: 'XTREME 擊飛',
    OVER: 'OVER 出界',
    SPIN: 'SPIN 持久勝',
    DRAW: 'DRAW 雙爆',
  };

  stats.finishes.slice(0, 5).forEach((f, idx) => {
    const fy = 498 + idx * 26;
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 17px system-ui, sans-serif';
    const wStr = f.winner === 0 ? '平手' : `${f.winnerTop} 擊敗 ${f.loserTop}`;
    ctx.fillText(`R${f.round}  [${finishLabels[f.type] ?? f.type}]  ${wStr}`, 52, fy);
  });

  // Footer watermark
  ctx.fillStyle = '#64748b';
  ctx.font = '600 16px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`Copyright © 2026 Hao · GEG Taiwan. All Rights Reserved.  •  ${new Date().toLocaleDateString('zh-TW')}`, W - 52, H - 30);

  const link = document.createElement('a');
  link.download = `google-beyblade-report-${Date.now()}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
