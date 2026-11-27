import type {
  ActiveTopState,
  ArenaConfig,
  CharacterDef,
  CollisionEvent,
  FinishType,
  LaunchConfig,
  PlayerInput,
  WallHitEvent,
} from '../types';
import { getBowlHeight, getBowlSlope, getPocketAtAngle } from '../data/arenas';

export interface PhysicsCallbacks {
  onCollision: (ev: CollisionEvent) => void;
  onWallHit: (ev: WallHitEvent) => void;
  onFloorScrape: (player: 1 | 2, x: number, y: number, z: number) => void;
  onUltimateActivated: (player: 1 | 2, top: ActiveTopState) => void;
  onDashActivated: (player: 1 | 2, top: ActiveTopState) => void;
  onTopEliminated: (loser: 1 | 2, finishType: FinishType) => void;
}

const FIXED_DT = 1 / 120; // 120Hz physics precision independent of monitor refresh rate!
const GRAVITY = 48;

export class PhysicsEngine {
  private accumulator = 0;
  private hitCooldown = 0;
  private scrapeCooldown1 = 0;
  private scrapeCooldown2 = 0;
  private timeSinceLastClash = 0;

  public reset(): void {
    this.accumulator = 0;
    this.hitCooldown = 0;
    this.scrapeCooldown1 = 0;
    this.scrapeCooldown2 = 0;
    this.timeSinceLastClash = 0;
  }

  public setClashGracePeriod(seconds: number): void {
    this.hitCooldown = Math.max(this.hitCooldown, seconds);
  }

  /**
   * Creates a fully initialized battle top state derived from CharacterDef stats & launch config.
   */
  public createTopState(
    player: 1 | 2,
    char: CharacterDef,
    arena: ArenaConfig,
    launch?: LaunchConfig
  ): ActiveTopState {
    const power = launch ? launch.power : 0.92;
    const perfectBonus = launch?.isPerfect ? 1.15 : 1.0;
    const stance = launch ? launch.stance : char.type === 'attack' ? 'outer' : 'inner';

    const maxHp = Math.round(920 + char.stats.defense * 3.8 + char.stats.weight * 1.4);
    const maxRpm = Math.round((6800 + char.stats.stamina * 34) * power * perfectBonus);
    const radius = 2.28 + ((char.stats.weight - 70) / 100) * 0.22;
    const mass = 12 + char.stats.weight * 0.14;

    const side = player === 1 ? -1 : 1;
    const spawnDist = stance === 'outer' ? arena.arenaRadius * 0.56 : arena.arenaRadius * 0.34;
    const spawnAngle = side === -1 ? Math.PI * 0.85 : -Math.PI * 0.15;
    const sx = Math.cos(spawnAngle) * spawnDist;
    const sz = Math.sin(spawnAngle) * spawnDist;
    const sy = getBowlHeight(arena, spawnDist) + 6.5;

    // Tangential orbital launch velocity
    const launchSpeed = (stance === 'outer' ? 21 : 15) * power * (0.9 + char.stats.attack * 0.002);
    const dirSign = char.spinDir;
    const tx = -Math.sin(spawnAngle) * dirSign;
    const tz = Math.cos(spawnAngle) * dirSign;
    // Inward dive into the curved bowl
    const ix = -Math.cos(spawnAngle);
    const iz = -Math.sin(spawnAngle);

    return {
      player,
      char,
      x: sx,
      y: sy,
      z: sz,
      vx: tx * launchSpeed + ix * (stance === 'outer' ? 11 : 12),
      vy: -7,
      vz: tz * launchSpeed + iz * (stance === 'outer' ? 11 : 12),
      spinAngle: 0,
      rpm: maxRpm,
      maxRpm,
      spinDir: char.spinDir,
      tiltX: (Math.random() - 0.5) * 0.08,
      tiltZ: (Math.random() - 0.5) * 0.08,
      wobblePhase: Math.random() * Math.PI * 2,
      hp: maxHp,
      maxHp,
      dashEnergy: 65,
      ultGauge: launch?.isPerfect ? 28 : 10,
      radius,
      mass,
      ultActiveTime: 0,
      ultMaxDuration: char.ultimate.duration,
      dashBurstTime: 0,
      dashCooldown: 0.4,
      xDashTime: 0,
      xDashDir: char.spinDir,
      xDashCooldown: 0.5,
      stunTime: 0,
      slowTime: 0,
      guaranteedCrit: false,
      comboCount: 0,
      comboTimer: 0,
      algoHitsLeft: 0,
      algoHitTimer: 0,
      grounded: false,
      inPocket: false,
      alive: true,
      scaleMultiplier: 1.0,
      hitRadiusBonus: 0,
    };
  }

  public step(
    dt: number,
    arena: ArenaConfig,
    top1: ActiveTopState | null,
    top2: ActiveTopState | null,
    input1: PlayerInput,
    input2: PlayerInput,
    isBattleActive: boolean,
    callbacks: PhysicsCallbacks
  ): void {
    // Clamp max frame dt to prevent spiral of death on tab switch
    const clampedDt = Math.min(dt, 0.05);
    this.accumulator += clampedDt;

    while (this.accumulator >= FIXED_DT) {
      this.accumulator -= FIXED_DT;
      this.fixedSubstep(FIXED_DT, arena, top1, top2, input1, input2, isBattleActive, callbacks);
    }
  }

  private fixedSubstep(
    dt: number,
    arena: ArenaConfig,
    top1: ActiveTopState | null,
    top2: ActiveTopState | null,
    input1: PlayerInput,
    input2: PlayerInput,
    isBattleActive: boolean,
    callbacks: PhysicsCallbacks
  ): void {
    if (this.hitCooldown > 0) this.hitCooldown = Math.max(0, this.hitCooldown - dt);
    if (this.scrapeCooldown1 > 0) this.scrapeCooldown1 = Math.max(0, this.scrapeCooldown1 - dt);
    if (this.scrapeCooldown2 > 0) this.scrapeCooldown2 = Math.max(0, this.scrapeCooldown2 - dt);

    if (isBattleActive) {
      this.timeSinceLastClash += dt;
    }

    if (top1 && top1.alive) {
      this.updateSingleTop(dt, arena, top1, top2, input1, isBattleActive, callbacks);
    }
    if (top2 && top2.alive) {
      this.updateSingleTop(dt, arena, top2, top1, input2, isBattleActive, callbacks);
    }

    if (isBattleActive && top1 && top2 && top1.alive && top2.alive && !top1.inPocket && !top2.inPocket) {
      this.resolveTopCollision(arena, top1, top2, callbacks);
    }

    // Check elimination conditions after motion & clash
    if (isBattleActive) {
      if (top1 && top1.alive) this.checkElimination(arena, top1, callbacks);
      if (top2 && top2.alive) this.checkElimination(arena, top2, callbacks);
    }
  }

  private updateSingleTop(
    dt: number,
    arena: ArenaConfig,
    top: ActiveTopState,
    opp: ActiveTopState | null,
    input: PlayerInput,
    isBattleActive: boolean,
    callbacks: PhysicsCallbacks
  ): void {
    // 1. Update timers & passive regeneration
    if (top.dashCooldown > 0) top.dashCooldown = Math.max(0, top.dashCooldown - dt);
    if (top.dashBurstTime > 0) top.dashBurstTime = Math.max(0, top.dashBurstTime - dt);
    if (top.xDashCooldown > 0) top.xDashCooldown = Math.max(0, top.xDashCooldown - dt);
    if (top.stunTime > 0) top.stunTime = Math.max(0, top.stunTime - dt);
    if (top.slowTime > 0) top.slowTime = Math.max(0, top.slowTime - dt);
    if (top.comboTimer > 0) {
      top.comboTimer -= dt;
      if (top.comboTimer <= 0) top.comboCount = 0;
    }

    if (isBattleActive) {
      top.dashEnergy = Math.min(100, top.dashEnergy + 18 * dt);
      top.ultGauge = Math.min(100, top.ultGauge + 4.8 * dt);
    }

    // Active Ultimate timer & continuous effects
    if (top.ultActiveTime > 0) {
      top.ultActiveTime = Math.max(0, top.ultActiveTime - dt);
      this.applyContinuousUltimateEffect(dt, top, opp);
      if (top.ultActiveTime === 0) {
        top.scaleMultiplier = 1.0;
        top.hitRadiusBonus = 0;
      }
    } else {
      top.scaleMultiplier += (1.0 - top.scaleMultiplier) * Math.min(1, 8 * dt);
      top.hitRadiusBonus = 0;
    }

    // 2. Trigger Ultimate if requested & ready
    if (isBattleActive && input.ult && top.ultGauge >= 100 && top.stunTime <= 0 && !top.inPocket) {
      this.activateUltimate(top, opp, callbacks);
    }

    // 3. Trigger Dash if requested & ready
    if (isBattleActive && input.dash && top.dashEnergy >= 42 && top.dashCooldown <= 0 && top.stunTime <= 0 && !top.inPocket) {
      top.dashEnergy -= 42;
      top.dashCooldown = 0.65;
      top.dashBurstTime = 0.32;
      let dx = input.moveX;
      let dz = input.moveZ;
      const moveLen = Math.hypot(dx, dz);
      if (moveLen < 0.2 && opp && opp.alive) {
        dx = opp.x - top.x;
        dz = opp.z - top.z;
      }
      const dLen = Math.hypot(dx, dz) || 1;
      const dashImpulse = 26 + top.char.stats.attack * 0.14;
      top.vx += (dx / dLen) * dashImpulse;
      top.vz += (dz / dLen) * dashImpulse;
      top.rpm = Math.max(400, top.rpm - 120);
      callbacks.onDashActivated(top.player, top);
    }

    // 4. Spatial kinematics & bowl forces
    const r = Math.hypot(top.x, top.z);
    const angle = Math.atan2(top.z, top.x);
    const slowMul = top.slowTime > 0 ? 0.52 : 1.0;
    const isAnchored = top.ultActiveTime > 0 && top.char.ultimate.id === 'drive_anchor';

    // Handle active X-Dash rail riding!
    if (top.xDashTime > 0 && arena.hasXDashRail) {
      top.xDashTime -= dt;
      const railR = arena.xDashRadius;
      const nextAngle = angle + top.xDashDir * (44 / railR) * dt;
      const targetX = Math.cos(nextAngle) * railR;
      const targetZ = Math.sin(nextAngle) * railR;
      top.vx = (targetX - top.x) / dt;
      top.vz = (targetZ - top.z) / dt;
      top.x = targetX;
      top.z = targetZ;
      top.y = getBowlHeight(arena, railR);
      top.vy = 0;
      top.grounded = true;

      if (Math.random() < 0.55) {
        callbacks.onFloorScrape(top.player, top.x, top.y, top.z);
      }

      // Release from gear rail and catapult straight toward opponent!
      if (top.xDashTime <= 0 && opp && opp.alive) {
        const tx = opp.x - top.x;
        const tz = opp.z - top.z;
        const tLen = Math.hypot(tx, tz) || 1;
        const launchVel = 48 + top.char.stats.attack * 0.16;
        top.vx = (tx / tLen) * launchVel;
        top.vz = (tz / tLen) * launchVel;
        top.dashBurstTime = 0.55;
      }
    } else {
      // Standard 3D curved bowl dynamics
      if (!top.inPocket && r < arena.arenaRadius + 0.4) {
        // Exact analytical bowl slope gravity pulling inward!
        const slope = getBowlSlope(arena, r);
        const inwardForce = (GRAVITY * slope * 1.48 + r * 1.25) * (isAnchored ? 0.25 : 1.0);
        if (r > 0.05) {
          const nx = -top.x / r;
          const nz = -top.z / r;
          top.vx += nx * inwardForce * dt;
          top.vz += nz * inwardForce * dt;

          // Subtle spin-induced precession orbit around the dish
          const orbitStr = (top.rpm / 9000) * (top.char.type === 'attack' ? 7.5 : 3.2);
          top.vx += -nz * top.spinDir * orbitStr * dt;
          top.vz += nx * top.spinDir * orbitStr * dt;
        }

        // Cyber arena Dual Vortex Acceleration Bands!
        if (arena.hasDualVortex && top.grounded && !isAnchored) {
          if (r > 7.8 && r < 11.2) {
            const tx = -top.z / (r || 1);
            const tz = top.x / (r || 1);
            top.vx += (tx * 34 - (top.x / (r || 1)) * 6) * dt;
            top.vz += (tz * 34 - (top.z / (r || 1)) * 6) * dt;
          } else if (r > 12.6 && r < 15.8) {
            const tx = top.z / (r || 1);
            const tz = -top.x / (r || 1);
            top.vx += (tx * 38 - (top.x / (r || 1)) * 10) * dt;
            top.vz += (tz * 38 - (top.z / (r || 1)) * 10) * dt;
          }
        }

        // Player manual directional lean micro-control (respects physics inertia!)
        if (isBattleActive && top.grounded && top.stunTime <= 0 && !isAnchored) {
          const moveMag = Math.hypot(input.moveX, input.moveZ);
          if (moveMag > 0.05) {
            const norm = Math.min(1, moveMag);
            const agility = (26 + (100 - top.char.stats.weight) * 0.2 + top.char.stats.attack * 0.12) * slowMul;
            top.vx += (input.moveX / moveMag) * norm * agility * dt;
            top.vz += (input.moveZ / moveMag) * norm * agility * dt;
          }
        }

        // Gentle combat attraction & anti-stall magnet (keeps duels non-stop thrilling!)
        if (isBattleActive && opp && opp.alive && !opp.inPocket && top.stunTime <= 0 && !isAnchored) {
          const ox = opp.x - top.x;
          const oz = opp.z - top.z;
          const oDist = Math.hypot(ox, oz) || 1;
          const isChromePull = top.ultActiveTime > 0 && top.char.ultimate.id === 'chrome_ram';
          let pull = (top.char.type === 'attack' ? 12 : 6.5) + 42 / Math.max(oDist, 2.5);
          if (isChromePull) pull *= 2.8;
          if (this.timeSinceLastClash > 2.6) {
            pull += (this.timeSinceLastClash - 2.6) * 18;
          }
          top.vx += (ox / oDist) * pull * slowMul * dt;
          top.vz += (oz / oDist) * pull * slowMul * dt;
        }
      }

      // Freeze velocity during stun (e.g. Google Photos Shutter!)
      if (top.stunTime > 0) {
        top.vx *= Math.exp(-16 * dt);
        top.vz *= Math.exp(-16 * dt);
      } else if (isAnchored) {
        top.vx *= Math.exp(-10 * dt);
        top.vz *= Math.exp(-10 * dt);
      } else if (!isBattleActive) {
        // Round transition: calmly return survivor toward center
        top.vx *= Math.exp(-3.2 * dt);
        top.vz *= Math.exp(-3.2 * dt);
        top.vx += -top.x * 2.2 * dt;
        top.vz += -top.z * 2.2 * dt;
      }

      // Floor & air damping
      const drag = top.grounded ? arena.floorFriction * (top.char.type === 'stamina' ? 0.65 : 1.0) : 0.01;
      const damp = Math.exp(-drag * 8 * dt);
      top.vx *= damp;
      top.vz *= damp;

      // Speed cap to keep gameplay readable & prevent tunneling
      const maxSpd = top.dashBurstTime > 0 ? 64 : 52;
      const spd = Math.hypot(top.vx, top.vz);
      if (spd > maxSpd) {
        const s = maxSpd / spd;
        top.vx *= s;
        top.vz *= s;
      }

      // Vertical gravity integration
      top.vy -= GRAVITY * dt;
      top.x += top.vx * dt;
      top.y += top.vy * dt;
      top.z += top.vz * dt;

      // Ground contact with curved stadium bowl
      const newR = Math.hypot(top.x, top.z);
      const newAngle = Math.atan2(top.z, top.x);

      if (!top.inPocket && newR <= arena.arenaRadius + 0.45) {
        const floorY = getBowlHeight(arena, newR);
        if (top.y <= floorY) {
          top.y = floorY;
          if (top.vy < -8) {
            top.vy = -top.vy * 0.22;
          } else {
            top.vy = 0;
          }
          top.grounded = true;
        } else {
          top.grounded = false;
        }
      } else {
        top.grounded = false;
      }

      // Outer Wall / Pocket / X-Dash Rail collision
      if (!top.inPocket && newR + top.radius * 0.72 >= arena.arenaRadius) {
        const pocketCheck = getPocketAtAngle(arena, newAngle);
        const edgeY = getBowlHeight(arena, arena.arenaRadius);
        const flewOverWall = arena.hasWall && top.y > edgeY + arena.wallHeight * 0.78;

        if (!arena.hasWall || pocketCheck.inPocket || flewOverWall) {
          // Escaped over cliff or blasted through knockout pocket!
          if (newR > arena.arenaRadius + 0.35) {
            top.inPocket = true;
          }
        } else {
          // Hit solid outer protective wall!
          const nx = top.x / (newR || 1);
          const nz = top.z / (newR || 1);
          const clampedR = arena.arenaRadius - top.radius * 0.72;
          top.x = nx * clampedR;
          top.z = nz * clampedR;

          const radialVel = top.vx * nx + top.vz * nz;
          if (radialVel > 0) {
            // Check X-Dash Gear Rail trigger!
            const wallSpd = Math.hypot(top.vx, top.vz);
            const canXDash =
              isBattleActive &&
              arena.hasXDashRail &&
              top.xDashCooldown <= 0 &&
              top.rpm > 2400 &&
              (wallSpd > 16 || top.dashBurstTime > 0);

            if (canXDash) {
              top.xDashTime = 0.58;
              top.xDashCooldown = 2.6;
              // Choose tangent direction matching current velocity around rim
              const cross = top.x * top.vz - top.z * top.vx;
              top.xDashDir = cross >= 0 ? 1 : -1;
              top.ultGauge = Math.min(100, top.ultGauge + 14);
              callbacks.onWallHit({
                player: top.player,
                x: top.x,
                y: top.y,
                z: top.z,
                speed: wallSpd,
                triggeredXDash: true,
              });
            } else {
              // Elastic ricochet back into the bowl
              const bounce = 0.74;
              top.vx -= (1 + bounce) * radialVel * nx;
              top.vz -= (1 + bounce) * radialVel * nz;
              top.rpm = Math.max(0, top.rpm - radialVel * 14);
              if (radialVel > 8) {
                callbacks.onWallHit({
                  player: top.player,
                  x: top.x + nx * top.radius * 0.6,
                  y: top.y + 1.2,
                  z: top.z + nz * top.radius * 0.6,
                  speed: radialVel,
                  triggeredXDash: false,
                });
              }
            }
          }
        }
      }
    }

    // 5. RPM spin decay & authentic gyroscopic tilt / nutation wobble!
    const rpmRatio = Math.max(0, top.rpm / Math.max(1, top.maxRpm));
    if (isBattleActive) {
      const staminaResist = 0.55 + (100 - top.char.stats.stamina) * 0.0085;
      const slowDrain = top.slowTime > 0 ? 1.85 : 1.0;
      let rpmLoss = (95 + (1 - rpmRatio) * 85) * staminaResist * slowDrain;
      if (rpmRatio < 0.2) rpmLoss *= 2.1; // Rim scraping accelerates spin death!
      top.rpm = Math.max(0, top.rpm - rpmLoss * dt);
    }

    // Advance visual spin angle proportional to real RPM
    const radPerSec = (top.rpm / 60) * 0.42;
    top.spinAngle += radPerSec * dt * -top.spinDir;

    // Gyroscopic attitude (tilt from bowl slope + velocity lean + low-RPM precession wobble!)
    const curR = Math.hypot(top.x, top.z);
    const slopeTilt = getBowlSlope(arena, curR) * 0.55;
    let targetTiltX = curR > 0.1 ? (top.z / curR) * slopeTilt : 0;
    let targetTiltZ = curR > 0.1 ? -(top.x / curR) * slopeTilt : 0;

    // Subtle dynamic lean into movement
    targetTiltX += Math.max(-0.22, Math.min(0.22, top.vz * 0.006));
    targetTiltZ -= Math.max(-0.22, Math.min(0.22, top.vx * 0.006));

    // Low-RPM gyroscopic precession wobble!
    const isStableUlt =
      top.ultActiveTime > 0 &&
      (top.char.ultimate.id === 'sheets_matrix' || top.char.ultimate.id === 'photos_shutter');

    if (!isStableUlt && rpmRatio < 0.34) {
      const instability = Math.pow((0.34 - rpmRatio) / 0.34, 1.5);
      top.wobblePhase += (9 + instability * 14) * dt;
      const wobbleAmp = instability * 0.58;
      targetTiltX += Math.sin(top.wobblePhase) * wobbleAmp;
      targetTiltZ += Math.cos(top.wobblePhase) * wobbleAmp;

      // Rim scrapes floor when heavily wobbling!
      if (instability > 0.42 && top.grounded) {
        const cd = top.player === 1 ? this.scrapeCooldown1 : this.scrapeCooldown2;
        if (cd <= 0) {
          if (top.player === 1) this.scrapeCooldown1 = 0.11;
          else this.scrapeCooldown2 = 0.11;
          callbacks.onFloorScrape(
            top.player,
            top.x + Math.cos(top.wobblePhase) * top.radius * 0.85,
            top.y + 0.15,
            top.z + Math.sin(top.wobblePhase) * top.radius * 0.85
          );
        }
      }
    }

    const tiltSpring = isStableUlt ? 16 : 9;
    top.tiltX += (targetTiltX - top.tiltX) * Math.min(1, tiltSpring * dt);
    top.tiltZ += (targetTiltZ - top.tiltZ) * Math.min(1, tiltSpring * dt);
  }

  private activateUltimate(top: ActiveTopState, opp: ActiveTopState | null, callbacks: PhysicsCallbacks): void {
    top.ultGauge = 0;
    top.ultActiveTime = Math.max(0.6, top.char.ultimate.duration);
    top.ultMaxDuration = top.ultActiveTime;
    const id = top.char.ultimate.id;

    switch (id) {
      case 'chrome_ram':
        top.scaleMultiplier = 1.42;
        if (opp && opp.alive) this.impulseToward(top, opp, 30);
        break;
      case 'youtube_algo':
        top.algoHitsLeft = 3;
        top.algoHitTimer = 0.05;
        break;
      case 'gemini_nova':
        if (opp && opp.alive) {
          this.pushApart(top, opp, 36);
          opp.hp = Math.max(1, opp.hp - 75);
        }
        top.rpm = Math.min(top.maxRpm * 1.15, top.rpm + 1100);
        break;
      case 'android_overclock':
      case 'play_break':
      case 'custom_attack':
        if (opp && opp.alive) this.impulseToward(top, opp, 38);
        top.dashBurstTime = 0.6;
        break;
      case 'gmail_endless':
      case 'custom_stamina':
        top.rpm = Math.min(top.maxRpm * 1.15, top.rpm + top.maxRpm * 0.42);
        top.hp = Math.min(top.maxHp, top.hp + top.maxHp * 0.16);
        break;
      case 'calendar_slow':
        if (opp && opp.alive) {
          opp.slowTime = 3.6;
          opp.rpm = Math.max(600, opp.rpm - 750);
        }
        break;
      case 'photos_shutter':
        top.tiltX = 0;
        top.tiltZ = 0;
        top.rpm = Math.min(top.maxRpm * 1.1, top.rpm + 900);
        if (opp && opp.alive) opp.stunTime = 0.65;
        break;
      case 'search_lucky':
        top.guaranteedCrit = true;
        if (opp && opp.alive) this.impulseToward(top, opp, 32);
        break;
      case 'maps_reroute':
        if (opp && opp.alive) {
          // Flanking curved ambush vector
          const dx = opp.x - top.x;
          const dz = opp.z - top.z;
          const len = Math.hypot(dx, dz) || 1;
          top.vx = (dx / len) * 44 - (dz / len) * 14;
          top.vz = (dz / len) * 44 + (dx / len) * 14;
          top.dashBurstTime = 0.65;
        }
        break;
      case 'meet_mute':
        if (opp && opp.alive) {
          this.pushApart(top, opp, 44);
          opp.dashBurstTime = 0;
          opp.xDashTime = 0;
          opp.ultActiveTime = Math.min(opp.ultActiveTime, 0.2);
          opp.rpm = Math.max(400, opp.rpm - 550);
        }
        break;
      case 'docs_phantom':
        top.hitRadiusBonus = 1.25;
        break;
      case 'custom_balance':
        top.guaranteedCrit = true;
        if (opp && opp.alive) this.pushApart(top, opp, 24);
        break;
      default:
        // Defensive / mirror / drain ultimates take effect continuously & on clash
        break;
    }

    callbacks.onUltimateActivated(top.player, top);
  }

  private applyContinuousUltimateEffect(dt: number, top: ActiveTopState, opp: ActiveTopState | null): void {
    const id = top.char.ultimate.id;
    if (id === 'chrome_ram') {
      top.scaleMultiplier += (1.42 - top.scaleMultiplier) * Math.min(1, 8 * dt);
    } else if (id === 'youtube_algo' && top.algoHitsLeft > 0 && opp && opp.alive) {
      top.algoHitTimer -= dt;
      if (top.algoHitTimer <= 0) {
        top.algoHitsLeft--;
        top.algoHitTimer = 0.62;
        this.impulseToward(top, opp, 40);
        top.dashBurstTime = 0.35;
      }
    } else if (id === 'docs_phantom') {
      top.hitRadiusBonus = 1.25;
    } else if (id === 'calendar_slow' && opp && opp.alive) {
      const dist = Math.hypot(opp.x - top.x, opp.z - top.z);
      if (dist < 14) opp.slowTime = Math.max(opp.slowTime, 0.3);
    }
  }

  private impulseToward(src: ActiveTopState, target: ActiveTopState, speed: number): void {
    const dx = target.x - src.x;
    const dz = target.z - src.z;
    const len = Math.hypot(dx, dz) || 1;
    src.vx = (dx / len) * speed;
    src.vz = (dz / len) * speed;
  }

  private pushApart(src: ActiveTopState, target: ActiveTopState, force: number): void {
    const dx = target.x - src.x;
    const dz = target.z - src.z;
    const len = Math.hypot(dx, dz) || 1;
    target.vx += (dx / len) * force;
    target.vz += (dz / len) * force;
    target.vy += 8;
  }

  private resolveTopCollision(
    _arena: ArenaConfig,
    t1: ActiveTopState,
    t2: ActiveTopState,
    callbacks: PhysicsCallbacks
  ): void {
    const dx = t1.x - t2.x;
    const dy = t1.y - t2.y;
    const dz = t1.z - t2.z;
    const dist = Math.hypot(dx, dz);

    const effR1 = t1.radius * t1.scaleMultiplier + t1.hitRadiusBonus;
    const effR2 = t2.radius * t2.scaleMultiplier + t2.hitRadiusBonus;
    const minDist = effR1 + effR2;

    if (dist >= minDist || Math.abs(dy) > 3.2) return;

    const nx = dist > 0.001 ? dx / dist : 1;
    const nz = dist > 0.001 ? dz / dist : 0;

    // 1. Positional separation (prevent deep interpenetration)
    const overlap = minDist - dist;
    const m1 = t1.mass * (t1.ultActiveTime > 0 && (t1.char.ultimate.id === 'chrome_ram' || t1.char.ultimate.id === 'drive_anchor') ? 1.9 : 1.0);
    const m2 = t2.mass * (t2.ultActiveTime > 0 && (t2.char.ultimate.id === 'chrome_ram' || t2.char.ultimate.id === 'drive_anchor') ? 1.9 : 1.0);
    const totalM = m1 + m2;
    t1.x += nx * overlap * (m2 / totalM);
    t1.z += nz * overlap * (m2 / totalM);
    t2.x -= nx * overlap * (m1 / totalM);
    t2.z -= nz * overlap * (m1 / totalM);

    // 2. Relative velocity along normal
    const rvx = t1.vx - t2.vx;
    const rvz = t1.vz - t2.vz;
    const relNormal = rvx * nx + rvz * nz;
    const relSpeed = Math.hypot(rvx, rvz);

    if (this.hitCooldown > 0) {
      // Soft bounce separation only during cooldown
      if (relNormal < 0) {
        const j = -(1 + 0.5) * relNormal / (1 / m1 + 1 / m2);
        t1.vx += (j / m1) * nx;
        t1.vz += (j / m1) * nz;
        t2.vx -= (j / m2) * nx;
        t2.vz -= (j / m2) * nz;
      }
      return;
    }

    // 3. Full Beyblade Clash Resolution!
    this.hitCooldown = 0.22;
    this.timeSinceLastClash = 0;

    const sameSpin = t1.spinDir === t2.spinDir;
    const spinPower = (t1.rpm + t2.rpm) / 480;
    const isXDash = t1.xDashTime > 0 || t2.xDashTime > 0 || t1.dashBurstTime > 0.2 || t2.dashBurstTime > 0.2;
    const impact = Math.min(88, relSpeed * 0.95 + spinPower * (sameSpin ? 0.55 : 0.35) + (isXDash ? 16 : 0));

    // Exact contact point on colliding rim
    const contactX = t2.x + nx * effR2;
    const contactY = (t1.y + t2.y) * 0.5 + 1.45;
    const contactZ = t2.z + nz * effR2;

    // Spin Equalization / Steal for Opposite-Spin Matchups (Left vs Right!)
    let spinSteal = 0;
    if (!sameSpin) {
      const diff = (t2.rpm - t1.rpm) * 0.14;
      const keepBonus1 = t1.ultActiveTime > 0 && (t1.char.ultimate.id === 'keep_drain' || t1.char.ultimate.id === 'custom_stamina') ? 520 : 0;
      const keepBonus2 = t2.ultActiveTime > 0 && (t2.char.ultimate.id === 'keep_drain' || t2.char.ultimate.id === 'custom_stamina') ? 520 : 0;
      spinSteal = diff + keepBonus1 - keepBonus2;
      t1.rpm = Math.max(0, Math.min(t1.maxRpm * 1.12, t1.rpm + spinSteal));
      t2.rpm = Math.max(0, Math.min(t2.maxRpm * 1.12, t2.rpm - spinSteal));
    } else {
      // Same-spin shear burns RPM on both sides
      t1.rpm = Math.max(0, t1.rpm - impact * 6.5);
      t2.rpm = Math.max(0, t2.rpm - impact * 6.5);
    }

    // Compute damage dealt BY t2 TO t1 (dmg1) and BY t1 TO t2 (dmg2)
    const calcDamage = (attacker: ActiveTopState, defender: ActiveTopState) => {
      const atkFactor = 0.72 + attacker.char.stats.attack * 0.0082;
      const defFactor = 1.25 - defender.char.stats.defense * 0.0055;
      let base = (44 + impact * 2.55) * atkFactor * defFactor * (sameSpin ? 1.1 : 0.92);

      // Speed advantage bonus
      const atkSpd = Math.hypot(attacker.vx, attacker.vz);
      const defSpd = Math.hypot(defender.vx, defender.vz);
      if (atkSpd > defSpd + 6) base *= 1.18;
      if (attacker.dashBurstTime > 0 || attacker.xDashTime > 0) base *= 1.38;

      // Attacker Ult bonuses
      if (attacker.ultActiveTime > 0) {
        const uid = attacker.char.ultimate.id;
        if (uid === 'chrome_ram' || uid === 'play_break' || uid === 'custom_attack') base *= 1.48;
        if (uid === 'youtube_algo') base *= 1.32 + attacker.comboCount * 0.14;
        if (uid === 'gemini_nova' || uid === 'android_overclock') base *= 1.35;
        if (uid === 'android_overclock') defender.rpm = Math.max(0, defender.rpm - 620);
      }

      // Critical Hit calculation
      let critChance = 0.12 + (attacker.char.stats.attack - 60) * 0.003;
      if (attacker.ultActiveTime > 0 && attacker.char.ultimate.id === 'gemini_nova') critChance += 0.45;
      const isCrit = attacker.guaranteedCrit || Math.random() < critChance;
      if (attacker.guaranteedCrit) {
        attacker.guaranteedCrit = false;
        base *= 2.55;
      } else if (isCrit) {
        base *= 1.95;
      }

      // Defender Ult damage mitigation / reflection
      let blocked = false;
      let reflected = 0;
      if (defender.ultActiveTime > 0) {
        const did = defender.char.ultimate.id;
        if (did === 'auth_2fa' || did === 'custom_defense') {
          blocked = true;
          reflected = Math.round(base * (did === 'auth_2fa' ? 1.45 : 0.85));
          base *= 0.22;
        } else if (did === 'cloud_absorb') {
          blocked = true;
          defender.rpm = Math.min(defender.maxRpm * 1.15, defender.rpm + base * 3.8);
          base *= 0.4;
        } else if (did === 'sheets_matrix' || did === 'drive_anchor') {
          blocked = true;
          base *= 0.48;
        } else if (did === 'translate_mirror') {
          blocked = true;
          reflected = Math.round(base * 0.95);
          base *= 0.45;
        }
      }

      return { dmg: Math.max(12, Math.round(base * (0.9 + Math.random() * 0.2))), isCrit, blocked, reflected };
    };

    const resOn1 = calcDamage(t2, t1);
    const resOn2 = calcDamage(t1, t2);

    const dmg1 = resOn1.dmg + resOn2.reflected;
    const dmg2 = resOn2.dmg + resOn1.reflected;

    t1.hp = Math.max(0, t1.hp - dmg1);
    t2.hp = Math.max(0, t2.hp - dmg2);

    // Update combos & build Ult Gauge from clash excitement
    t1.comboCount = t1.comboTimer > 0 ? t1.comboCount + 1 : 1;
    t1.comboTimer = 2.4;
    t2.comboCount = t2.comboTimer > 0 ? t2.comboCount + 1 : 1;
    t2.comboTimer = 2.4;

    t1.ultGauge = Math.min(100, t1.ultGauge + 11 + (resOn2.isCrit ? 8 : 0) + dmg1 * 0.04);
    t2.ultGauge = Math.min(100, t2.ultGauge + 11 + (resOn1.isCrit ? 8 : 0) + dmg2 * 0.04);

    // Cancel X-Dash on direct impact so it delivers full smash!
    t1.xDashTime = 0;
    t2.xDashTime = 0;

    // 4. Explosive Mass-Weighted Knockback Impulse
    const baseKnock = (13.5 + impact * 0.36) * (sameSpin ? 1.1 : 0.82);
    const kbResist1 = t1.ultActiveTime > 0 && (t1.char.ultimate.id === 'auth_2fa' || t1.char.ultimate.id === 'drive_anchor' || t1.char.ultimate.id === 'custom_defense') ? 0.15 : 1.0;
    const kbResist2 = t2.ultActiveTime > 0 && (t2.char.ultimate.id === 'auth_2fa' || t2.char.ultimate.id === 'drive_anchor' || t2.char.ultimate.id === 'custom_defense') ? 0.15 : 1.0;
    const kbBoost1 = t1.ultActiveTime > 0 && (t1.char.ultimate.id === 'play_break' || t1.char.ultimate.id === 'chrome_ram') ? 1.55 : 1.0;
    const kbBoost2 = t2.ultActiveTime > 0 && (t2.char.ultimate.id === 'play_break' || t2.char.ultimate.id === 'chrome_ram') ? 1.55 : 1.0;

    let knock1 = baseKnock * (m2 / (totalM * 0.5)) * kbResist1 * kbBoost2 * (resOn1.isCrit ? 1.35 : 1.0);
    let knock2 = baseKnock * (m1 / (totalM * 0.5)) * kbResist2 * kbBoost1 * (resOn2.isCrit ? 1.35 : 1.0);

    // Dramatic low-HP knockout boost (but still allows comeback via ult/defense!)
    let hop1 = Math.min(14, knock1 * 0.22);
    let hop2 = Math.min(14, knock2 * 0.22);
    if (t1.hp <= 0) { knock1 *= 1.9; hop1 = 22; }
    if (t2.hp <= 0) { knock2 *= 1.9; hop2 = 22; }

    // Slight chaotic scatter angle
    const s1 = (Math.random() - 0.5) * 0.35;
    const s2 = (Math.random() - 0.5) * 0.35;
    const c1 = Math.cos(s1), sn1 = Math.sin(s1);
    const c2 = Math.cos(s2), sn2 = Math.sin(s2);

    t1.vx += (nx * c1 - nz * sn1) * knock1;
    t1.vz += (nx * sn1 + nz * c1) * knock1;
    t1.vy += hop1;
    t1.tiltX += (Math.random() - 0.5) * 0.38;
    t1.tiltZ += (Math.random() - 0.5) * 0.38;

    t2.vx -= (nx * c2 - nz * sn2) * knock2;
    t2.vz -= (nx * sn2 + nz * c2) * knock2;
    t2.vy += hop2;
    t2.tiltX += (Math.random() - 0.5) * 0.38;
    t2.tiltZ += (Math.random() - 0.5) * 0.38;

    callbacks.onCollision({
      x: contactX,
      y: contactY,
      z: contactZ,
      nx,
      nz,
      impact,
      dmg1,
      dmg2,
      isCrit1: resOn1.isCrit,
      isCrit2: resOn2.isCrit,
      isXDash,
      spinSteal,
      blocked1: resOn1.blocked,
      blocked2: resOn2.blocked,
    });
  }

  private checkElimination(arena: ArenaConfig, top: ActiveTopState, callbacks: PhysicsCallbacks): void {
    // 1. Burst Finish (HP depleted)
    if (top.hp <= 0) {
      top.alive = false;
      callbacks.onTopEliminated(top.player, 'BURST');
      return;
    }

    // 2. Spin Finish (RPM hit 0!)
    if (top.rpm <= 15) {
      top.rpm = 0;
      top.alive = false;
      callbacks.onTopEliminated(top.player, 'SPIN');
      return;
    }

    // 3. Over / Xtreme Ring-Out Finish
    const r = Math.hypot(top.x, top.z);
    if (r > arena.arenaRadius + 2.4 || top.y < -3.5) {
      top.alive = false;
      const pocket = getPocketAtAngle(arena, Math.atan2(top.z, top.x));
      const finishType: FinishType = pocket.isXtreme || !arena.hasWall ? 'XTREME' : 'OVER';
      callbacks.onTopEliminated(top.player, finishType);
    }
  }
}
