import Peer, { type DataConnection } from 'peerjs';
import type { Action, GameMode, GameState } from './game/types';
import { applyAction, createGame, slotsFor } from './game/rules';
import { planBotTurn } from './game/bot';

// Online-Spiel ohne eigenen Server: Wer die Lobby erstellt, ist der "Gastgeber".
// Die anderen verbinden sich direkt mit ihm (WebRTC über PeerJS, kostenlos).
// Der Gastgeber prüft alle Züge mit denselben Regeln und schickt den neuen Spielstand an alle.

const PREFIX = 'papertanks-v1-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface LobbyMember { id: string; name: string; kind: 'human' | 'bot'; connected: boolean }
export interface Lobby { code: string; members: LobbyMember[]; mode: GameMode; started: boolean }

type ToHost = { t: 'hello'; name: string } | { t: 'action'; action: Action };
type ToClient =
  | { t: 'lobby'; lobby: Lobby; you: string }
  | { t: 'state'; state: GameState; you: number | null }
  | { t: 'error'; msg: string }
  | { t: 'kicked'; msg: string };

export interface Session {
  readonly isHost: boolean;
  lobby: Lobby | null;
  state: GameState | null;
  mySlot: number | null;
  myId: string;
  onChange: (() => void) | null;
  onError: ((msg: string) => void) | null;
  onClosed: ((msg: string) => void) | null;
  act(action: Action): string | null;
  close(): void;
}

export function makeCode(len = 5) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}

export function normalizeCode(c: string) {
  return c.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// Standard: kostenloser öffentlicher PeerJS-Vermittlungsdienst. Für Tests kann ein eigener Dienst gesetzt werden.
const PEER_OPTS: any = import.meta.env.VITE_PEER_HOST
  ? { host: import.meta.env.VITE_PEER_HOST, port: Number(import.meta.env.VITE_PEER_PORT || 9000), path: import.meta.env.VITE_PEER_PATH || '/', secure: false }
  : {};

// Weiterleitungs-Server (TURN) von Cloudflare, damit Online-Spiele auch in strengen Netzen
// (Schul-WLAN, Mobilfunk) klappen. Die Zugangsdaten holt ein kleiner Cloudflare-Worker,
// damit der geheime Schlüssel nicht im Spiel steht. Klappt der Abruf nicht, gelten die PeerJS-Standardserver.
const ICE_URL: string = import.meta.env.VITE_ICE_URL ?? 'https://papertanks-turn.g-plock2006.workers.dev/';
let iceServers: RTCIceServer[] | null = null;
let iceTime = 0;
let icePromise: Promise<void> | null = null;

/** Zugangsdaten für den Weiterleitungs-Server laden (höchstens 5 Sekunden warten). */
export function prepareNetwork(): Promise<void> {
  if (!ICE_URL || (iceServers && Date.now() - iceTime < 3600_000)) return Promise.resolve();
  if (!icePromise) {
    icePromise = (async () => {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 5000);
        const res = await fetch(ICE_URL, { signal: ctl.signal });
        clearTimeout(t);
        if (!res.ok) { iceError = 'HTTP ' + res.status; }
        else {
          const data = await res.json();
          if (Array.isArray(data?.iceServers) && data.iceServers.length) { iceServers = data.iceServers; iceTime = Date.now(); iceError = ''; }
          else iceError = 'leer';
        }
      } catch (e: any) { iceError = e?.name === 'AbortError' ? 'Zeitüberschreitung' : 'nicht erreichbar'; /* dann eben ohne Weiterleitung */ }
      icePromise = null;
    })();
  }
  return icePromise;
}

let iceError = '';
/** Kurzinfo für Fehlermeldungen: ist der Weiterleitungs-Server aktiv? */
export function relayInfo() {
  return iceServers ? `Weiterleitung aktiv (${iceServers.length})` : `Weiterleitung aus${iceError ? ': ' + iceError : ''}`;
}

function peerOpts() {
  return iceServers ? { ...PEER_OPTS, config: { iceServers } } : PEER_OPTS;
}

const BOT_NAMES = ['Bot Alpha', 'Bot Bravo', 'Bot Charlie'];

// ---------------------------------------------------------------------------
// Gastgeber (auch für Einzelspieler ohne Netzwerk)
// ---------------------------------------------------------------------------
export class HostSession implements Session {
  readonly isHost = true;
  lobby: Lobby;
  state: GameState | null = null;
  mySlot: number | null = null;
  myId = 'host';
  onChange: (() => void) | null = null;
  onError: ((msg: string) => void) | null = null;
  onClosed: ((msg: string) => void) | null = null;
  private peer: Peer | null = null;
  private conns = new Map<string, DataConnection>();
  private slotOf = new Map<string, number>();
  private botTimer: number | null = null;
  private botBusy = false;

  constructor(name: string, online: boolean, onReady?: (err?: string) => void) {
    this.lobby = { code: online ? makeCode() : '', members: [{ id: 'host', name, kind: 'human', connected: true }], mode: 'ffa', started: false };
    if (online) this.openPeer(onReady ?? (() => {}), 0);
    else onReady?.();
  }

  private openPeer(onReady: (err?: string) => void, attempt: number) {
    const peer = new Peer(PREFIX + this.lobby.code, { ...peerOpts(), debug: 0 });
    this.peer = peer;
    peer.on('open', () => onReady());
    peer.on('error', (err: any) => {
      if (err?.type === 'unavailable-id' && attempt < 5) {
        peer.destroy();
        this.lobby.code = makeCode();
        this.openPeer(onReady, attempt + 1);
      } else if (!this.lobby.started && attempt >= 0 && !peer.open) {
        onReady('Verbindung zum Lobby-Dienst fehlgeschlagen. Bitte Internet prüfen.');
      } else {
        this.onError?.('Netzwerkfehler: ' + (err?.type ?? err));
      }
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch { /* egal */ } });
    peer.on('connection', (conn) => this.accept(conn));
  }

  private accept(conn: DataConnection) {
    conn.on('data', (raw) => this.receive(conn, raw as ToHost));
    conn.on('close', () => this.dropped(conn.peer));
    conn.on('error', () => this.dropped(conn.peer));
  }

  private receive(conn: DataConnection, msg: ToHost) {
    if (msg.t === 'hello') {
      const name = String(msg.name || 'Spieler').slice(0, 16);
      if (this.lobby.started) {
        // Wiedereinstieg: Spieler mit gleichem Namen, der die Verbindung verloren hat
        const old = this.lobby.members.find((m) => m.kind === 'human' && !m.connected && m.name === name);
        if (!old) { send(conn, { t: 'kicked', msg: 'Das Spiel läuft schon.' }); return; }
        this.conns.delete(old.id);
        const slot = this.slotOf.get(old.id)!;
        this.slotOf.delete(old.id);
        old.id = conn.peer;
        old.connected = true;
        this.slotOf.set(conn.peer, slot);
        this.conns.set(conn.peer, conn);
        if (this.state) {
          const p = this.state.players.find((x) => x.slot === slot);
          if (p) { p.kind = 'human'; this.state.log.push(`${name} ist wieder da.`); }
        }
        this.broadcast();
        return;
      }
      if (this.lobby.members.length >= 4) { send(conn, { t: 'kicked', msg: 'Die Lobby ist voll (4 Spieler).' }); return; }
      this.conns.set(conn.peer, conn);
      this.lobby.members.push({ id: conn.peer, name: uniqueName(name, this.lobby.members), kind: 'human', connected: true });
      this.broadcast();
    } else if (msg.t === 'action') {
      const slot = this.slotOf.get(conn.peer);
      if (slot === undefined || !this.state) return;
      const err = this.apply(slot, msg.action);
      if (err) send(conn, { t: 'error', msg: err });
    }
  }

  private dropped(id: string) {
    if (!this.conns.has(id)) return;
    this.conns.delete(id);
    const m = this.lobby.members.find((x) => x.id === id);
    if (!m) return;
    if (!this.lobby.started) {
      this.lobby.members = this.lobby.members.filter((x) => x.id !== id);
    } else {
      m.connected = false;
      const slot = this.slotOf.get(id);
      const p = this.state?.players.find((x) => x.slot === slot);
      if (p && this.state) { p.kind = 'bot'; this.state.log.push(`${m.name} hat die Verbindung verloren, ein Bot übernimmt.`); }
    }
    this.broadcast();
  }

  addBot() {
    if (this.lobby.members.length >= 4 || this.lobby.started) return;
    const used = new Set(this.lobby.members.map((m) => m.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) ?? 'Bot';
    this.lobby.members.push({ id: 'bot-' + Math.random().toString(36).slice(2, 8), name, kind: 'bot', connected: true });
    this.broadcast();
  }

  removeMember(id: string) {
    if (id === 'host' || this.lobby.started) return;
    const conn = this.conns.get(id);
    if (conn) { send(conn, { t: 'kicked', msg: 'Du wurdest aus der Lobby entfernt.' }); this.conns.delete(id); setTimeout(() => conn.close(), 300); }
    this.lobby.members = this.lobby.members.filter((m) => m.id !== id);
    this.broadcast();
  }

  setMode(mode: GameMode) { this.lobby.mode = mode; this.broadcast(); }

  start(): string | null {
    const n = this.lobby.members.length;
    if (n < 2) return 'Es braucht mindestens 2 Spieler. Füge einen Bot hinzu oder lade Freunde ein.';
    const slots = slotsFor(n);
    this.lobby.members.forEach((m, i) => this.slotOf.set(m.id, slots[i]));
    this.mySlot = this.slotOf.get('host') ?? null;
    this.state = createGame(
      this.lobby.members.map((m, i) => ({ slot: slots[i], name: m.name, kind: m.kind })),
      this.lobby.mode, Math.floor(Math.random() * 1e9),
    );
    this.lobby.started = true;
    this.broadcast();
    return null;
  }

  /** Nach Spielende alle zurück in die Lobby holen (gleicher Code). */
  backToLobby() {
    if (this.botTimer !== null) clearTimeout(this.botTimer);
    this.botTimer = null;
    this.state = null;
    this.lobby.started = false;
    this.lobby.members = this.lobby.members.filter((m) => m.kind === 'bot' || m.connected);
    this.slotOf.clear();
    this.mySlot = null;
    this.broadcast();
  }

  act(action: Action): string | null {
    if (this.mySlot === null) return 'Du spielst nicht mit.';
    return this.apply(this.mySlot, action);
  }

  private apply(slot: number, action: Action): string | null {
    if (!this.state) return 'Kein Spiel.';
    const r = applyAction(this.state, slot, action);
    if (!r.ok) return r.error;
    this.state = r.state;
    this.broadcast();
    return null;
  }

  private broadcast() {
    for (const [id, conn] of this.conns) {
      if (this.state) send(conn, { t: 'state', state: this.state, you: this.slotOf.get(id) ?? null });
      else send(conn, { t: 'lobby', lobby: this.lobby, you: id });
    }
    this.onChange?.();
    this.scheduleBot();
  }

  private scheduleBot() {
    const s = this.state;
    if (!s || s.winner || this.botBusy || this.botTimer !== null) return;
    const p = s.players.find((x) => x.slot === s.turn.player);
    if (!p || p.kind !== 'bot') return;
    // beim ersten Zug kurz warten, damit alle das Würfeln sehen
    const first = s.turnNumber === 1 && s.moves.length === 0 && s.shots.length === 0;
    this.botTimer = window.setTimeout(() => this.runBot(), first ? 3500 : 900);
  }

  private runBot() {
    this.botTimer = null;
    const s = this.state;
    if (!s || s.winner) return;
    const slot = s.turn.player;
    const actions = planBotTurn(s);
    this.botBusy = true;
    let i = 0;
    const step = () => {
      if (!this.state || this.state.turn.player !== slot || i >= actions.length) {
        this.botBusy = false;
        // Falls der Bot nichts Gültiges gefunden hat: Zug beenden
        if (this.state && !this.state.winner && this.state.turn.player === slot) {
          const r = applyAction(this.state, slot, { type: 'endTurn' });
          if (r.ok) this.state = r.state;
        }
        this.broadcast();
        return;
      }
      const a = actions[i++];
      const r = applyAction(this.state, slot, a);
      if (r.ok) this.state = r.state;
      this.broadcastNoBot();
      window.setTimeout(step, a.type === 'select' ? 350 : 650);
    };
    step();
  }

  private broadcastNoBot() {
    const busy = this.botBusy;
    this.botBusy = true;
    this.broadcast();
    this.botBusy = busy;
  }

  close() {
    if (this.botTimer !== null) clearTimeout(this.botTimer);
    this.botTimer = null;
    this.state = null;
    for (const c of this.conns.values()) c.close();
    this.conns.clear();
    this.peer?.destroy();
  }
}

// ---------------------------------------------------------------------------
// Mitspieler, der einer Lobby beitritt
// ---------------------------------------------------------------------------
export class ClientSession implements Session {
  readonly isHost = false;
  lobby: Lobby | null = null;
  state: GameState | null = null;
  mySlot: number | null = null;
  myId = '';
  onChange: (() => void) | null = null;
  onError: ((msg: string) => void) | null = null;
  onClosed: ((msg: string) => void) | null = null;
  private peer: Peer;
  private conn: DataConnection | null = null;
  private closed = false;

  constructor(code: string, name: string, onReady: (err?: string) => void) {
    const peer = new Peer({ ...peerOpts(), debug: 0 });
    this.peer = peer;
    let ready = false;
    const timeout = window.setTimeout(() => {
      if (ready) return;
      ready = true;
      const pc: RTCPeerConnection | undefined = (this.conn as any)?.peerConnection;
      const tech = `Technik: Lobby-Dienst ${peer.open ? 'ok' : 'nicht erreicht'}, ${relayInfo()}, Verbindung ${pc ? pc.iceConnectionState : 'nicht gestartet'}`;
      onReady('Keine Antwort von der Lobby. Stimmt der Code? Manche Netze (z. B. Schul-WLAN) blockieren Online-Spiele. (' + tech + ')');
      this.close();
    }, 15000);
    peer.on('open', (id) => {
      this.myId = id;
      const conn = peer.connect(PREFIX + code, { reliable: true });
      this.conn = conn;
      conn.on('open', () => {
        send(conn, { t: 'hello', name });
        if (!ready) { ready = true; clearTimeout(timeout); onReady(); }
      });
      conn.on('data', (raw) => this.receive(raw as ToClient));
      conn.on('close', () => { if (!this.closed) this.onClosed?.('Die Verbindung zum Gastgeber ist abgebrochen.'); });
    });
    peer.on('error', (err: any) => {
      const msg = err?.type === 'peer-unavailable' ? 'Lobby nicht gefunden. Stimmt der Code?' : 'Verbindungsfehler: ' + (err?.type ?? err);
      if (!ready) { ready = true; clearTimeout(timeout); onReady(msg); this.close(); } else this.onError?.(msg);
    });
  }

  private receive(msg: ToClient) {
    if (msg.t === 'lobby') { this.state = null; this.mySlot = null; this.lobby = msg.lobby; this.myId = msg.you; this.onChange?.(); }
    else if (msg.t === 'state') { this.state = msg.state; this.mySlot = msg.you; this.onChange?.(); }
    else if (msg.t === 'error') this.onError?.(msg.msg);
    else if (msg.t === 'kicked') { this.closed = true; this.onClosed?.(msg.msg); this.close(); }
  }

  act(action: Action): string | null {
    if (!this.state || this.mySlot === null) return 'Kein Spiel.';
    // Erst lokal prüfen, damit Fehler sofort angezeigt werden
    const r = applyAction(this.state, this.mySlot, action);
    if (!r.ok) return r.error;
    this.state = r.state; // sofort anzeigen, der Gastgeber schickt gleich den echten Stand
    if (this.conn) send(this.conn, { t: 'action', action });
    this.onChange?.();
    return null;
  }

  close() {
    this.closed = true;
    this.conn?.close();
    this.peer.destroy();
  }
}

function send(conn: DataConnection, msg: ToClient | ToHost) {
  try { if (conn.open) conn.send(msg); } catch { /* Verbindung weg */ }
}

function uniqueName(name: string, members: LobbyMember[]) {
  let n = name, i = 2;
  while (members.some((m) => m.name === n)) n = `${name} ${i++}`;
  return n;
}
