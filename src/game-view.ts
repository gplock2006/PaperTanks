import { h } from './dom';
import { HostSession, type Session } from './net';
import { PEN_COLORS, PEN_NAMES, Renderer, type Overlay } from './render';
import type { Action, GameState, Vec, Vehicle } from './game/types';
import { BRIDGE_PENALTY, BRIDGE_STEPS, TYPE_NAME, shotRange, TYPE_THE, checkMove, inOwnBase, isAlive, isCombat, moveBudget, playerOf, snapHalf } from './game/rules';

type Phase = 'wait' | 'idle' | 'choose' | 'move' | 'bridge' | 'aim' | 'over';

// Drehung des Zeigers pro Scroll-Pixel bzw. pro Pixel auf dem Drehstreifen (Radiant)
const AIM_PER_WHEEL = 0.0006;
const AIM_PER_DRAG = 0.005;

interface Ptr { x: number; y: number; sx: number; sy: number; type: string; moved: boolean }

export class GameView {
  private root: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private r: Renderer;
  private badge: HTMLDivElement;
  private logEl: HTMLDivElement;
  private hud: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private overlayEl: HTMLDivElement | null = null;

  private pointers = new Map<number, Ptr>();
  private pinch: { dist: number; zoom: number; world: Vec } | null = null;

  private pending: string | null = null;
  private reselecting = false;
  private bridgeMode = false;
  private aim: number | null = null;
  private hover: Vec | null = null;
  private touchPreview: Vec | null = null;

  private prev: GameState | null = null;
  private anims = new Map<string, { from: Vec; to: Vec; start: number }>();
  private shotAnim: { index: number; start: number } | null = null;
  private raf = 0;
  private toastTimer = 0;
  private logOpen = false;
  private logBtn!: HTMLButtonElement;
  private noteEl!: HTMLDivElement;
  private noteTimer = 0;
  private lastTurnKey = '';
  private hudKey = '';
  private camInit = false;

  constructor(parent: HTMLElement, private s: Session, private onLeave: () => void) {
    this.canvas = h('canvas', { id: 'board' });
    this.badge = h('div', { class: 'turnbadge' });
    this.logEl = h('div', { class: 'log', onClick: () => this.toggleLog(false) });
    this.logBtn = h('button', { class: 'small logbtn', onClick: () => this.toggleLog() }, '☰ Züge');
    this.noteEl = h('div', { class: 'lognote', style: 'opacity:0' });
    this.hud = h('div', { class: 'hud' });
    this.toastEl = h('div', { class: 'toast', style: 'opacity:0' });
    const zoom = h('div', { class: 'zoombtns' },
      h('button', { onClick: () => this.zoomBy(1.3), title: 'Hineinzoomen' }, '+'),
      h('button', { onClick: () => this.zoomBy(1 / 1.3), title: 'Herauszoomen' }, '−'),
      h('button', { onClick: () => this.fitAll(), title: 'Ganze Karte' }, '⤢'),
    );
    this.root = h('div', { id: 'game' },
      this.canvas,
      h('div', { class: 'topbar' }, this.badge, h('div', { class: 'spacer' }), this.logBtn, h('button', { class: 'small', onClick: () => this.confirmLeave() }, '☰ Menü')),
      zoom, this.logEl, this.noteEl, this.hud, this.toastEl,
    );
    parent.replaceChildren(this.root);
    this.r = new Renderer(this.canvas);
    this.r.resize();
    this.bindInput();
    (window as any).__pt = this; // für automatische Tests
    window.addEventListener('resize', this.onResize);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    this.root.remove();
  }

  private onResize = () => {
    this.r.resize();
    if (this.s.state) this.r.clampCamera(this.s.state.map.width);
    this.draw();
  };

  get state() { return this.s.state!; }

  /** Handy: Zugliste über den Knopf „Züge“ auf- und zuklappen (am breiten Bildschirm immer sichtbar) */
  private toggleLog(open = !this.logOpen) {
    this.logOpen = open;
    this.root.classList.toggle('logopen', open);
    this.logBtn.classList.toggle('on', open);
    if (this.s.state) this.renderChrome();
  }

  /** Breiter Bildschirm: passt die Karte in die Breite, nach links rücken, damit rechts Platz für die Zugliste bleibt */
  private leaveRoomForLog(size: number) {
    if (window.innerWidth <= 760) return;
    const mapPx = (size + 2) * this.r.zoom;
    if (mapPx >= this.r.w) return;
    const shift = Math.min(150, (this.r.w - mapPx) / 2 - 10);
    if (shift <= 0) return;
    this.r.cx = size / 2 + shift / this.r.zoom;
  }

  /** Handy: neuer Zug kurz als kleiner Hinweis, solange die Liste zu ist */
  private note(msg: string) {
    this.noteEl.textContent = msg;
    this.noteEl.style.opacity = '1';
    clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => { this.noteEl.style.opacity = '0'; }, 3200);
  }

  // -------------------------------------------------------------------------
  // Neuer Spielstand
  // -------------------------------------------------------------------------
  update() {
    const st = this.s.state;
    if (!st) return;
    if (!this.camInit) {
      this.initCamera();
      this.camInit = true;
      if (st.turnNumber === 1 && st.moves.length === 0 && st.startRolls?.length) this.showDice(st);
    }
    const now = performance.now();
    if (this.prev) {
      for (const v of st.vehicles) {
        const o = this.prev.vehicles.find((x) => x.id === v.id);
        if (o && (o.x !== v.x || o.y !== v.y)) {
          const cur = this.animPos(o.id, now) ?? o;
          this.anims.set(v.id, { from: { x: cur.x, y: cur.y }, to: { x: v.x, y: v.y }, start: now });
        }
      }
      const last = st.shots[st.shots.length - 1];
      const plast = this.prev.shots[this.prev.shots.length - 1];
      if (last && (!plast || plast.turn !== last.turn || plast.from.x !== last.from.x || plast.to.x !== last.to.x)) {
        this.shotAnim = { index: st.shots.length - 1, start: now };
      }
      if (st.log.length !== this.prev.log.length || st.log[st.log.length - 1] !== this.prev.log[this.prev.log.length - 1]) {
        const msg = st.log[st.log.length - 1];
        this.note(msg);
        if (/trifft|zerstört|Brücke|Verbindung|wieder da|keine Fahrzeuge/.test(msg)) this.toast(msg);
      }
    }
    const turnKey = `${st.turnNumber}:${st.turn.player}`;
    if (turnKey !== this.lastTurnKey) {
      this.lastTurnKey = turnKey;
      this.pending = null; this.reselecting = false; this.bridgeMode = false; this.aim = null; this.touchPreview = null;
      if (this.isMyTurn() && this.prev) this.toast('Du bist dran!');
    }
    if (st.turn.vehicleId && st.turn.mode === 'attack' && st.turn.moved && this.aim === null) {
      const v = this.vehicle(st.turn.vehicleId);
      if (v) this.aim = v.heading;
    }
    this.prev = st;
    this.renderChrome();
    this.loop();
  }

  private isMyTurn() {
    const st = this.s.state;
    return !!st && !st.winner && this.s.mySlot === st.turn.player;
  }

  private vehicle(id: string | null) { return id ? this.state.vehicles.find((v) => v.id === id) ?? null : null; }

  private phase(): Phase {
    const st = this.state;
    if (st.winner) return 'over';
    if (!this.isMyTurn()) return 'wait';
    const t = st.turn;
    if (this.bridgeMode) return 'bridge';
    if (t.vehicleId && t.mode === 'attack' && t.moved) return 'aim';
    if (t.vehicleId && t.mode && !t.moved && !this.reselecting) return 'move';
    if (this.pending) return 'choose';
    return 'idle';
  }

  private canMoveBridge() {
    const st = this.state;
    const b = st.vehicles.find((v) => v.owner === this.s.mySlot && v.type === 'bridge');
    return !!b && !b.placed && !st.turn.bridgeMoved && !st.turn.moved && !st.turn.vehicleId;
  }

  private act(a: Action) {
    const err = this.s.act(a);
    if (err) this.toast(err);
    return !err;
  }

  // -------------------------------------------------------------------------
  // Oberfläche
  // -------------------------------------------------------------------------
  private renderChrome() {
    const st = this.state;
    const cur = playerOf(st, st.turn.player);
    const color = PEN_COLORS[st.turn.player];
    this.badge.style.color = color;
    this.badge.textContent = st.winner ? 'Spiel vorbei' : this.isMyTurn() ? 'Du bist dran!' : `${cur?.name ?? '?'} (${PEN_NAMES[st.turn.player]}) ist dran`;
    this.logEl.replaceChildren(...st.log.slice(this.logOpen ? -10 : -3).map((l) => h('div', {}, l)));
    this.renderHud();
    if (st.winner) this.showGameOver();
  }

  private renderHud() {
    const st = this.state;
    const ph = this.phase();
    const t = st.turn;
    const key = `${ph}:${t.vehicleId}:${t.mode}:${t.moved}:${t.bridgeMoved}:${this.pending}:${!!this.touchPreview}:${st.turnNumber}`;
    if (key === this.hudKey) return;
    this.hudKey = key;
    const msg = (text: string) => h('div', { class: 'msg' }, text);
    const btn = (label: string, onClick: () => void, cls = '') => h('button', { class: cls, onClick }, label);
    const kids: Node[] = [];
    const confirm = this.touchPreview ? btn('✓ Hierhin', () => this.confirmTouch(), 'primary') : null;

    switch (ph) {
      case 'over':
      case 'wait': {
        const me = st.players.find((p) => p.slot === this.s.mySlot);
        kids.push(msg(me && !me.alive ? 'Du hast keine Fahrzeuge mehr. Schau den anderen zu.' : 'Warte, bis du dran bist …'));
        break;
      }
      case 'idle': {
        kids.push(msg(t.bridgeMoved ? `Brücke bewegt. Jetzt ein Fahrzeug antippen (${fmt(BRIDGE_PENALTY)} Kästchen weniger).` : 'Du bist dran! Tippe ein Fahrzeug an.'));
        const b = h('div', { class: 'btns' });
        if (this.canMoveBridge()) b.append(btn('■ Brücke bewegen', () => {
          this.bridgeMode = true;
          const br = st.vehicles.find((v) => v.owner === this.s.mySlot && v.type === 'bridge');
          if (br) this.ensureVisible(br);
          this.refresh();
        }));
        b.append(btn('Zug beenden', () => this.act({ type: 'endTurn' })));
        kids.push(b);
        break;
      }
      case 'choose': {
        const v = this.vehicle(this.pending)!;
        const drive = moveBudget(st, v, 'drive'), attack = moveBudget(st, v, 'attack');
        kids.push(msg(`${TYPE_NAME[v.type]} gewählt. Was soll ${v.type === 'car' ? 'es' : 'er'} tun?`));
        kids.push(h('div', { class: 'btns' },
          btn(`Fahren (${fmt(drive)})`, () => this.select('drive'), 'primary'),
          btn(`Fahren ${fmt(attack)} + Schießen`, () => this.select('attack'), 'primary'),
          btn('Zurück', () => { this.pending = null; this.refresh(); }),
        ));
        break;
      }
      case 'move': {
        const v = this.vehicle(t.vehicleId)!;
        const budget = moveBudget(st, v, t.mode!);
        if (inOwnBase(st, v)) kids.push(msg(`Raus aus der Kaserne! Gezählt wird ab der Mauer (bis ${fmt(budget)} Kästchen).`));
        else kids.push(msg(t.mode === 'attack'
          ? `Tippe, wohin ${TYPE_THE[v.type]} fährt (bis ${fmt(budget)} Kästchen). Danach schießt du.`
          : `Tippe, wohin ${TYPE_THE[v.type]} fährt (bis ${fmt(budget)} Kästchen).`));
        const b = h('div', { class: 'btns' });
        if (confirm) b.append(confirm);
        if (t.mode === 'attack' && !inOwnBase(st, v)) b.append(btn('Ohne Fahren schießen', () => this.act({ type: 'skipMove' })));
        b.append(btn('Zurück', () => { this.reselecting = true; this.pending = null; this.touchPreview = null; this.refresh(); }));
        kids.push(b);
        break;
      }
      case 'bridge': {
        kids.push(msg(`Tippe, wohin die Brücke soll (bis ${fmt(BRIDGE_STEPS)} Kästchen). Auf dem Fluss bleibt sie liegen.`));
        const b = h('div', { class: 'btns' });
        if (confirm) b.append(confirm);
        b.append(btn('Abbrechen', () => { this.bridgeMode = false; this.touchPreview = null; this.refresh(); }));
        kids.push(b);
        break;
      }
      case 'aim': {
        kids.push(msg('Zielen: Scrollen (oder auf dem Streifen ziehen) dreht den Zeiger. Dann schnell über das rote Feld wischen!'));
        kids.push(this.aimDial());
        kids.push(this.swipePad());
        break;
      }
    }
    this.hud.replaceChildren(...kids);
  }

  private refresh() {
    this.renderHud();
    this.draw();
  }

  private select(mode: 'drive' | 'attack') {
    if (!this.pending) return;
    if (this.act({ type: 'select', vehicleId: this.pending, mode })) {
      this.pending = null;
      this.reselecting = false;
      this.touchPreview = null;
      this.refresh();
    }
  }

  private confirmTouch() {
    const p = this.touchPreview;
    if (!p) return;
    this.touchPreview = null;
    this.moveTo(p);
  }

  private moveTo(p: Vec) {
    if (this.bridgeMode) {
      if (this.act({ type: 'moveBridge', to: p })) this.bridgeMode = false;
    } else {
      this.act({ type: 'move', to: p });
    }
    this.refresh();
  }

  // -------------------------------------------------------------------------
  // Wischen zum Schießen
  // -------------------------------------------------------------------------
  private swipePad() {
    const pad = h('div', { class: 'swipepad' }, 'Hier schnell wischen ➜');
    let samples: { t: number; x: number; y: number }[] = [];
    let active = false;
    pad.addEventListener('pointerdown', (e) => {
      active = true;
      samples = [{ t: e.timeStamp, x: e.clientX, y: e.clientY }];
      pad.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    pad.addEventListener('pointermove', (e) => {
      if (!active) return;
      const evs = (e as any).getCoalescedEvents?.() as PointerEvent[] | undefined;
      for (const ce of evs && evs.length ? evs : [e]) samples.push({ t: ce.timeStamp, x: ce.clientX, y: ce.clientY });
    });
    const finish = (e: PointerEvent) => {
      if (!active) return;
      active = false;
      samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
      const first = samples[0], last = samples[samples.length - 1];
      const total = Math.hypot(last.x - first.x, last.y - first.y);
      if (total < 25) { this.toast('Schneller und weiter wischen!'); return; }
      // Geschwindigkeit der letzten ~80 ms vor dem Loslassen
      const recent = samples.filter((p) => last.t - p.t <= 80);
      const a = recent[0];
      let dist = 0;
      for (let i = 1; i < recent.length; i++) dist += Math.hypot(recent[i].x - recent[i - 1].x, recent[i].y - recent[i - 1].y);
      const dt = Math.max(8, last.t - a.t);
      const speed = dist / dt;
      this.fire(speed);
    };
    pad.addEventListener('pointerup', finish);
    pad.addEventListener('pointercancel', () => { active = false; });
    return pad;
  }

  /** Drehstreifen: mit dem Finger (oder der Maus) nach links/rechts ziehen dreht den Zeiger. */
  private aimDial() {
    const dial = h('div', { class: 'aimdial' }, '⟲  Zeiger drehen  ⟳');
    let lastX: number | null = null;
    dial.addEventListener('pointerdown', (e) => { lastX = e.clientX; dial.setPointerCapture(e.pointerId); e.preventDefault(); });
    dial.addEventListener('pointermove', (e) => {
      if (lastX === null) return;
      this.rotateAim((e.clientX - lastX) * AIM_PER_DRAG);
      lastX = e.clientX;
    });
    const stop = () => { lastX = null; };
    dial.addEventListener('pointerup', stop);
    dial.addEventListener('pointercancel', stop);
    dial.addEventListener('wheel', (e) => { e.preventDefault(); this.rotateAim((e.deltaY + e.deltaX) * AIM_PER_WHEEL * (e.deltaMode ? 40 : 1)); }, { passive: false });
    return dial;
  }

  private rotateAim(da: number) {
    if (this.aim === null) return;
    this.aim += da;
    this.draw();
  }

  private fire(speed: number) {
    if (this.aim === null) return;
    const v = this.vehicle(this.state.turn.vehicleId);
    if (!v) return;
    // Der Schuss fliegt immer bis zum Rand des Reichweitenkreises, das Wischen löst ihn aus
    void speed;
    const range = shotRange(v.type, this.state.map.width);
    // Wie mit dem Stift: ein kleines bisschen Zittern
    const angle = this.aim + (Math.random() - 0.5) * 0.03;
    if (this.act({ type: 'shoot', angle, range })) this.toast('Schuss!');
  }

  // -------------------------------------------------------------------------
  // Eingabe auf der Karte
  // -------------------------------------------------------------------------
  private bindInput() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY, sx: e.offsetX, sy: e.offsetY, type: e.pointerType, moved: false });
      if (this.pointers.size === 2) this.startPinch();
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) { if (e.pointerType === 'mouse') this.onHover(e.offsetX, e.offsetY); return; }
      const dx = e.offsetX - p.x, dy = e.offsetY - p.y;
      p.x = e.offsetX; p.y = e.offsetY;
      if (Math.hypot(p.x - p.sx, p.y - p.sy) > 7) p.moved = true;
      if (this.pointers.size >= 2) { this.doPinch(); return; }
      if (p.moved) {
        this.r.cx -= dx / this.r.zoom;
        this.r.cy -= dy / this.r.zoom;
        this.r.clampCamera(this.state.map.width);
        this.draw();
      }
    });
    const up = (e: PointerEvent) => {
      const p = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (!p || p.moved || e.type === 'pointercancel') return;
      if (this.pointers.size > 0) return;
      this.onTap(e.offsetX, e.offsetY, p.type);
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      // Beim Zielen dreht Scrollen den Zeiger (Mausrad oder zwei Finger auf dem Trackpad)
      if (this.phase() === 'aim' && !e.ctrlKey) {
        this.rotateAim((e.deltaY + e.deltaX) * AIM_PER_WHEEL * (e.deltaMode ? 40 : 1));
        return;
      }
      // Trackpad: zwei Finger schieben = verschieben, zusammenziehen (ctrlKey) = zoomen. Mausrad = zoomen.
      const wheelLike = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
      if (e.ctrlKey || wheelLike) {
        this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
      } else {
        this.r.cx += e.deltaX / this.r.zoom;
        this.r.cy += e.deltaY / this.r.zoom;
        this.r.clampCamera(this.state.map.width);
        this.draw();
      }
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { this.pending = null; this.bridgeMode = false; this.touchPreview = null; if (this.phase() === 'move') this.reselecting = true; this.refresh(); }
    });
  }

  private startPinch() {
    const [a, b] = [...this.pointers.values()];
    a.moved = b.moved = true;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: this.r.zoom, world: this.r.toWorld(mid.x, mid.y) };
  }

  private doPinch() {
    if (!this.pinch) return;
    const [a, b] = [...this.pointers.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    this.r.zoom = this.pinch.zoom * (d / Math.max(10, this.pinch.dist));
    this.r.clampCamera(this.state.map.width);
    // Weltpunkt unter den Fingern festhalten
    this.r.cx = this.pinch.world.x - (mid.x - this.r.w / 2) / this.r.zoom;
    this.r.cy = this.pinch.world.y - (mid.y - this.r.h / 2) / this.r.zoom;
    this.r.clampCamera(this.state.map.width);
    this.draw();
  }

  private zoomAt(sx: number, sy: number, f: number) {
    const w = this.r.toWorld(sx, sy);
    this.r.zoom *= f;
    this.r.clampCamera(this.state.map.width);
    this.r.cx = w.x - (sx - this.r.w / 2) / this.r.zoom;
    this.r.cy = w.y - (sy - this.r.h / 2) / this.r.zoom;
    this.r.clampCamera(this.state.map.width);
    this.draw();
  }

  private zoomBy(f: number) { this.zoomAt(this.r.w / 2, this.r.h / 2, f); }

  private fitAll() {
    const size = this.state.map.width;
    this.r.zoom = this.r.fitZoom(size);
    this.r.cx = size / 2; this.r.cy = size / 2 + 50 / this.r.zoom;
    this.r.clampCamera(size);
    this.leaveRoomForLog(size);
    this.draw();
  }

  private initCamera() {
    const st = this.state;
    this.r.resize();
    const fit = this.r.fitZoom(st.map.width);
    if (fit >= 13 || this.s.mySlot === null) { this.fitAll(); return; }
    const b = st.map.bases[this.s.mySlot];
    this.r.zoom = 15;
    this.r.cx = b.x + b.w / 2;
    this.r.cy = b.y + b.h / 2 + (b.y === 0 ? 4 : 0);
    this.r.clampCamera(st.map.width);
    this.leaveRoomForLog(st.map.width);
  }

  /** Karte verschieben, falls der Punkt gerade nicht zu sehen ist. */
  private ensureVisible(p: Vec) {
    const sp = this.r.toScreen(p);
    if (sp.x > 40 && sp.y > 70 && sp.x < this.r.w - 70 && sp.y < this.r.h - 160) return;
    this.r.cx = p.x;
    this.r.cy = p.y + 40 / this.r.zoom;
    this.r.clampCamera(this.state.map.width);
  }

  private onHover(sx: number, sy: number) {
    const ph = this.phase();
    if (ph === 'aim') return; // Maus zielt nur mit gedrückter Taste oder Klick
    if (ph !== 'move' && ph !== 'bridge') { if (this.hover) { this.hover = null; this.draw(); } return; }
    const w = this.r.toWorld(sx, sy);
    const p = { x: snapHalf(w.x), y: snapHalf(w.y) };
    if (!this.hover || this.hover.x !== p.x || this.hover.y !== p.y) { this.hover = p; this.draw(); }
  }

  private onTap(sx: number, sy: number, type: string) {
    const ph = this.phase();
    const st = this.state;
    const w = this.r.toWorld(sx, sy);
    const me = this.s.mySlot;
    const own = (v: Vehicle) => v.owner === me && isAlive(v);
    if (ph === 'aim') return; // gezielt wird nur per Scrollen / Drehstreifen
    if (ph === 'wait' || ph === 'over') return;

    if (ph === 'move' || ph === 'bridge') {
      const hit = this.r.pick(st, w, (v) => own(v) && isCombat(v) && v.id !== st.turn.vehicleId);
      if (ph === 'move' && hit && !st.turn.moved) { this.reselecting = true; this.pending = hit.id; this.touchPreview = null; this.refresh(); return; }
      const p = { x: snapHalf(w.x), y: snapHalf(w.y) };
      if (type === 'mouse') { this.moveTo(p); return; }
      if (this.touchPreview && this.touchPreview.x === p.x && this.touchPreview.y === p.y) { this.confirmTouch(); return; }
      this.touchPreview = p;
      this.refresh();
      return;
    }

    // idle / choose
    const hit = this.r.pick(st, w, (v) => own(v) && (isCombat(v) || (v.type === 'bridge' && !v.placed)));
    if (hit?.type === 'bridge') {
      if (this.canMoveBridge()) { this.bridgeMode = true; this.pending = null; }
      else this.toast(hit.placed ? 'Die Brücke liegt fest.' : 'Die Brücke kann nur zu Beginn des Zuges bewegt werden.');
    } else {
      this.pending = hit ? hit.id : null;
    }
    this.refresh();
  }

  // -------------------------------------------------------------------------
  // Zeichnen
  // -------------------------------------------------------------------------
  private animPos(id: string, now: number): Vec | null {
    const a = this.anims.get(id);
    if (!a) return null;
    const t = Math.min(1, (now - a.start) / 450);
    if (t >= 1) return null;
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    return { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e };
  }

  private loop() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      this.draw();
      const now = performance.now();
      const busy = [...this.anims.values()].some((a) => now - a.start < 450) || (this.shotAnim && now - this.shotAnim.start < 400);
      if (busy) this.raf = requestAnimationFrame(tick);
      else { this.anims.clear(); this.shotAnim = null; this.draw(); }
    };
    this.raf = requestAnimationFrame(tick);
  }

  private draw() {
    const st = this.s.state;
    if (!st) return;
    const now = performance.now();
    const ph = this.phase();
    const t = st.turn;
    const ov: Overlay = { anim: new Map(), shotProgress: new Map() };
    for (const id of this.anims.keys()) { const p = this.animPos(id, now); if (p) ov.anim!.set(id, p); }
    if (this.shotAnim) ov.shotProgress!.set(this.shotAnim.index, Math.min(1, (now - this.shotAnim.start) / 380));

    const me = this.s.mySlot;
    if (ph === 'idle' || ph === 'choose') {
      ov.highlight = st.vehicles.filter((v) => v.owner === me && isAlive(v) && (isCombat(v) || (v.type === 'bridge' && this.canMoveBridge()))).map((v) => v.id);
      ov.selected = this.pending;
    }
    let mover: Vehicle | null = null;
    let budget = 0;
    if (ph === 'move') {
      mover = this.vehicle(t.vehicleId);
      if (mover) budget = moveBudget(st, mover, t.mode!);
      ov.selected = t.vehicleId;
    } else if (ph === 'bridge') {
      mover = st.vehicles.find((v) => v.owner === me && v.type === 'bridge') ?? null;
      budget = BRIDGE_STEPS;
      ov.selected = mover?.id;
    } else if (ph === 'aim') {
      const v = this.vehicle(t.vehicleId);
      if (v && this.aim !== null) ov.aim = { from: v, angle: this.aim };
      if (v) ov.shotRange = { center: v, r: shotRange(v.type, st.map.width) };
      ov.selected = t.vehicleId;
    } else if (ph === 'wait' && t.vehicleId) {
      ov.selected = t.vehicleId;
    }
    if (mover) {
      ov.range = { center: mover, steps: budget, base: inOwnBase(st, mover) ? st.map.bases[mover.owner] : undefined };
      const target = this.touchPreview ?? this.hover;
      if (target) ov.preview = { from: mover, to: target, ok: checkMove(st, mover, target, budget) === null, shape: mover };
    }
    this.r.draw(st, ov);
  }

  // -------------------------------------------------------------------------
  // Meldungen und Overlays
  // -------------------------------------------------------------------------
  toast(text: string) {
    this.toastEl.textContent = text;
    this.toastEl.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { this.toastEl.style.opacity = '0'; }, 2200);
  }

  private showGameOver() {
    if (this.overlayEl) return;
    const st = this.state;
    const won = this.s.mySlot !== null && st.winner!.includes(this.s.mySlot);
    const names = st.players.filter((p) => st.winner!.includes(p.slot));
    const host = this.s instanceof HostSession ? this.s : null;
    this.overlayEl = h('div', { class: 'overlay' }, h('div', { class: 'card' },
      h('div', { class: 'winner', style: `color:${PEN_COLORS[names[0]?.slot ?? 0]}` }, won ? 'Gewonnen!' : 'Verloren!'),
      h('p', { style: 'font-size:22px' }, names.map((p) => p.name).join(' & ') + (names.length > 1 ? ' gewinnen.' : ' gewinnt.')),
      host && host.lobby.code ? h('button', { class: 'wide primary', onClick: () => host.backToLobby() }, 'Neue Runde (zurück zur Lobby)') : null,
      host && !host.lobby.code ? h('button', { class: 'wide primary', onClick: () => host.backToLobby() }, 'Nochmal spielen') : null,
      h('button', { class: 'wide', onClick: () => this.overlayEl?.remove() }, 'Karte ansehen'),
      h('button', { class: 'wide', onClick: this.onLeave }, 'Zum Hauptmenü'),
    ));
    this.root.append(this.overlayEl);
  }

  /** Zeigt, wer was gewürfelt hat. */
  private showDice(st: GameState) {
    const pips: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
    const die = (n: number, color: string, delay: number) => {
      const d = h('div', { class: 'die', style: `border-color:${color};animation-delay:${delay}ms` });
      for (let i = 0; i < 9; i++) d.append(h('span', { class: pips[n].includes(i) ? 'pip' : '', style: `background:${color}` }));
      return d;
    };
    const first = st.turn.player;
    const rows = st.startRolls.map((r, i) => {
      const p = playerOf(st, r.slot)!;
      const color = PEN_COLORS[r.slot];
      return h('div', { class: 'dicerow' + (r.slot === first ? ' first' : ''), style: `color:${color}` },
        h('span', { class: 'name' }, p.name),
        ...r.rolls.map((n, k) => die(n, color, (k * st.startRolls.length + i) * 250)));
    });
    const ov = h('div', { class: 'overlay' }, h('div', { class: 'card' },
      h('h2', {}, 'Wer fängt an?'),
      ...rows,
      st.startRolls.some((r) => r.rolls.length > 1) ? h('p', { class: 'hint' }, 'Bei Gleichstand wurde nochmal gewürfelt.') : null,
      h('p', { style: `font-size:24px;color:${PEN_COLORS[first]}` }, `${playerOf(st, first)!.name} fängt an!`),
      h('button', { class: 'wide primary', onClick: () => ov.remove() }, 'Los geht\'s!'),
    ));
    this.root.append(ov);
    if (playerOf(st, first)?.kind === 'bot' || first !== this.s.mySlot) window.setTimeout(() => ov.remove(), 6000);
  }

  private confirmLeave() {
    const ov = h('div', { class: 'overlay' }, h('div', { class: 'card' },
      h('h2', {}, 'Spiel verlassen?'),
      this.s.isHost && this.s.lobby?.code ? h('p', { class: 'hint' }, 'Du bist der Gastgeber. Wenn du gehst, endet das Spiel für alle.') : null,
      h('button', { class: 'wide primary', onClick: () => { ov.remove(); this.onLeave(); } }, 'Ja, zum Hauptmenü'),
      h('button', { class: 'wide', onClick: () => ov.remove() }, 'Weiterspielen'),
    ));
    this.root.append(ov);
  }
}

function fmt(n: number) { return String(n).replace('.', ','); }
