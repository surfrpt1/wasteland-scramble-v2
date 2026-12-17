# WASTELAND SCRAMBLE

A post-apocalyptic 2D arena shooter built with Phaser 3 and Socket.io. Fast side-scrolling
combat with a grappling hook, scrap-built weapons, radiation zones, and real-time authoritative
multiplayer. Play it straight in your browser — no download needed.

## Play Online

**Play now:** <https://wasteland-scramble.onrender.com>

## Features

- **Grapple Hook Movement** - Zip and swing across ruined landscapes
- **Scrap Weapons** - Nail guns, acid sprayers, pipe rifles, and more
- **Radiation Zones & Storms** - Stand in green zones to build exposure; periodic rad storms
  raise exposure across the whole map. Exposure ramps damage and decays when you retreat
- **Wall Cling** - Stick to walls for ambushes, strategic positioning, and steadier aim
- **Combat-Tuned Movement** - Sliding unlocks an 800ms quickdraw window, shaves half the
  remaining time off an in-progress reload, and kicks up dust - dodge and re-engage in one move
- **Scrap Bench** - Earn scrap for every kill and spend it mid-match on faster reloads, larger
  magazines, or lighter legs (press `B` or tap the scrap readout)
- **Authoritative Multiplayer** - Host rounds with a kill limit and time limit, player names,
  live kill feed, and match rankings. Bullets, HP, radiation, pickups and respawns are all
  decided by the server
- **Practice vs Bots** - Hone your skills against 3 AI raiders before going online
- **Local FFA vs Bots** - Jump straight into an offline free-for-all against 5 AI raiders
- **Hit Feedback** - Hit markers, a confirmation chime on kills, and a stacked kill feed
- **Battlefield Juice** - Layered parallax ruins, muzzle flashes, bullet tracers, impact
  sparks, explosion shockwaves with camera shake, and rad storms full of drifting motes
- **Spawn Protection** - 1.5s of damage immunity after every respawn; respawns are validated
- **Pause Menu** - `ESC` freezes the action (offline) with resume / quit-to-menu options
- **Procedural Audio** - Every sound effect and the menu theme are synthesized on the fly with
  the Web Audio API (no audio files to download); press `M` to mute
- **Cross-Platform** - Desktop and mobile touch controls, right in the browser

## Controls

| Action          | Key          |
| --------------- | ------------ |
| Move            | WASD         |
| Aim & Shoot     | Mouse        |
| Reload          | R            |
| Grapple Hook    | Right-click  |
| Jump            | Space        |
| Slide           | Shift        |
| Wall Cling      | Q            |
| Scrap Bench     | B            |
| Switch Weapon   | 1-4          |
| Pause           | ESC          |
| Toggle Sound    | M            |

## Deployment (Render)

Wasteland Scramble runs as a **single Render web service** that serves the built game **and** the
Socket.io multiplayer backend on the same HTTPS origin — no CORS or port juggling. The config is
checked in as a Render Blueprint in `render.yaml`:

- **Build:** `npm ci --include=dev && npm run build` (Vite → `dist/`)
- **Start:** `node server.mjs`
- **Health check:** `/`
- **Plan:** free

### Deploying with the Blueprint

1. Push this repo to GitHub (`surfrpt1/wasteland-scramble-v2`).
2. In the [Render Dashboard](https://dashboard.render.com/), click **New → Blueprint**.
3. Connect the `surfrpt1/wasteland-scramble-v2` repository and click **Apply**.
4. Render creates the `wasteland-scramble` web service and deploys it automatically.

Your game is then live at <https://wasteland-scramble.onrender.com>. Open it, and the client
connects to the multiplayer server on that **same origin** automatically. The server reads
`process.env.PORT`, which Render sets, and binds to `0.0.0.0`.

> Render's free plan spins a service down after a period of inactivity, so the first visit after
> a quiet spell can take ~30–60 seconds to wake up. Subsequent requests are fast.

### How the client finds the server

Resolution order (see `src/net/serverAddr.js`):

1. **Explicit** URL passed via the registry (`serverAddr`).
2. **`VITE_SERVER_URL`** — set it only if the client and server are split across hosts
   (e.g. client on GitHub Pages + server on Render).
3. **Local dev** (Vite on a random port) → connects to `localhost:3001`.
4. **Deployed single service** → connects to the same origin that served the page.

For the recommended single-service setup you don't need to set anything.

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) v18+
- A modern web browser

### Setup

```bash
git clone https://github.com/surfrpt1/wasteland-scramble-v2.git
cd wasteland-scramble-v2
npm install
npm run dev
```

Open `http://localhost:8080` in your browser. To test multiplayer locally, also run the server:
`node server.mjs` (listens on `:3001`).

### Build

```bash
npm run build
```

Output goes to the `dist/` folder.

## Tech Stack

- **Engine**: Phaser 3
- **Language**: JavaScript (ES modules)
- **Backend**: Node.js + Socket.io (authoritative game server)
- **Audio**: Procedural Web Audio synthesis
- **Build**: Vite
- **License**: MIT

## Roadmap

- [x] Project setup
- [x] Player movement + grapple hook
- [x] Weapon system
- [x] First map (Junkyard)
- [x] Bot AI (practice mode)
- [x] Multiplayer (rooms, kill limit, time limit, rankings)
- [x] Local FFA vs bots, radiation exposure/rad storms, server-authoritative pickups
- [x] Procedural audio
- [ ] Mobile builds (APK + iOS)
- [ ] Additional maps and modes

## License

MIT License - see [LICENSE](LICENSE) for details.