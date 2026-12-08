# PaperTanks

Panzer auf Karopapier: ein Spiel aus der Kindheit, jetzt online mit Freunden.
Durch die Mitte des Blatts fließt ein Fluss, jeder Spieler hat in seiner Ecke eine Kaserne
mit Panzern ▲, Autos ▬ und einer Brücke ■. Wer zuletzt noch Fahrzeuge hat, gewinnt.

- 2 bis 4 Spieler online (Jeder gegen jeden oder 2 gegen 2) oder allein gegen Bots
- Lobby beitreten per Code oder Link
- Läuft im Browser (Handy, Tablet, PC) und als Desktop-App für Windows, macOS und Linux

## Regeln (Version 1)

| | Fahren | Fahren + Schießen | Lebenspunkte |
|---|---|---|---|
| ▲ Panzer | 5 Kästchen | 2 Kästchen, dann Schuss | 2 Panzertreffer oder 4 Autotreffer |
| ▬ Auto | 7 Kästchen | 5 Kästchen, dann Schuss | 1 Panzertreffer oder 2 Autotreffer |
| ■ Brücke | 1,5 Kästchen | – | unzerstörbar |

- Pro Zug wird genau ein Fahrzeug bewegt. Die Brücke darf zu Beginn des Zuges zusätzlich bewegt
  werden, dann hat das Fahrzeug 1 Kästchen weniger.
- Der Bewegungsbereich ist ein Kreis (Luftlinie), halbe Kästchen sind erlaubt. Zurück in die Kaserne geht nicht.
- Liegt die Brücke auf dem Fluss, bleibt sie dort und alle dürfen darüber fahren.
- Wer anfängt, wird ausgewürfelt, danach geht es im Uhrzeigersinn weiter.
- In der Kaserne wird nicht gefahren: der erste Zug eines Fahrzeugs zählt ab der Kasernenmauer.
- Fahrzeuge in der Kaserne können nicht getroffen werden und auch nicht schießen.
- Berge halten Schüsse auf. Eigene Fahrzeuge (und die des Teampartners) kann man nicht treffen.
- Schießen: Zeiger auf der Karte ausrichten, dann schnell über das rote Feld wischen.
  Je schneller gewischt wird, desto weiter fliegt der Schuss.

## Wie das Online-Spiel funktioniert

Es gibt keinen eigenen Server. Wer die Lobby erstellt, ist Gastgeber; die anderen verbinden sich
direkt mit ihm (WebRTC über den kostenlosen PeerJS-Vermittlungsdienst). Der Gastgeber prüft alle
Züge und lässt die Bots spielen. Verliert jemand die Verbindung, übernimmt ein Bot; mit demselben
Namen kann man wieder einsteigen.

## Entwickeln

```bash
npm install
npm run dev        # Spiel im Browser unter http://localhost:5173
npm test           # Regeln und Bots testen
npm run desktop    # Desktop-App starten
npm run dist       # Installationsdatei für das eigene Betriebssystem bauen
```

GitHub baut automatisch:
- **Web-Version** bei jedem Push auf `main` → GitHub Pages
- **Desktop-Apps** bei jedem Versions-Tag (z. B. `v0.1.0`) → Release mit `.exe`, `.dmg` und `.AppImage`

## Aufbau

- `src/game/rules.ts` – Karte, Regeln, Züge, Schüsse
- `src/game/bot.ts` – Computergegner
- `src/net.ts` – Lobby und Online-Verbindung
- `src/render.ts` – Zeichnung im Buntstift-/Kuli-Stil (rough.js)
- `src/game-view.ts` – Steuerung im Spiel (Tippen, Zoomen, Zielen, Wischen)
- `src/main.ts` – Menüs und Lobby
- `electron/` – Desktop-App
