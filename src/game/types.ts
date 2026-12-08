// Grundtypen des Spiels. Alle Koordinaten sind in Kästchen (1 = ein Kästchen).

export type VehicleType = 'tank' | 'car' | 'bridge';
export type GameMode = 'ffa' | 'teams';

export interface Vec { x: number; y: number }

export interface Vehicle {
  id: string;
  owner: number; // Slot des Spielers
  type: VehicleType;
  x: number;
  y: number;
  hp: number;
  heading: number; // Blickrichtung in Radiant (nur für die Zeichnung)
  leftBase: boolean; // hat die Kaserne verlassen
  placed: boolean; // nur Brücke: liegt über dem Fluss
}

export interface Mountain { x: number; y: number; r: number; seed: number }

export interface Rect { x: number; y: number; w: number; h: number }

export interface GameMap {
  width: number;
  height: number;
  riverTop: number; // Fluss geht von riverTop bis riverBottom (waagerecht)
  riverBottom: number;
  mountains: Mountain[];
  bases: Rect[]; // Kaserne pro Slot (Index = Slot)
  seed: number;
}

export interface PlayerInfo {
  slot: number;
  name: string;
  kind: 'human' | 'bot';
  team: number; // bei Jeder-gegen-jeden = slot
  alive: boolean;
}

export type TurnMode = 'drive' | 'attack';

export interface TurnState {
  player: number; // Slot
  bridgeMoved: boolean;
  vehicleId: string | null;
  mode: TurnMode | null;
  moved: boolean;
}

export interface ShotMark {
  from: Vec;
  to: Vec;
  owner: number;
  hit: string | null; // getroffenes Fahrzeug
  turn: number;
}

export interface MoveMark { from: Vec; to: Vec; owner: number; turn: number }

export interface GameState {
  map: GameMap;
  mode: GameMode;
  players: PlayerInfo[];
  vehicles: Vehicle[];
  turn: TurnState;
  turnNumber: number;
  shots: ShotMark[];
  moves: MoveMark[];
  log: string[];
  winner: number[] | null; // Slots der Gewinner
  startRolls: { slot: number; rolls: number[] }[]; // Würfelwürfe um den Start (mehrere bei Gleichstand)
}

export type Action =
  | { type: 'moveBridge'; to: Vec }
  | { type: 'select'; vehicleId: string; mode: TurnMode }
  | { type: 'move'; to: Vec }
  | { type: 'skipMove' }
  | { type: 'shoot'; angle: number; range: number }
  | { type: 'endTurn' };
