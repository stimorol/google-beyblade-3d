import { GameController } from './core/GameController';
import { UIManager } from './ui/UIManager';

function bootstrap(): void {
  const container = document.getElementById('game-canvas');
  if (!container) return;

  const ui = new UIManager();
  const game = new GameController(container, {
    onPhaseChange: (phase) => ui.onPhaseChange(phase),
    onArenaChange: (arena) => ui.onArenaChange(arena),
    onTeamsChanged: () => ui.renderTeamSlots(),
    onLaunchTick: (c1, c2, l1, l2) => ui.onLaunchTick(c1, c2, l1, l2),
    onBanner: (main, sub, color) => ui.onBanner(main, sub, color),
    onUltCutIn: (player, char, iconUrl) => ui.onUltCutIn(player, char, iconUrl),
    onFloatingText: (payload) => ui.onFloatingText(payload),
    onImpactFlash: (color, opacity) => ui.onImpactFlash(color, opacity),
    onHudUpdate: (t1, t2, i1, i2, elapsed) => ui.onHudUpdate(t1, t2, i1, i2, elapsed),
    onPauseChange: (paused) => ui.onPauseChange(paused),
    onCameraModeChange: (mode) => ui.onCameraModeChange(mode),
    onMatchFinished: (stats) => ui.onMatchFinished(stats),
  });

  ui.bindController(game);
  game.init();
}

bootstrap();
