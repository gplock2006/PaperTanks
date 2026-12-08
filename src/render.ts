import rough from 'roughjs';
import type { Drawable, Options } from 'roughjs/bin/core';
import type { RoughCanvas } from 'roughjs/bin/canvas';
import type { GameState, Vec, Vehicle } from './game/types';
import { BRIDGE_HALF_WIDTH, MAX_HP } from './game/rules';

// Zeichnungen werden in "Papier-Einheiten" erzeugt (20 pro Kästchen) und dann skaliert.
// So sieht die Karte beim Zoomen aus wie ein vergrößertes Blatt.
export const P = 20;

export const PEN_COLORS = ['#1d4ed8', '#d62828', '#2a8f3a', '#7b2cbf'];
export const PEN_NAMES = ['Blau', 'Rot', 'Grün', 'Lila'];
const PAPER = '#fbf9f1';
const GRID = 'rgba(120,160,215,0.45)';
const PENCIL = '#4a4a4a';

const gen = rough.generator();

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 2147483646 + 1;
}

export interface Overlay {
  selected?: string | null;
  range?: { center: Vec; steps: number; base?: { x: number; y: number; w: number; h: number } } | null;
  preview?: { from: Vec; to: Vec; ok: boolean; shape: Vehicle } | null;
  aim?: { from: Vec; angle: number } | null;
  shotRange?: { center: Vec; r: number; faint?: boolean } | null; // blasser Kreis: so weit kann geschossen werden
  anim?: Map<string, Vec>; // animierte Positionen
  shotProgress?: Map<number, number>; // Index im shots-Array -> 0..1
  highlight?: string[]; // Fahrzeuge, die man antippen kann
}

export class Renderer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  rc: RoughCanvas;
  zoom = 12; // Pixel pro Kästchen
  cx = 25; // Weltpunkt in der Bildschirmmitte
  cy = 25;
  private staticCache: { key: string; list: Drawable[] } | null = null;
  private cache = new Map<string, Drawable[]>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.rc = rough.canvas(canvas);
  }

  get dpr() { return window.devicePixelRatio || 1; }
  get w() { return this.canvas.clientWidth; }
  get h() { return this.canvas.clientHeight; }

  resize() {
    const d = this.dpr;
    this.canvas.width = Math.round(this.w * d);
    this.canvas.height = Math.round(this.h * d);
  }

  toWorld(sx: number, sy: number): Vec {
    return { x: (sx - this.w / 2) / this.zoom + this.cx, y: (sy - this.h / 2) / this.zoom + this.cy };
  }

  toScreen(p: Vec): Vec {
    return { x: (p.x - this.cx) * this.zoom + this.w / 2, y: (p.y - this.cy) * this.zoom + this.h / 2 };
  }

  fitZoom(size: number) {
    // unten liegt das Bedienfeld, oben die Statuszeile
    return Math.min(this.w, this.h - 150) / (size + 2);
  }

  clampCamera(size: number) {
    const minZ = this.fitZoom(size) * 0.9;
    this.zoom = Math.max(minZ, Math.min(70, this.zoom));
    const hw = this.w / 2 / this.zoom, hh = this.h / 2 / this.zoom;
    const clampAxis = (c: number, half: number) => {
      if (half * 2 >= size + 2) { const slack = half - (size + 2) / 2; return Math.max(size / 2 - slack, Math.min(size / 2 + slack, c)); }
      return Math.max(half - 1, Math.min(size + 1 - half, c));
    };
    this.cx = clampAxis(this.cx, hw);
    // oben Statuszeile, unten Bedienfeld: dort darf man die Karte etwas weiter schieben
    if (hh * 2 >= size + 2) this.cy = clampAxis(this.cy, hh);
    else this.cy = Math.max(hh - 1 - 70 / this.zoom, Math.min(size + 1 - hh + 170 / this.zoom, this.cy));
  }

  private memo(key: string, make: () => Drawable[]) {
    let d = this.cache.get(key);
    if (!d) {
      d = make();
      if (this.cache.size > 600) this.cache.clear();
      this.cache.set(key, d);
    }
    return d;
  }

  draw(state: GameState, ov: Overlay) {
    const ctx = this.ctx;
    const d = this.dpr;
    const map = state.map;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#e8e3d3';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // Welt -> Bildschirm, in Papier-Einheiten
    const s = (this.zoom / P) * d;
    const ox = (this.w / 2 - this.cx * this.zoom) * d;
    const oy = (this.h / 2 - this.cy * this.zoom) * d;
    ctx.setTransform(s, 0, 0, s, ox, oy);

    // Papier mit Kästchen
    const W = map.width * P, H = map.height * P;
    ctx.fillStyle = PAPER;
    ctx.shadowColor = 'rgba(0,0,0,0.25)';
    ctx.shadowBlur = 12;
    ctx.fillRect(-P, -P, W + 2 * P, H + 2 * P);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = GRID;
    ctx.lineWidth = Math.max(0.6, 1 / s);
    ctx.beginPath();
    for (let i = -1; i <= map.width + 1; i++) { ctx.moveTo(i * P, -P); ctx.lineTo(i * P, H + P); }
    for (let j = -1; j <= map.height + 1; j++) { ctx.moveTo(-P, j * P); ctx.lineTo(W + P, j * P); }
    ctx.stroke();

    // Fluss, Berge, Kasernen (ändern sich nie -> einmal erzeugen)
    const skey = `${map.seed}:${state.players.map((p) => p.slot).join(',')}`;
    if (!this.staticCache || this.staticCache.key !== skey) {
      this.staticCache = { key: skey, list: this.buildStatic(state) };
    }
    for (const dr of this.staticCache.list) this.rc.draw(dr);
    for (const p of state.players) {
      const b = map.bases[p.slot];
      ctx.fillStyle = PEN_COLORS[p.slot];
      ctx.globalAlpha = 0.8;
      ctx.font = `${P * 0.9}px "Patrick Hand", cursive`;
      ctx.textAlign = 'center';
      const top = b.y === 0;
      ctx.fillText('Kaserne', (b.x + b.w / 2) * P, top ? (b.y + b.h + 0.95) * P : (b.y - 0.35) * P);
      ctx.globalAlpha = 1;
    }

    // Fahrspuren (Bleistift, verblassen)
    for (const m of state.moves) {
      const age = state.turnNumber - m.turn;
      if (age > 6) continue;
      ctx.globalAlpha = Math.max(0.08, 0.45 - age * 0.06);
      ctx.strokeStyle = PEN_COLORS[m.owner];
      ctx.setLineDash([P * 0.25, P * 0.25]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(m.from.x * P, m.from.y * P);
      ctx.lineTo(m.to.x * P, m.to.y * P);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Reichweite des gewählten Fahrzeugs
    if (ov.range) {
      const r = ov.range;
      const opts: Options = { stroke: 'rgba(240,170,0,0.9)', strokeWidth: 1.5, fill: 'rgba(255,215,0,0.35)', fillStyle: 'hachure', hachureGap: 7, roughness: 1.2, seed: 7 };
      const b = r.base;
      const dr = this.memo(`range:${r.center.x},${r.center.y},${r.steps}:${b ? b.x + ',' + b.y : ''}`, () => {
        if (!b) return [gen.circle(r.center.x * P, r.center.y * P, r.steps * 2 * P, opts)];
        // Aus der Kaserne: Bereich zählt ab der Mauer -> abgerundetes Rechteck um die Kaserne
        const pts: [number, number][] = [];
        const corners: [number, number, number][] = [[b.x + b.w, b.y + b.h, 0], [b.x, b.y + b.h, 90], [b.x, b.y, 180], [b.x + b.w, b.y, 270]];
        for (const [cx, cy, a0] of corners) {
          for (let a = a0; a <= a0 + 90; a += 15) {
            const rad = (a * Math.PI) / 180;
            pts.push([(cx + Math.cos(rad) * r.steps) * P, (cy + Math.sin(rad) * r.steps) * P]);
          }
        }
        return [gen.polygon(pts, opts)];
      });
      dr.forEach((x) => this.rc.draw(x));
    }

    // Schussreichweite (blass)
    if (ov.shotRange) {
      const sr = ov.shotRange;
      const dr = this.memo(`srange:${sr.center.x},${sr.center.y},${sr.r}:${sr.faint ? 1 : 0}`, () => [gen.circle(sr.center.x * P, sr.center.y * P, sr.r * 2 * P,
        sr.faint
          ? { stroke: 'rgba(214,40,40,0.3)', strokeWidth: 1.2, strokeLineDash: [4, 7], fill: 'rgba(214,40,40,0.03)', fillStyle: 'solid', roughness: 1, seed: 9 }
          : { stroke: 'rgba(214,40,40,0.35)', strokeWidth: 1.4, strokeLineDash: [6, 6], fill: 'rgba(214,40,40,0.06)', fillStyle: 'solid', roughness: 1, seed: 9 })]);
      dr.forEach((x) => this.rc.draw(x));
    }

    // Schüsse: Kugelschreiber-Striche, verblassen nach wenigen Zügen
    state.shots.forEach((sh, i) => {
      const age = state.turnNumber - sh.turn;
      const prog = ov.shotProgress?.get(i) ?? 1;
      const alpha = age <= 1 ? 0.95 : 0.5 - (age - 2) * 0.13;
      if (alpha < 0.04) return;
      ctx.globalAlpha = alpha;
      const to = { x: sh.from.x + (sh.to.x - sh.from.x) * prog, y: sh.from.y + (sh.to.y - sh.from.y) * prog };
      const key = `shot:${i}:${sh.turn}:${sh.from.x},${sh.from.y}:${prog === 1 ? 'f' : prog.toFixed(2)}`;
      const dr = this.memo(key, () => {
        const list = [gen.line(sh.from.x * P, sh.from.y * P, to.x * P, to.y * P,
          { stroke: PEN_COLORS[sh.owner], strokeWidth: 1.6, roughness: 1.1, bowing: 2, seed: hash(key) })];
        if (prog === 1 && sh.hit) list.push(...starburst(sh.to, PEN_COLORS[sh.owner], hash(key)));
        return list;
      });
      dr.forEach((x) => this.rc.draw(x));
    });
    ctx.globalAlpha = 1;

    // Fahrzeuge (gelegte Brücken zuerst)
    const sorted = [...state.vehicles].sort((a, b) => Number(b.type === 'bridge' && b.placed) - Number(a.type === 'bridge' && a.placed));
    for (const v of sorted) {
      const pos = ov.anim?.get(v.id) ?? v;
      const shape = { ...v, x: pos.x, y: pos.y };
      if (ov.highlight?.includes(v.id)) {
        ctx.fillStyle = 'rgba(255,215,0,0.35)';
        ctx.beginPath();
        ctx.arc(pos.x * P, pos.y * P, P * 1.05, 0, Math.PI * 2);
        ctx.fill();
      }
      this.drawVehicle(shape, 1);
      if (ov.selected === v.id) {
        const dr = this.memo(`sel:${pos.x},${pos.y}`, () => [gen.circle(pos.x * P, pos.y * P, P * 2.3, { stroke: '#222', strokeWidth: 1.4, roughness: 1.6, seed: 3 })]);
        dr.forEach((x) => this.rc.draw(x));
      }
    }

    // Vorschau einer Fahrt
    if (ov.preview) {
      const pv = ov.preview;
      ctx.strokeStyle = pv.ok ? '#333' : '#d62828';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pv.from.x * P, pv.from.y * P);
      ctx.lineTo(pv.to.x * P, pv.to.y * P);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.45;
      this.drawVehicle({ ...pv.shape, x: pv.to.x, y: pv.to.y, heading: Math.atan2(pv.to.y - pv.from.y, pv.to.x - pv.from.x) || pv.shape.heading }, 0.45);
      ctx.globalAlpha = 1;
      if (!pv.ok) {
        const x = pv.to.x * P, y = pv.to.y * P;
        ctx.strokeStyle = '#d62828';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - 6, y - 6); ctx.lineTo(x + 6, y + 6); ctx.moveTo(x + 6, y - 6); ctx.lineTo(x - 6, y + 6);
        ctx.stroke();
      }
    }

    // Zielzeiger
    if (ov.aim) {
      const a = ov.aim;
      const len = 1.5; // kurzer Zeiger (vorher 3,2)
      const ex = a.from.x + Math.cos(a.angle) * len, ey = a.from.y + Math.sin(a.angle) * len;
      ctx.strokeStyle = '#111';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo((a.from.x + Math.cos(a.angle) * 0.9) * P, (a.from.y + Math.sin(a.angle) * 0.9) * P);
      ctx.lineTo(ex * P, ey * P);
      const hx = Math.cos(a.angle + Math.PI * 0.8) * P * 0.35, hy = Math.sin(a.angle + Math.PI * 0.8) * P * 0.35;
      const kx = Math.cos(a.angle - Math.PI * 0.8) * P * 0.35, ky = Math.sin(a.angle - Math.PI * 0.8) * P * 0.35;
      ctx.moveTo(ex * P, ey * P); ctx.lineTo(ex * P + hx, ey * P + hy);
      ctx.moveTo(ex * P, ey * P); ctx.lineTo(ex * P + kx, ey * P + ky);
      ctx.stroke();
      // gepunktete Hilfslinie
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(ex * P, ey * P);
      ctx.lineTo((a.from.x + Math.cos(a.angle) * 9) * P, (a.from.y + Math.sin(a.angle) * 9) * P);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineCap = 'butt';
    }
  }

  private buildStatic(state: GameState): Drawable[] {
    const map = state.map;
    const out: Drawable[] = [];
    const W = map.width * P;
    // Rand des Spielfelds mit Kuli
    out.push(gen.rectangle(0, 0, W, map.height * P, { stroke: '#2b2b2b', strokeWidth: 1.6, roughness: 1.3, seed: 11 }));
    // Fluss mit leichter Welle
    const top: [number, number][] = [], bot: [number, number][] = [];
    const amp = 0.22 * P;
    for (let x = 0; x <= map.width; x += 0.5) {
      top.push([x * P, map.riverTop * P - amp * Math.sin(x * 0.55 + map.seed)]);
      bot.push([x * P, map.riverBottom * P + amp * Math.sin(x * 0.5 + map.seed * 1.7 + 1)]);
    }
    const poly = [...top, ...bot.reverse()];
    out.push(gen.polygon(poly, {
      stroke: '#2f6fd1', strokeWidth: 1.6, fill: 'rgba(70,140,230,0.65)', fillStyle: 'hachure', hachureAngle: -20, hachureGap: 4.5, fillWeight: 1.1, roughness: 1.2, seed: 21,
    }));
    // Berge
    for (const m of map.mountains) {
      const r = rngLocal(m.seed);
      const n = 9;
      const pts: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + r() * 0.3;
        const rad = (i % 2 === 0 ? m.r : m.r * (0.72 + r() * 0.12));
        pts.push([(m.x + Math.cos(a) * rad) * P, (m.y + Math.sin(a) * rad) * P]);
      }
      out.push(gen.polygon(pts, { stroke: '#6b4a2b', strokeWidth: 1.5, fill: 'rgba(140,100,60,0.55)', fillStyle: 'cross-hatch', hachureGap: 5, roughness: 1.4, seed: m.seed }));
      // kleine Gipfelzeichen
      const peaks = Math.max(1, Math.round(m.r));
      for (let i = 0; i < peaks; i++) {
        const px = m.x + (r() - 0.5) * m.r * 0.8, py = m.y + (r() - 0.5) * m.r * 0.6;
        const s = 0.55 + r() * 0.3;
        out.push(gen.linearPath([[(px - s) * P, (py + s * 0.6) * P], [px * P, (py - s * 0.7) * P], [(px + s) * P, (py + s * 0.6) * P]],
          { stroke: '#3d2a17', strokeWidth: 1.6, roughness: 0.9, seed: m.seed * 7 + i }));
      }
    }
    // Kasernen
    for (const p of state.players) {
      const b = map.bases[p.slot];
      out.push(gen.rectangle(b.x * P + 3, b.y * P + 3, b.w * P - 6, b.h * P - 6, {
        stroke: PEN_COLORS[p.slot], strokeWidth: 2, roughness: 1.6, fill: PEN_COLORS[p.slot] + '22', fillStyle: 'hachure', hachureGap: 10, seed: 31 + p.slot,
      }));
    }
    return out;
  }

  drawVehicle(v: Vehicle, alpha: number) {
    const color = PEN_COLORS[v.owner];
    const dead = v.hp <= 0;
    const key = `veh:${v.id}:${v.x},${v.y}:${v.heading.toFixed(2)}:${v.hp}:${v.placed}:${alpha}`;
    const list = this.memo(key, () => {
      const seed = hash(v.id);
      const opts: Options = {
        stroke: dead ? '#888' : color, strokeWidth: 1.8, roughness: 1.3, seed,
        fill: dead ? 'rgba(120,120,120,0.25)' : color, fillStyle: 'hachure', hachureGap: 3.2, fillWeight: 1,
      };
      const out: Drawable[] = [];
      const x = v.x * P, y = v.y * P;
      if (v.type === 'tank') {
        const pts = [0, 2.3, -2.3].map((a) => [x + Math.cos(v.heading + a) * P * (a === 0 ? 0.85 : 0.7), y + Math.sin(v.heading + a) * P * (a === 0 ? 0.85 : 0.7)] as [number, number]);
        out.push(gen.polygon(pts, opts));
      } else if (v.type === 'car') {
        out.push(gen.polygon(rotRect(x, y, P * 1.25, P * 0.7, v.heading), opts));
      } else if (v.placed) {
        const hw = BRIDGE_HALF_WIDTH * P;
        const len = 1.6 * P;
        out.push(gen.rectangle(x - hw, y - len, hw * 2, len * 2, { ...opts, fill: '#c8a26a', fillStyle: 'solid', stroke: color, strokeWidth: 2 }));
        for (let i = -3; i <= 3; i++) {
          out.push(gen.line(x - hw, y + (i * len) / 3.5, x + hw, y + (i * len) / 3.5, { stroke: '#6b4a2b', strokeWidth: 1, roughness: 0.8, seed: seed + i }));
        }
      } else {
        out.push(gen.rectangle(x - P * 0.5, y - P * 0.5, P, P, { ...opts, fillStyle: 'zigzag', hachureGap: 4 }));
      }
      if (v.type !== 'bridge') {
        const max = MAX_HP[v.type];
        if (dead) {
          out.push(gen.line(x - P * 0.8, y - P * 0.8, x + P * 0.8, y + P * 0.8, { stroke: '#222', strokeWidth: 2.4, roughness: 1.5, seed: seed + 1 }));
          out.push(gen.line(x + P * 0.8, y - P * 0.8, x - P * 0.8, y + P * 0.8, { stroke: '#222', strokeWidth: 2.4, roughness: 1.5, seed: seed + 2 }));
        } else if (v.hp < max) {
          // Treffer als kleine Kritzel-Kreuze
          const hits = max - v.hp;
          for (let i = 0; i < hits; i++) {
            const hx = x + (i - (hits - 1) / 2) * P * 0.45, hy = y - P * 0.95;
            out.push(gen.line(hx - 4, hy - 4, hx + 4, hy + 4, { stroke: '#111', strokeWidth: 1.6, roughness: 0.8, seed: seed + 10 + i }));
            out.push(gen.line(hx + 4, hy - 4, hx - 4, hy + 4, { stroke: '#111', strokeWidth: 1.6, roughness: 0.8, seed: seed + 20 + i }));
          }
        }
      }
      return out;
    });
    const ctx = this.ctx;
    const prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * (v.hp <= 0 ? 0.6 : 1);
    list.forEach((d) => this.rc.draw(d));
    ctx.globalAlpha = prev;
  }

  /** Welches Fahrzeug liegt unter diesem Weltpunkt? */
  pick(state: GameState, p: Vec, filter: (v: Vehicle) => boolean): Vehicle | null {
    let best: Vehicle | null = null;
    let bd = Math.max(1.1, 18 / this.zoom);
    for (const v of state.vehicles) {
      if (!filter(v)) continue;
      const d = Math.hypot(v.x - p.x, v.y - p.y);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }
}

function rotRect(cx: number, cy: number, w: number, h: number, a: number): [number, number][] {
  const c = Math.cos(a), s = Math.sin(a);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

function starburst(p: Vec, color: string, seed: number): Drawable[] {
  const out: Drawable[] = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI + 0.3;
    out.push(gen.line((p.x - Math.cos(a) * 0.7) * P, (p.y - Math.sin(a) * 0.7) * P, (p.x + Math.cos(a) * 0.7) * P, (p.y + Math.sin(a) * 0.7) * P,
      { stroke: color, strokeWidth: 1.8, roughness: 1, seed: seed + i }));
  }
  return out;
}

function rngLocal(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

