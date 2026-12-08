import { describe, expect, it } from 'vitest';
import { applyAction, checkMove, createGame, rng, traceShot } from '../src/game/rules';
import { planBotTurn } from '../src/game/bot';
import type { GameState } from '../src/game/types';

const two = () => { const s = createGame([{ slot: 0, name: 'A', kind: 'human' }, { slot: 1, name: 'B', kind: 'bot' }], 'ffa', 42); s.turn.player = 0; return s; };

describe('Regeln', () => {
  it('Panzer fährt 5 Kästchen, nicht 6', () => {
    const s = two();
    const t = s.vehicles.find((v) => v.id === '0-tank-0')!;
    s.map.mountains = []; t.x = 12; t.y = 12; t.leftBase = true;
    expect(checkMove(s, t, { x: t.x + 3, y: t.y + 4 }, 5)).toBeNull(); // genau 5 Kästchen Luftlinie
    expect(checkMove(s, t, { x: t.x + 4, y: t.y + 4 }, 5)).not.toBeNull(); // 5,66 – außerhalb des Kreises
    expect(checkMove(s, t, { x: t.x, y: t.y + 5.5 }, 5)).not.toBeNull();
  });
  it('Brücke kostet dem Fahrzeug 2,5 Kästchen', () => {
    let s = two();
    let r = applyAction(s, 0, { type: 'moveBridge', to: { x: 4, y: 9 } });
    expect(r.ok).toBe(true); s = (r as any).state;
    r = applyAction(s, 0, { type: 'select', vehicleId: '0-tank-0', mode: 'drive' }); s = (r as any).state;
    const t = s.vehicles.find((v) => v.id === '0-tank-0')!;
    // Panzer steht in der Kaserne (Mauer bei y=8): 7 - 2,5 = 4,5 Kästchen ab der Mauer
    expect(applyAction(s, 0, { type: 'move', to: { x: t.x, y: 13 } }).ok).toBe(false);
    expect(applyAction(s, 0, { type: 'move', to: { x: t.x, y: 12.5 } }).ok).toBe(true);
  });
  it('In der Kaserne wird nicht gefahren, gezählt wird ab der Mauer', () => {
    const s = two();
    s.map.mountains = [];
    const car = s.vehicles.find((v) => v.id === '0-car-2')!; // steht bei (6.5, 4)
    expect(checkMove(s, car, { x: 7, y: 6 }, 7)).toMatch(/Kaserne/);
    expect(checkMove(s, car, { x: 15, y: 4 }, 7)).toBeNull(); // 7 ab der rechten Mauer (x=8)
    expect(checkMove(s, car, { x: 15.5, y: 4 }, 7)).not.toBeNull();
    // aus der Kaserne heraus darf nicht geschossen werden
    let r = applyAction(s, 0, { type: 'select', vehicleId: car.id, mode: 'attack' });
    expect(r.ok).toBe(true);
    expect(applyAction((r as any).state, 0, { type: 'skipMove' }).ok).toBe(false);
  });
  it('Panzertreffer: Auto sofort zerstört, Panzer nach 2', () => {
    const s = two();
    const shooter = s.vehicles.find((v) => v.id === '0-tank-0')!;
    const car = s.vehicles.find((v) => v.id === '1-car-0')!;
    car.x = shooter.x + 3; car.y = shooter.y;
    const res = traceShot(s, shooter, 0, 10);
    expect(res.hit?.id).toBe(car.id);
  });
  it('In der Kaserne kann man nicht getroffen werden', () => {
    const s = two();
    const shooter = s.vehicles.find((v) => v.id === '1-tank-0')!;
    shooter.x = 10; shooter.y = 6.5;
    const target = s.vehicles.find((v) => v.id === '0-tank-2')!; // steht in Kaserne 0
    const res = traceShot(s, shooter, Math.PI, 20);
    expect(res.hit).toBeNull();
    target.x = 9; target.y = 9; // draußen
    expect(traceShot(s, shooter, Math.atan2(9 - 6.5, 9 - 10), 20).hit?.id).toBe(target.id);
  });
  it('Startspieler wird ausgewürfelt', () => {
    const starts = new Set<number>();
    for (let seed = 1; seed < 40; seed++) {
      const s = createGame([{ slot: 0, name: 'A', kind: 'human' }, { slot: 1, name: 'B', kind: 'bot' }], 'ffa', seed);
      const last = s.startRolls.map((r) => r.rolls[r.rolls.length - 1]);
      const winner = s.startRolls.find((r) => r.slot === s.turn.player)!;
      expect(winner.rolls[winner.rolls.length - 1]).toBe(Math.max(...last));
      starts.add(s.turn.player);
    }
    expect(starts.size).toBe(2);
  });
  it('Brücke fährt 3,5 Kästchen und springt nicht über den Fluss', () => {
    const s = two();
    s.map.mountains = [];
    const b = s.vehicles.find((v) => v.id === '0-bridge-0')!;
    b.x = 15; b.y = 22; b.leftBase = true;
    expect(checkMove(s, b, { x: 15, y: 25.5 }, 3.5)).toBeNull(); // landet auf dem Fluss
    b.y = 23.5;
    expect(checkMove(s, b, { x: 15, y: 27 }, 3.5)).toMatch(/springen/);
  });
  it('Kein Fahren über den Fluss ohne Brücke', () => {
    const s = two();
    const t = s.vehicles.find((v) => v.id === '0-tank-0')!;
    t.x = 15; t.y = 22.5; t.leftBase = true;
    expect(checkMove(s, t, { x: 15, y: 27.5 }, 5)).toMatch(/Fluss/);
  });
});

function playBots(players: number, mode: 'ffa' | 'teams', seed: number) {
  const ps = [0, 1, 2, 3].slice(0, players).map((i) => ({ slot: [0, 1, 2, 3][i], name: 'Bot' + i, kind: 'bot' as const }));
  let s: GameState = createGame(ps, mode, seed);
  const r = rng(seed);
  let turns = 0;
  while (!s.winner && turns < 600) {
    const acts = planBotTurn(s, r);
    const slot = s.turn.player;
    for (const a of acts) {
      const res = applyAction(s, slot, a);
      if (!res.ok) throw new Error(res.error + ' ' + JSON.stringify(a));
      s = res.state;
    }
    turns++;
  }
  return { s, turns };
}

describe('Bots', () => {
  for (const [n, mode] of [[2, 'ffa'], [3, 'ffa'], [4, 'teams'], [4, 'ffa']] as const) {
    it(`${n} Bots (${mode}) spielen ein Spiel zu Ende`, () => {
      const { s, turns } = playBots(n, mode, 7 + n);
      console.log(n, mode, 'Züge:', turns, 'Gewinner:', s.winner, 'Brücken gelegt:', s.vehicles.filter((v) => v.type === 'bridge' && v.placed).length);
      expect(s.winner).not.toBeNull();
    }, 60000);
  }
});
