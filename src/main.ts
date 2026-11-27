async function bootstrap(): Promise<void> {
  const params = new URLSearchParams(window.location.search);

  // Kahoot-style Mobile Controller Mode: skips downloading & initializing Three.js completely!
  if (params.has('join')) {
    const { ControllerApp } = await import('./ui/ControllerApp');
    new ControllerApp(params.get('join') ?? '');
    return;
  }

  const container = document.getElementById('game-canvas');
  if (!container) return;

  const [{ GameController }, { UIManager }] = await Promise.all([
    import('./core/GameController'),
    import('./ui/UIManager'),
  ]);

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
    onRemoteLobbyChange: (state) => ui.onRemoteLobbyChange(state),
  });

  ui.bindController(game);
  game.init();
}

void bootstrap();
