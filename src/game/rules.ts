import type {
  Action, GameMap, GameMode, GameState, Mountain, PlayerInfo, Rect, TurnMode, Vec, Vehicle, VehicleType,
} from './types';

// ---------------------------------------------------------------------------
// Regeln (Version 1, so wie Gustav sie beschrieben hat)
// ---------------------------------------------------------------------------
export const MAP_SIZE = 50;
export const BASE_SIZE = 8;
export const TANKS_PER_PLAYER = 3;
export const CARS_PER_PLAYER = 3;

export const STEPS: Record<'tank' | 'car', Record<TurnMode, number>> = {
  tank: { drive: 7, attack: 5 },
  car: { drive: 9, attack: 7 },
};
export const BRIDGE_STEPS = 5;
export const BRIDGE_PENALTY = 2.5; // Brücke bewegt -> Fahrzeug hat 2,5 Kästchen weniger

// Lebenspunkte: Panzer 2 Panzertreffer / 4 Autotreffer, Auto 2 Panzertreffer / 3 Autotreffer
export const MAX_HP: Record<'tank' | 'car', number> = { tank: 4, car: 3 };
export const DAMAGE: Record<'tank' | 'car', number> = { tank: 2, car: 1 };
export const HIT_RADIUS: Record<VehicleType, number> = { tank: 0.75, car: 0.65, bridge: 0 };
export const MIN_RANGE = 1;
/** Feste Schussreichweite: Panzer ein Drittel der Karte, Auto halb so weit */
export function shotRange(type: VehicleType, mapWidth: number): number {
  if (type === 'tank') return Math.round((mapWidth / 3) * 2) / 2;
  if (type === 'car') return Math.round((mapWidth / 6) * 2) / 2;
  return 0;
}
export const BRIDGE_HALF_WIDTH = 1; // gelegte Brücke ist 2 Kästchen breit

// Reihenfolge im Uhrzeigersinn: oben links, oben rechts, unten rechts, unten links
export const TURN_ORDER = [0, 2, 1, 3];
// Slot 0 und 2 stehen oberhalb des Flusses, 1 und 3 unterhalb
export const SIDE_OF_SLOT = [0, 1, 0, 1];

export const TYPE_NAME: Record<VehicleType, string> = { tank: 'Panzer', car: 'Auto', bridge: 'Brücke' };
/** mit Artikel: der Panzer / das Auto / die Brücke */
export const TYPE_THE: Record<VehicleType, string> = { tank: 'der Panzer', car: 'das Auto', bridge: 'die Brücke' };
/** Dativ: mit einem Panzer / einem Auto */
export const TYPE_THE_DAT: Record<VehicleType, string> = { tank: 'einem Panzer', car: 'einem Auto', bridge: 'der Brücke' };
/** Akkusativ unbestimmt: einen Panzer / ein Auto */
export const TYPE_A: Record<VehicleType, string> = { tank: 'einen Panzer', car: 'ein Auto', bridge: 'eine Brücke' };

// ---------------------------------------------------------------------------
// Zufall mit Startwert, damit alle Spieler dieselbe Karte bekommen
// ---------------------------------------------------------------------------
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function baseRect(slot: number, size = MAP_SIZE): Rect {
  const right = slot === 1 || slot === 2;
  const bottom = slot === 1 || slot === 3;
  return { x: right ? size - BASE_SIZE : 0, y: bottom ? size - BASE_SIZE : 0, w: BASE_SIZE, h: BASE_SIZE };
}

export function generateMap(seed: number): GameMap {
  const W = MAP_SIZE, H = MAP_SIZE;
  const riverTop = H / 2 - 1, riverBottom = H / 2 + 1;
  const r = rng(seed);
  // Berge im oberen linken Viertel erzeugen und gespiegelt in alle Viertel setzen -> faire Karte
  // Ein großer Berg auf der Mittellinie jeder Hälfte (oben/unten gespiegelt), damit es verschieden große Berge gibt
  const big = { x: W / 2, y: 9 + r() * 6, r: 3.5 + r() * 1.5 };
  const quarter: { x: number; y: number; r: number }[] = [];
  let tries = 0;
  while (quarter.length < 3 && tries++ < 500) {
    const m = { x: 3 + r() * 19, y: 4 + r() * 16, r: 1.2 + r() * 1.8 };
    if (m.x < BASE_SIZE + 3 + m.r && m.y < BASE_SIZE + 3 + m.r) continue; // nicht vor die Kaserne
    if (m.y + m.r > riverTop - 1.5) continue; // Platz am Ufer lassen
    if (m.x + m.r > W / 2 - 1) continue; // Mitte frei lassen
    if (Math.hypot(big.x - m.x, big.y - m.y) < big.r + m.r + 3) continue;
    if (quarter.some((o) => Math.hypot(o.x - m.x, o.y - m.y) < o.r + m.r + 3)) continue;
    quarter.push(m);
  }
  const mountains: Mountain[] = [];
  let s = 1;
  for (const m of quarter) {
    for (const [mx, my] of [[m.x, m.y], [W - m.x, m.y], [m.x, H - m.y], [W - m.x, H - m.y]]) {
      mountains.push({ x: round2(mx), y: round2(my), r: round2(m.r), seed: seed + s++ });
    }
  }
  for (const my of [big.y, H - big.y]) mountains.push({ x: big.x, y: round2(my), r: round2(big.r), seed: seed + s++ });
  return { width: W, height: H, riverTop, riverBottom, mountains, bases: [0, 1, 2, 3].map((i) => baseRect(i)), seed };
}

function round2(n: number) { return Math.round(n * 100) / 100; }

// ---------------------------------------------------------------------------
// Neues Spiel
// ---------------------------------------------------------------------------
export interface NewPlayer { slot: number; name: string; kind: 'human' | 'bot' }

export function slotsFor(count: number): number[] {
  return [[0, 1], [0, 1], [0, 1], [0, 2, 1], [0, 2, 1, 3]][count] ?? [0, 1];
}

export function createGame(players: NewPlayer[], mode: GameMode, seed: number): GameState {
  const map = generateMap(seed);
  const useTeams = mode === 'teams' && players.length === 4;
  const infos: PlayerInfo[] = players.map((p) => ({
    slot: p.slot, name: p.name, kind: p.kind, alive: true,
    team: useTeams ? SIDE_OF_SLOT[p.slot] : p.slot,
  }));
  const vehicles: Vehicle[] = [];
  for (const p of infos) {
    const b = map.bases[p.slot];
    const right = b.x > 0, bottom = b.y > 0;
    const place = (lx: number, ly: number): Vec => ({
      x: right ? map.width - lx : lx,
      y: bottom ? map.height - ly : ly,
    });
    const heading = bottom ? -Math.PI / 2 : Math.PI / 2;
    const add = (type: VehicleType, n: number, at: Vec) => vehicles.push({
      id: `${p.slot}-${type}-${n}`, owner: p.slot, type, x: at.x, y: at.y,
      hp: type === 'bridge' ? 1 : MAX_HP[type], heading, leftBase: false, placed: false,
    });
    for (let i = 0; i < TANKS_PER_PLAYER; i++) add('tank', i, place(1.5 + i * 2.5, 6.5));
    for (let i = 0; i < CARS_PER_PLAYER; i++) add('car', i, place(1.5 + i * 2.5, 4));
    add('bridge', 0, place(4, 1.5));
  }
  // Würfeln, wer anfängt: höchste Zahl beginnt, bei Gleichstand würfeln die Besten nochmal
  const r = rng(seed ^ 0x5bd1e995);
  const startRolls = infos.map((p) => ({ slot: p.slot, rolls: [] as number[] }));
  let contenders = startRolls;
  while (true) {
    for (const c of contenders) c.rolls.push(1 + Math.floor(r() * 6));
    const best = Math.max(...contenders.map((c) => c.rolls[c.rolls.length - 1]));
    const top = contenders.filter((c) => c.rolls[c.rolls.length - 1] === best);
    if (top.length === 1) { contenders = top; break; }
    contenders = top;
  }
  const first = contenders[0].slot;
  const firstName = infos.find((p) => p.slot === first)!.name;
  return {
    map, mode: useTeams ? 'teams' : 'ffa', players: infos, vehicles,
    turn: freshTurn(first), turnNumber: 1, shots: [], moves: [],
    log: [`${firstName} hat die höchste Zahl gewürfelt und fängt an!`], winner: null, startRolls,
  };
}

function freshTurn(player: number) {
  return { player, bridgeMoved: false, vehicleId: null, mode: null, moved: false };
}

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
export const isCombat = (v: Vehicle) => v.type !== 'bridge';
export const isAlive = (v: Vehicle) => v.hp > 0;
/** Bewegungsbereich ist ein Kreis: Luftlinie in Kästchen */
export const distance = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
export const snapHalf = (n: number) => Math.round(n * 2) / 2;
export const inRect = (p: Vec, r: Rect) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

export function playerOf(state: GameState, slot: number) {
  return state.players.find((p) => p.slot === slot);
}

export function teamOf(state: GameState, slot: number) {
  return playerOf(state, slot)?.team ?? slot;
}

export function isEnemy(state: GameState, a: number, b: number) {
  return teamOf(state, a) !== teamOf(state, b);
}

export function bridgeOf(state: GameState, slot: number) {
  return state.vehicles.find((v) => v.owner === slot && v.type === 'bridge');
}

export function inRiver(map: GameMap, p: Vec) {
  return p.y > map.riverTop && p.y < map.riverBottom;
}

export function onPlacedBridge(state: GameState, p: Vec, margin = 0.15) {
  return state.vehicles.some((b) => b.type === 'bridge' && b.placed && Math.abs(p.x - b.x) <= BRIDGE_HALF_WIDTH - margin);
}

/** Wie weit darf das gewählte Fahrzeug in diesem Zug noch fahren? */
export function moveBudget(state: GameState, v: Vehicle, mode: TurnMode): number {
  if (v.type === 'bridge') return BRIDGE_STEPS;
  const base = STEPS[v.type][mode];
  return Math.max(0, base - (state.turn.bridgeMoved ? BRIDGE_PENALTY : 0));
}

/** Steht das Fahrzeug noch in seiner Kaserne? */
export function inOwnBase(state: GameState, v: Vehicle) {
  return !v.leftBase && inRect(v, state.map.bases[v.owner]);
}

/**
 * Von wo aus wird gezählt? In der Kaserne wird nicht gefahren: der erste Zug
 * beginnt an der Kasernenmauer, an der Stelle, die dem Ziel am nächsten ist.
 */
export function moveOrigin(state: GameState, v: Vehicle, to: Vec): Vec {
  if (!inOwnBase(state, v)) return { x: v.x, y: v.y };
  const b = state.map.bases[v.owner];
  return { x: Math.max(b.x, Math.min(b.x + b.w, to.x)), y: Math.max(b.y, Math.min(b.y + b.h, to.y)) };
}

/** Prüft eine Fahrt. Gibt eine Fehlermeldung zurück oder null, wenn alles erlaubt ist. */
export function checkMove(state: GameState, v: Vehicle, to: Vec, budget: number): string | null {
  const map = state.map;
  if (Math.abs(to.x * 2 - Math.round(to.x * 2)) > 1e-6 || Math.abs(to.y * 2 - Math.round(to.y * 2)) > 1e-6) {
    return 'Nur ganze oder halbe Kästchen.';
  }
  if (to.x === v.x && to.y === v.y) return 'Das Fahrzeug steht schon dort.';
  const ownBase = map.bases[v.owner];
  const fromBase = inOwnBase(state, v);
  if (fromBase && !(to.x >= ownBase.x + ownBase.w || to.y >= ownBase.y + ownBase.h || to.x <= ownBase.x || to.y <= ownBase.y)) {
    return 'In der Kaserne wird nicht gefahren. Wähle ein Ziel außerhalb der Mauer.';
  }
  const from = moveOrigin(state, v, to);
  const dist = distance(from, to);
  if (fromBase && dist < 0.5) return 'Fahr ein Stück aus der Kaserne heraus.';
  if (dist > budget + 1e-6) return 'So weit kann es nicht fahren.';
  if (to.x < 0.5 || to.y < 0.5 || to.x > map.width - 0.5 || to.y > map.height - 0.5) return 'Nicht über den Rand.';
  const steps = Math.max(2, Math.ceil(dist / 0.1));
  let left = v.leftBase || fromBase;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const p = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    for (const m of map.mountains) {
      if (Math.hypot(p.x - m.x, p.y - m.y) < m.r + 0.35) return 'Da ist ein Berg im Weg.';
    }
    if (v.type !== 'bridge' && inRiver(map, p) && !onPlacedBridge(state, p)) return 'Über den Fluss geht es nur mit einer Brücke.';
    if (v.type === 'bridge' && inRiver(map, p) && !(to.y > map.riverTop - 0.5 && to.y < map.riverBottom + 0.5)) {
      return 'Die Brücke kann nicht über den Fluss springen. Setz sie auf den Fluss.';
    }
    for (let s = 0; s < map.bases.length; s++) {
      const insideThis = inRect(p, map.bases[s]);
      if (!insideThis) continue;
      if (s !== v.owner && state.players.some((pl) => pl.slot === s)) return 'In fremde Kasernen darf man nicht fahren.';
      if (s === v.owner && left) return 'Zurück in die Kaserne geht nicht mehr.';
    }
    if (!inRect(p, ownBase)) left = true;
  }
  for (const o of state.vehicles) {
    if (o.id === v.id || !isAlive(o)) continue;
    if (o.type === 'bridge' && o.placed) continue;
    if (Math.hypot(o.x - to.x, o.y - to.y) < 1) return 'Dort steht schon ein Fahrzeug.';
  }
  if (v.type === 'bridge') {
    const landing = to.y > map.riverTop - 0.5 && to.y < map.riverBottom + 0.5;
    if (landing && state.vehicles.some((b) => b.type === 'bridge' && b.placed && Math.abs(b.x - to.x) < BRIDGE_HALF_WIDTH * 2)) {
      return 'Dort liegt schon eine Brücke.';
    }
  }
  return null;
}

export interface ShotResult { to: Vec; hit: Vehicle | null; blockedBy: 'mountain' | 'edge' | null }

/** Verfolgt einen Schuss: trifft das erste gegnerische Fahrzeug, Berge halten ihn auf. */
export function traceShot(state: GameState, shooter: Vehicle, angle: number, range: number): ShotResult {
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const o = { x: shooter.x, y: shooter.y };
  let tEnd = range;
  let blockedBy: ShotResult['blockedBy'] = null;
  // Kartenrand
  const map = state.map;
  const tx = dx > 0 ? (map.width - o.x) / dx : dx < 0 ? -o.x / dx : Infinity;
  const ty = dy > 0 ? (map.height - o.y) / dy : dy < 0 ? -o.y / dy : Infinity;
  if (Math.min(tx, ty) < tEnd) { tEnd = Math.min(tx, ty); blockedBy = 'edge'; }
  for (const m of map.mountains) {
    const t = rayCircle(o, dx, dy, m, m.r);
    if (t !== null && t < tEnd) { tEnd = t; blockedBy = 'mountain'; }
  }
  let hit: Vehicle | null = null;
  for (const v of state.vehicles) {
    if (!isAlive(v) || !isCombat(v) || !isEnemy(state, shooter.owner, v.owner)) continue;
    if (inRect(v, map.bases[v.owner])) continue; // in der Kaserne ist man sicher
    const t = rayCircle(o, dx, dy, v, HIT_RADIUS[v.type]);
    if (t !== null && t <= tEnd) { tEnd = t; hit = v; blockedBy = null; }
  }
  return { to: { x: o.x + dx * tEnd, y: o.y + dy * tEnd }, hit, blockedBy };
}

function rayCircle(o: Vec, dx: number, dy: number, c: Vec, r: number): number | null {
  const fx = o.x - c.x, fy = o.y - c.y;
  const b = fx * dx + fy * dy;
  const cc = fx * fx + fy * fy - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t1 = -b - sq, t2 = -b + sq;
  if (t1 >= 0) return t1;
  if (t2 >= 0) return 0; // Startpunkt liegt im Kreis
  return null;
}

// ---------------------------------------------------------------------------
// Aktionen anwenden
// ---------------------------------------------------------------------------
export type ApplyResult = { ok: true; state: GameState } | { ok: false; error: string };

export function applyAction(prev: GameState, slot: number, action: Action): ApplyResult {
  if (prev.winner) return { ok: false, error: 'Das Spiel ist vorbei.' };
  if (prev.turn.player !== slot) return { ok: false, error: 'Du bist nicht dran.' };
  const state: GameState = structuredClone(prev);
  const turn = state.turn;
  const name = playerOf(state, slot)?.name ?? '?';
  const fail = (error: string): ApplyResult => ({ ok: false, error });

  switch (action.type) {
    case 'moveBridge': {
      const b = bridgeOf(state, slot);
      if (!b) return fail('Keine Brücke.');
      if (b.placed) return fail('Die Brücke liegt schon fest.');
      if (turn.bridgeMoved) return fail('Die Brücke wurde in diesem Zug schon bewegt.');
      if (turn.vehicleId) return fail('Die Brücke muss zu Beginn des Zuges bewegt werden.');
      const err = checkMove(state, b, action.to, BRIDGE_STEPS);
      if (err) return fail(err);
      moveVehicle(state, b, action.to);
      turn.bridgeMoved = true;
      const m = state.map;
      if (action.to.y > m.riverTop - 0.5 && action.to.y < m.riverBottom + 0.5) {
        b.placed = true;
        b.y = (m.riverTop + m.riverBottom) / 2;
        b.heading = Math.PI / 2;
        state.log.push(`${name} legt die Brücke über den Fluss!`);
      } else {
        state.log.push(`${name} schiebt die Brücke weiter (gehört zum selben Zug).`);
      }
      return { ok: true, state };
    }
    case 'select': {
      if (turn.moved) return fail('Du hast schon ein Fahrzeug bewegt.');
      const v = state.vehicles.find((x) => x.id === action.vehicleId);
      if (!v || v.owner !== slot || !isAlive(v) || !isCombat(v)) return fail('Dieses Fahrzeug kannst du nicht wählen.');
      turn.vehicleId = v.id;
      turn.mode = action.mode;
      return { ok: true, state };
    }
    case 'move': {
      const v = state.vehicles.find((x) => x.id === turn.vehicleId);
      if (!v || !turn.mode) return fail('Wähle zuerst ein Fahrzeug.');
      if (turn.moved) return fail('Das Fahrzeug ist schon gefahren.');
      const err = checkMove(state, v, action.to, moveBudget(state, v, turn.mode));
      if (err) return fail(err);
      moveVehicle(state, v, action.to);
      turn.moved = true;
      state.log.push(`${name} fährt mit ${TYPE_THE_DAT[v.type]}${turn.mode === 'attack' ? ' und zielt …' : '.'}`);
      if (turn.mode === 'drive') nextTurn(state);
      return { ok: true, state };
    }
    case 'skipMove': {
      if (!turn.vehicleId || turn.mode !== 'attack') return fail('Nur beim Schießen möglich.');
      const sv = state.vehicles.find((x) => x.id === turn.vehicleId);
      if (sv && inOwnBase(state, sv)) return fail('Aus der Kaserne heraus kann man nicht schießen. Fahr zuerst hinaus.');
      turn.moved = true;
      return { ok: true, state };
    }
    case 'shoot': {
      const v = state.vehicles.find((x) => x.id === turn.vehicleId);
      if (!v || turn.mode !== 'attack' || v.type === 'bridge') return fail('Wähle zuerst „Fahren + Schießen“.');
      if (!Number.isFinite(action.angle) || !Number.isFinite(action.range)) return fail('Ungültiger Schuss.');
      if (!turn.moved) return fail('Erst fahren (oder „Ohne Fahren schießen“), dann schießen.');
      if (inOwnBase(state, v)) return fail('Aus der Kaserne heraus kann man nicht schießen.');
      const range = Math.min(shotRange(v.type, state.map.width), Math.max(MIN_RANGE, action.range));
      v.heading = action.angle;
      const res = traceShot(state, v, action.angle, range);
      state.shots.push({ from: { x: v.x, y: v.y }, to: res.to, owner: slot, hit: res.hit?.id ?? null, turn: state.turnNumber });
      if (res.hit) {
        const target = res.hit;
        target.hp = Math.max(0, target.hp - DAMAGE[v.type]);
        const victim = playerOf(state, target.owner)?.name ?? '?';
        if (target.hp <= 0) state.log.push(`${name} zerstört ${TYPE_A[target.type]} von ${victim}!`);
        else state.log.push(`${name} trifft ${TYPE_A[target.type]} von ${victim}.`);
        checkWinner(state);
      } else if (res.blockedBy === 'mountain') {
        state.log.push(`${name} schießt in einen Berg.`);
      } else {
        state.log.push(`${name} schießt daneben.`);
      }
      if (!state.winner) nextTurn(state);
      return { ok: true, state };
    }
    case 'endTurn': {
      nextTurn(state);
      return { ok: true, state };
    }
  }
}

function moveVehicle(state: GameState, v: Vehicle, to: Vec) {
  state.moves.push({ from: { x: v.x, y: v.y }, to: { ...to }, owner: v.owner, turn: state.turnNumber });
  if (state.moves.length > 200) state.moves.shift();
  v.heading = Math.atan2(to.y - v.y, to.x - v.x);
  v.x = to.x;
  v.y = to.y;
  if (!inRect(v, state.map.bases[v.owner])) v.leftBase = true;
}

function checkWinner(state: GameState) {
  for (const p of state.players) {
    const wasAlive = p.alive;
    p.alive = state.vehicles.some((v) => v.owner === p.slot && isCombat(v) && isAlive(v));
    if (wasAlive && !p.alive) state.log.push(`${p.name} hat keine Fahrzeuge mehr.`);
  }
  const teams = new Set(state.players.filter((p) => p.alive).map((p) => p.team));
  if (teams.size <= 1) {
    const team = [...teams][0];
    state.winner = state.players.filter((p) => p.team === team).map((p) => p.slot);
    const names = state.players.filter((p) => state.winner!.includes(p.slot)).map((p) => p.name).join(' & ');
    state.log.push(`${names} ${state.winner.length > 1 ? 'gewinnen' : 'gewinnt'}!`);
  }
}

export function nextTurn(state: GameState) {
  const order = TURN_ORDER.filter((s) => state.players.some((p) => p.slot === s && p.alive));
  if (order.length === 0) return;
  const idx = TURN_ORDER.indexOf(state.turn.player);
  let next = order[0];
  for (let i = 1; i <= 4; i++) {
    const s = TURN_ORDER[(idx + i) % 4];
    if (order.includes(s)) { next = s; break; }
  }
  state.turn = freshTurn(next);
  state.turnNumber++;
  if (state.shots.length > 60) state.shots.splice(0, state.shots.length - 60);
}
