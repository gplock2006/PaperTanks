import '@fontsource/patrick-hand';
import './style.css';
import { ClientSession, HostSession, normalizeCode, prepareNetwork, relayInfo, type Session } from './net';
import { GameView } from './game-view';
import { h } from './dom';
import { PEN_COLORS } from './render';
import { SIDE_OF_SLOT, slotsFor } from './game/rules';

const app = document.getElementById('app')!;
const PUBLIC_URL: string = import.meta.env.VITE_PUBLIC_URL || (location.protocol.startsWith('http') ? location.origin + location.pathname : '');

let session: Session | null = null;
let view: GameView | null = null;

function screen(...kids: (Node | null)[]) {
  app.replaceChildren(h('div', { class: 'screen paper' }, h('div', { class: 'card' }, ...kids.filter((k): k is Node => k !== null))));
}

function getName() { return localStorage.getItem('pt-name') || ''; }
function setName(n: string) { localStorage.setItem('pt-name', n); }

function leave() {
  view?.destroy();
  view = null;
  session?.close();
  session = null;
  history.replaceState(null, '', location.pathname);
  menu();
}

// ---------------------------------------------------------------------------
// Hauptmenü
// ---------------------------------------------------------------------------
function menu(error = '') {
  const params = new URLSearchParams(location.search);
  const linkCode = normalizeCode(params.get('lobby') || '');
  const name = h('input', { type: 'text', maxLength: 16, placeholder: 'Dein Name', value: getName() });
  const code = h('input', { type: 'text', class: 'code', maxLength: 6, placeholder: 'CODE', value: linkCode });
  const err = h('div', { class: 'error' }, error);
  const needName = () => {
    const n = name.value.trim();
    if (!n) { err.textContent = 'Bitte gib zuerst deinen Namen ein.'; name.focus(); return null; }
    setName(n);
    return n;
  };

  screen(
    h('h1', {}, 'Paper', h('span', { class: 'tri' }, '▲'), 'Tanks'),
    h('p', { class: 'sub' }, 'Panzer auf Karopapier'),
    h('label', {}, 'Dein Name'),
    name,
    linkCode
      ? h('div', {},
        h('p', { class: 'hint' }, 'Du wurdest in eine Lobby eingeladen:'),
        code,
        h('button', { class: 'wide primary', onClick: () => { const n = needName(); if (n) join(n, code.value, err); } }, 'Lobby beitreten'),
        h('button', { class: 'wide link', onClick: () => { history.replaceState(null, '', location.pathname); menu(); } }, 'Nein, zum Hauptmenü'))
      : h('div', {},
        h('button', { class: 'wide primary', onClick: () => { const n = needName(); if (n) single(n); } }, 'Gegen Bots spielen'),
        h('button', { class: 'wide', onClick: () => { const n = needName(); if (n) host(n, err); } }, 'Online-Lobby erstellen'),
        h('div', { class: 'divider' }, '— oder mit Code beitreten —'),
        h('div', { class: 'row' }, code, h('button', { style: 'flex:0 0 auto', onClick: () => { const n = needName(); if (n) join(n, code.value, err); } }, 'Beitreten')),
        h('button', { class: 'wide link', onClick: rules }, 'Spielregeln')),
    err,
    h('p', { class: 'legal' }, h('a', { href: './datenschutz.html' }, 'Datenschutz')),
  );
  if (!name.value) name.focus();
}

// ---------------------------------------------------------------------------
// Spielregeln
// ---------------------------------------------------------------------------
function rules() {
  screen(
    h('h2', {}, 'Spielregeln'),
    h('div', { class: 'rules' },
      h('p', {}, 'Durch die Mitte des Blatts fließt ein Fluss. Jeder Spieler hat in seiner Ecke eine Kaserne mit 3 Panzern ▲, 3 Autos ▬ und einer Brücke ■. Hinter Bergen kann man sich verstecken: Schüsse gehen nicht durch Berge.'),
      h('h3', {}, 'Ziel'),
      h('p', {}, 'Zerstöre alle Panzer und Autos der Gegner. Brücken können nicht kaputt gehen.'),
      h('h3', {}, 'Ein Zug'),
      h('p', {}, 'Wer anfängt, wird ausgewürfelt. Danach geht es im Uhrzeigersinn weiter.'),
      h('p', {}, 'Pro Zug bewegst du genau ein Fahrzeug. Du fährst in einem Kreis um dein Fahrzeug, also in jede Richtung gleich weit, auch auf halbe Kästchen. In der Kaserne wird nicht gefahren: Beim ersten Zug zählst du ab der Kasernenmauer. Wer die Kaserne verlassen hat, kann nicht mehr zurück.'),
      h('p', {}, '▲ Panzer: 7 Kästchen fahren, oder 5 Kästchen und dann schießen. Schussweite: ein Drittel der Karte.'),
      h('p', {}, '▬ Auto: 9 Kästchen fahren, oder 7 Kästchen und dann schießen. Macht halb so viel Schaden wie ein Panzer und schießt halb so weit.'),
      h('p', {}, '■ Brücke: 5 Kästchen. Sie wird zu Beginn des Zuges zusätzlich bewegt, dann hat dein Fahrzeug 2,5 Kästchen weniger. Fährst du sie auf den Fluss, liegt sie fest und alle dürfen darüber fahren.'),
      h('h3', {}, 'Treffer'),
      h('p', {}, 'Ein Panzer hält 2 Panzertreffer oder 4 Autotreffer aus. Ein Auto hält 2 Panzertreffer oder 3 Autotreffer aus. Eigene Fahrzeuge (und im Team die deines Partners) kannst du nicht treffen. In der Kaserne ist jedes Fahrzeug sicher, kann von dort aber auch nicht schießen.'),
      h('h3', {}, 'Schießen'),
      h('p', {}, 'Dreh den Zeiger durch Scrollen (Mausrad oder zwei Finger auf dem Trackpad) oder indem du auf dem Drehstreifen nach links oder rechts ziehst. Dann drückst du auf den roten Knopf „FEUER!“. Der Schuss fliegt immer bis zum Rand des blassen roten Kreises, außer er trifft vorher etwas.'),
      h('h3', {}, 'Steuerung'),
      h('p', {}, 'Karte verschieben: mit einem Finger ziehen (oder Maus). Zoomen: zwei Finger, Mausrad oder die + / − Knöpfe.'),
    ),
    h('button', { class: 'wide', onClick: () => menu() }, 'Zurück'),
  );
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------
function single(name: string) {
  const s = new HostSession(name, false);
  s.addBot();
  session = s;
  wire(s);
  lobbyScreen();
}

function host(name: string, err: HTMLElement) {
  err.textContent = 'Lobby wird erstellt …';
  void prepareNetwork().then(() => hostNow(name, err));
}

function hostNow(name: string, err: HTMLElement) {
  const s = new HostSession(name, true, (e) => {
    if (e) { err.textContent = e; s.close(); session = null; return; }
    lobbyScreen();
  });
  session = s;
  wire(s);
}

function join(name: string, rawCode: string, err: HTMLElement) {
  const code = normalizeCode(rawCode);
  if (code.length < 4) { err.textContent = 'Bitte gib den Lobby-Code ein.'; return; }
  err.textContent = 'Verbinde …';
  void prepareNetwork().then(() => joinNow(name, code, err));
}

function joinNow(name: string, code: string, err: HTMLElement) {
  const s = new ClientSession(code, name, (e) => {
    if (e) { err.textContent = e; session = null; return; }
    lobbyScreen();
  });
  session = s;
  wire(s);
}

function wire(s: Session) {
  s.onChange = () => {
    if (session !== s) return;
    if (s.state) {
      if (!view) { view = new GameView(app, s, leave); }
      view.update();
    } else if (s.lobby) {
      if (view) { view.destroy(); view = null; }
      lobbyScreen();
    }
  };
  s.onError = (m) => { if (view) view.toast(m); };
  s.onClosed = (m) => { view?.destroy(); view = null; session = null; history.replaceState(null, '', location.pathname); menu(m); };
}

function lobbyScreen() {
  const s = session;
  if (!s || s.state) return;
  const lobby = s.lobby;
  if (!lobby) { screen(h('h2', {}, 'Verbinde …'), h('button', { class: 'wide', onClick: leave }, 'Abbrechen')); return; }
  const isHost = s instanceof HostSession;
  const online = !!lobby.code;
  const link = PUBLIC_URL ? `${PUBLIC_URL}?lobby=${lobby.code}` : '';
  const n = lobby.members.length;
  const slots = slotsFor(n);
  const err = h('div', { class: 'error' });

  const members = h('ul', { class: 'members' }, ...lobby.members.map((m, i) => {
    const slot = slots[i];
    const color = PEN_COLORS[slot] ?? '#333';
    const teamTag = lobby.mode === 'teams' && n === 4 ? (SIDE_OF_SLOT[slot] === 0 ? 'Team oben' : 'Team unten') : '';
    return h('li', { style: `color:${color}` },
      h('span', { class: 'dot', style: `background:${color}55` }),
      h('span', { class: 'name' }, m.name, m.id === s.myId ? ' (du)' : ''),
      h('span', { class: 'tag' }, [m.kind === 'bot' ? 'Bot' : '', teamTag].filter(Boolean).join(' · ')),
      isHost && m.id !== 'host' ? h('button', { class: 'small', onClick: () => (s as HostSession).removeMember(m.id) }, '✕') : null,
    );
  }));

  const modeBtns = h('div', { class: 'modes' },
    h('button', { class: lobby.mode === 'ffa' ? 'on' : '', disabled: !isHost, onClick: () => (s as HostSession).setMode('ffa') }, 'Jeder gegen jeden'),
    h('button', { class: lobby.mode === 'teams' ? 'on' : '', disabled: !isHost, onClick: () => (s as HostSession).setMode('teams') }, '2 gegen 2'),
  );

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: 'PaperTanks', text: `Spiel mit mir PaperTanks! Code: ${lobby.code}`, url: link || undefined });
      else { await navigator.clipboard.writeText(link || lobby.code); err.textContent = 'Kopiert!'; }
    } catch { /* abgebrochen */ }
  };

  screen(
    h('h2', {}, online ? 'Online-Lobby' : 'Gegen Bots'),
    online ? h('div', {},
      h('div', { class: 'hint' }, 'Lobby-Code:'),
      h('div', { class: 'codebox' }, lobby.code),
      h('div', { class: 'row' },
        link ? h('button', { onClick: async () => { await navigator.clipboard?.writeText(link); err.textContent = 'Link kopiert!'; } }, 'Link kopieren') : null,
        h('button', { onClick: share }, 'Teilen'),
      ),
      h('div', { class: 'hint', style: 'font-size:14px;opacity:.5;text-align:center' }, relayInfo())) : null,
    h('label', {}, `Spieler (${n}/4)`),
    members,
    isHost && n < 4 ? h('button', { class: 'wide', onClick: () => (s as HostSession).addBot() }, '+ Bot hinzufügen') : null,
    n >= 3 ? h('div', {},
      h('label', {}, 'Spielmodus'),
      modeBtns,
      lobby.mode === 'teams' && n !== 4 ? h('div', { class: 'hint' }, '2 gegen 2 geht nur mit 4 Spielern, sonst spielt jeder gegen jeden.') : null,
    ) : null,
    isHost
      ? h('button', { class: 'wide primary', disabled: n < 2, onClick: () => { const e = (s as HostSession).start(); if (e) err.textContent = e; } }, 'Spiel starten')
      : h('p', { class: 'hint' }, 'Warte, bis der Gastgeber das Spiel startet …'),
    h('button', { class: 'wide link', onClick: leave }, 'Lobby verlassen'),
    err,
  );
}

window.addEventListener('beforeunload', () => session?.close());
menu();
