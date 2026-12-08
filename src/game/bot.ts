import type { Action, GameState, TurnMode, Vec, Vehicle } from './types';
import {
  BRIDGE_STEPS, DAMAGE, STEPS, applyAction, bridgeOf, checkMove, inRect, inRiver, isAlive, isCombat, isEnemy,
  inOwnBase, onPlacedBridge, shotRange, traceShot,
} from './rules';


/** Plant den kompletten Zug eines Bots und gibt die Aktionen der Reihe nach zurück. */
export function planBotTurn(state: GameState, rand: () => number = Math.random): Action[] {
  const slot = state.turn.player;
  const actions: Action[] = [];
  let s = state;
  const apply = (a: Action) => {
    const r = applyAction(s, slot, a);
    if (r.ok) { s = r.state; actions.push(a); return true; }
    return false;
  };

  // 1) Wenn die Brücke noch nicht liegt: versuchen, mit Brückenzug UND Angriff zu spielen
  const bridge = bridgeOf(s, slot);
  const bridgeStep = bridge && !bridge.placed ? bestBridgeStep(s, bridge) : null;

  let attack = findAttack(s, slot);
  if (bridgeStep) {
    const r = applyAction(s, slot, { type: 'moveBridge', to: bridgeStep });
    if (r.ok) {
      const withBridge = findAttack(r.state, slot);
      // Brücke nur bewegen, wenn der Angriff dadurch nicht schlechter wird
      if (!attack || (withBridge && withBridge.score >= attack.score - 1)) {
        apply({ type: 'moveBridge', to: bridgeStep });
        attack = withBridge;
      }
    }
  }

  if (attack) {
    apply({ type: 'select', vehicleId: attack.vehicle.id, mode: 'attack' });
    if (attack.dest) apply({ type: 'move', to: attack.dest });
    else apply({ type: 'skipMove' });
    const shooter = s.vehicles.find((v) => v.id === attack!.vehicle.id)!;
    const ideal = Math.atan2(attack.target.y - shooter.y, attack.target.x - shooter.x);
    // Bots zittern etwas und verziehen ab und zu richtig, damit sie auch mal danebenschießen
    let angle = ideal + (rand() + rand() - 1) * 0.045;
    if (rand() < 0.3) angle += (rand() < 0.5 ? -1 : 1) * (0.08 + rand() * 0.12);
    apply({ type: 'shoot', angle, range: shotRange(shooter.type, s.map.width) });
    return actions;
  }

  // 2) Kein Schuss möglich: näher an den Gegner fahren
  const drive = findDrive(s, slot);
  if (drive) {
    apply({ type: 'select', vehicleId: drive.vehicle.id, mode: 'drive' });
    if (apply({ type: 'move', to: drive.dest })) return actions;
  }
  apply({ type: 'endTurn' });
  return actions;
}

interface AttackPlan { vehicle: Vehicle; dest: Vec | null; target: Vehicle; score: number }

function candidates(state: GameState, v: Vehicle, budget: number): Vec[] {
  const out: Vec[] = [];
  // In der Kaserne zählt die Fahrt ab der Mauer: Ziele rund um die Kaserne
  const r = inOwnBase(state, v)
    ? state.map.bases[v.owner]
    : { x: v.x, y: v.y, w: 0, h: 0 };
  const x0 = Math.ceil((r.x - budget) * 2) / 2, x1 = Math.floor((r.x + r.w + budget) * 2) / 2;
  const y0 = Math.ceil((r.y - budget) * 2) / 2, y1 = Math.floor((r.y + r.h + budget) * 2) / 2;
  for (let x = x0; x <= x1; x += 0.5) for (let y = y0; y <= y1; y += 0.5) {
    if (x === v.x && y === v.y) continue;
    const dx = Math.max(r.x - x, 0, x - r.x - r.w), dy = Math.max(r.y - y, 0, y - r.y - r.h);
    if (Math.hypot(dx, dy) > budget + 1e-6) continue;
    if (r.w > 0 && dx === 0 && dy === 0) continue;
    out.push({ x, y });
  }
  return out;
}

function budgetOf(state: GameState, v: Vehicle, mode: TurnMode) {
  if (v.type === 'bridge') return BRIDGE_STEPS;
  return Math.max(0, STEPS[v.type][mode] - (state.turn.bridgeMoved ? 1 : 0));
}

function findAttack(state: GameState, slot: number): AttackPlan | null {
  const mine = state.vehicles.filter((v) => v.owner === slot && isAlive(v) && isCombat(v));
  const enemies = state.vehicles.filter((v) => isAlive(v) && isCombat(v) && isEnemy(state, slot, v.owner) && !inRect(v, state.map.bases[v.owner]));
  let best: AttackPlan | null = null;
  for (const v of mine) {
    const budget = budgetOf(state, v, 'attack');
    const spots: (Vec | null)[] = [...(inOwnBase(state, v) ? [] : [null]), ...candidates(state, v, budget).filter((c) => !checkMove(state, v, c, budget))];
    for (const spot of spots) {
      const from = spot ?? v;
      const moved = { ...v, x: from.x, y: from.y };
      for (const e of enemies) {
        const d = Math.hypot(e.x - from.x, e.y - from.y);
        if (d > shotRange(v.type, state.map.width) - 0.3) continue;
        const res = traceShot(state, moved, Math.atan2(e.y - from.y, e.x - from.x), d + 1);
        if (res.hit?.id !== e.id) continue;
        const dmg = DAMAGE[v.type as 'tank' | 'car'];
        const kill = e.hp <= dmg;
        const score = dmg * 10 + (kill ? 15 : 0) + (e.type === 'tank' ? 3 : 0) - d * 0.6 - (spot ? 0.5 : 0);
        if (!best || score > best.score) best = { vehicle: v, dest: spot, target: e, score };
      }
    }
  }
  return best;
}

// --- Fahren: Entfernungsfeld auf einem Halbkästchen-Raster ------------------

const RES = 2; // 2 Rasterpunkte pro Kästchen

function passable(state: GameState, p: Vec, slot: number): boolean {
  const m = state.map;
  if (p.x < 0.5 || p.y < 0.5 || p.x > m.width - 0.5 || p.y > m.height - 0.5) return false;
  for (const mt of m.mountains) if (Math.hypot(p.x - mt.x, p.y - mt.y) < mt.r + 0.4) return false;
  if (inRiver(m, p) && !onPlacedBridge(state, p)) return false;
  for (let s = 0; s < m.bases.length; s++) {
    if (s !== slot && state.players.some((pl) => pl.slot === s) && inRect(p, m.bases[s])) return false;
  }
  return true;
}

function distanceField(state: GameState, slot: number, sources: (p: Vec) => boolean): Float32Array {
  const m = state.map;
  const W = m.width * RES + 1, H = m.height * RES + 1;
  const dist = new Float32Array(W * H).fill(Infinity);
  const ok = new Uint8Array(W * H);
  const queue: number[] = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const p = { x: i / RES, y: j / RES };
    const k = j * W + i;
    ok[k] = passable(state, p, slot) ? 1 : 0;
    if (ok[k] && sources(p)) { dist[k] = 0; queue.push(k); }
  }
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q];
    const i = k % W, j = (k - i) / W;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const nk = nj * W + ni;
      if (!ok[nk] || dist[nk] !== Infinity) continue;
      dist[nk] = dist[k] + 1;
      queue.push(nk);
    }
  }
  return dist;
}

function fieldAt(state: GameState, f: Float32Array, p: Vec) {
  const W = state.map.width * RES + 1;
  return f[Math.round(p.y * RES) * W + Math.round(p.x * RES)];
}

function findDrive(state: GameState, slot: number): { vehicle: Vehicle; dest: Vec } | null {
  const enemies = state.vehicles.filter((v) => isAlive(v) && isCombat(v) && isEnemy(state, slot, v.owner));
  if (enemies.length === 0) return null;
  // Ziel: in Schussweite eines Gegners kommen (Panzer und Auto haben verschiedene Reichweiten)
  const nearFor = new Map<string, Float32Array>();
  const nearField = (type: 'tank' | 'car') => {
    let f = nearFor.get(type);
    if (!f) {
      const reach = shotRange(type, state.map.width) - 1;
      f = distanceField(state, slot, (p) => enemies.some((e) => Math.hypot(e.x - p.x, e.y - p.y) < reach));
      nearFor.set(type, f);
    }
    return f;
  };
  // Ausweichziel, wenn der Fluss im Weg ist: das eigene Ufer gegenüber den Gegnern
  const ex = enemies.reduce((a, e) => a + e.x, 0) / enemies.length;
  const m = state.map;
  const bank = distanceField(state, slot, (p) =>
    (Math.abs(p.y - (m.riverTop - 1)) < 0.3 || Math.abs(p.y - (m.riverBottom + 1)) < 0.3) && Math.abs(p.x - ex) < 12);

  const mine = state.vehicles.filter((v) => v.owner === slot && isAlive(v) && isCombat(v));
  let best: { vehicle: Vehicle; dest: Vec; gain: number } | null = null;
  for (const v of mine) {
    const near = nearField(v.type as 'tank' | 'car');
    const field = Number.isFinite(fieldAt(state, near, v)) ? near : bank;
    const cur = fieldAt(state, field, v);
    if (!Number.isFinite(cur) || cur === 0) continue;
    const budget = budgetOf(state, v, 'drive');
    for (const c of candidates(state, v, budget)) {
      const fv = fieldAt(state, field, c);
      if (!Number.isFinite(fv)) continue;
      // Panzer bevorzugen, Fahrzeuge in der Kaserne sollen auch mal raus
      const gain = cur - fv + (v.type === 'tank' ? 0.5 : 0) + (v.leftBase ? 0 : 1);
      if (best && gain <= best.gain) continue;
      if (checkMove(state, v, c, budget)) continue;
      best = { vehicle: v, dest: c, gain };
    }
  }
  return best && best.gain > 0 ? best : null;
}

function bestBridgeStep(state: GameState, b: Vehicle): Vec | null {
  const m = state.map;
  const mid = (m.riverTop + m.riverBottom) / 2;
  let best: Vec | null = null;
  let bestScore = Math.abs(b.y - mid) + 0.01;
  for (const c of candidates(state, b, BRIDGE_STEPS)) {
    // Richtung Fluss, dabei ein wenig Richtung Kartenmitte (x) ziehen
    const score = Math.abs(c.y - mid) + Math.abs(c.x - m.width / 2) * 0.02;
    if (score >= bestScore) continue;
    if (checkMove(state, b, c, BRIDGE_STEPS)) continue;
    best = c;
    bestScore = score;
  }
  return best;
}
