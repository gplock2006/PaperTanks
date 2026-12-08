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
| ▲ Panzer | 7 Kästchen | 5 Kästchen, dann Schuss (Reichweite ⅓ der Karte) | 2 Panzertreffer oder 4 Autotreffer |
| ▬ Auto | 9 Kästchen | 7 Kästchen, dann Schuss (Reichweite ⅙ der Karte) | 2 Panzertreffer oder 3 Autotreffer |
| ■ Brücke | 1,5 Kästchen | – | unzerstörbar |

- Pro Zug wird genau ein Fahrzeug bewegt. Die Brücke darf zu Beginn des Zuges zusätzlich bewegt
  werden, dann hat das Fahrzeug 1 Kästchen weniger.
- Der Bewegungsbereich ist ein Kreis (Luftlinie), halbe Kästchen sind erlaubt. Zurück in die Kaserne geht nicht.
- Liegt die Brücke auf dem Fluss, bleibt sie dort und alle dürfen darüber fahren.
- Wer anfängt, wird ausgewürfelt, danach geht es im Uhrzeigersinn weiter.
- In der Kaserne wird nicht gefahren: der erste Zug eines Fahrzeugs zählt ab der Kasernenmauer.
- Fahrzeuge in der Kaserne können nicht getroffen werden und auch nicht schießen.
- Berge halten Schüsse auf. Eigene Fahrzeuge (und die des Teampartners) kann man nicht treffen.
- Schießen: Zeiger per Scrollen (oder Drehstreifen am Handy) ausrichten, dann über das rote Feld wischen, um abzufeuern.
  Der Schuss fliegt immer bis zum Rand der festen Reichweite (blasser Kreis), außer er trifft vorher etwas.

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
- **Testseite** für jeden Pull Request → `https://gplock2006.github.io/PaperTanks/pr-preview/pr-<Nummer>/`
  (der Link steht als Kommentar im Pull Request; die echte Seite bleibt bis zum Mergen unverändert)
- **Web-Version** bei jedem Push auf `main` → GitHub Pages (Branch `gh-pages`)
- **Desktop-Apps** bei jedem Versions-Tag (z. B. `v0.1.0`) → Release mit `.exe`, `.dmg` und `.AppImage`

## Aufbau

- `src/game/rules.ts` – Karte, Regeln, Züge, Schüsse
- `src/game/bot.ts` – Computergegner
- `src/net.ts` – Lobby und Online-Verbindung
- `src/render.ts` – Zeichnung im Buntstift-/Kuli-Stil (rough.js)
- `src/game-view.ts` – Steuerung im Spiel (Tippen, Zoomen, Zielen, Wischen)
- `src/main.ts` – Menüs und Lobby
- `electron/` – Desktop-App
