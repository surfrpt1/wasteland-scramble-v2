# WASTELAND SCRAMBLE - Game Design Document

## Overview

**Wasteland Scramble** is a post-apocalyptic 2D multiplayer arena shooter. Players control scavengers fighting in ruined landscapes using makeshift weapons, grappling hooks, and environmental tactics.

**Genre**: 2D Side-Scrolling Arena Shooter
**Platforms**: Web (HTML5), Android (APK), iOS
**Players**: 1 human + up to 5 bots (local), 2-6 (online)
**Engine**: Phaser 3 (web prototype) → Godot 4 (mobile builds)

## Core Pillars

1. **Fast Movement** - Grapple hooks, wall clinging, and sliding create fluid, skill-based traversal
2. **Scrap Combat** - Makeshift weapons with unique personalities reward creative loadouts
3. **Environmental Danger** - Radiation zones and storms force constant repositioning
4. **Accessible Chaos** - Easy to pick up, hard to master

## What Makes This Different from Mini Militia

| Aspect | Mini Militia | Wasteland Scramble |
|--------|-------------|-------------------|
| Setting | Military/doodle theme | Post-apocalyptic wasteland |
| Movement | Jetpack | Grapple hook + wall cling + slide |
| Characters | Stickman soldiers | Scrappy scavengers with gear |
| Weapons | Military firearms | Scrap-built weapons (nail guns, acid sprayers) |
| Hazards | None | Radiation zones + rad storms |
| Progression | Rank-based | Mid-match scrap crafting |
| Art Style | Cartoon doodle | Gritty pixel art |

## Movement System

### Base Movement
- WASD for horizontal movement
- Space/W for jump (with 100ms coyote time + 140ms jump buffering)
- Movement speed: 280 px/s

### Grapple Hook (Right-Click)
- Fires a grappling line to surfaces within 500px range
- Pulls player toward grapple point at 1200 px/s
- 400ms cooldown between uses
- Enables vertical traversal without jetpack
- Can be released early by releasing right-click

### Wall Cling (Q Key)
- Press Q while against a wall in mid-air
- Player clings to wall for up to 2 seconds
- Gravity disabled during cling
- Press jump while clinging to leap off wall with a boosted wall-kick
- While clinging, weapon spread is cut to 45% - a perch for accurate shots
- Enables ambush tactics and strategic positioning

### Slide (Shift Key)
- Brief 350ms dash at 500 px/s
- Player becomes semi-transparent (phase visual) and kicks up dust
- Must be on ground to initiate
- **Quickdraw**: for 800ms after sliding, weapon spread is cut to 30%
- **Rushed reload**: sliding shaves 50% off the remaining time of an in-progress reload
- Useful for dodging and repositioning

## Weapon System

### Scrap Rifle (Default)
- Balanced damage (13), moderate fire rate (300ms)
- Low spread, 30 ammo
- The reliable workhorse

### Nail Gun
- Low damage (6), high fire rate (110ms)
- Wide spread, 60 ammo
- Spray and pray

### Pipe Bomb Launcher
- High damage (75), slow fire rate (1500ms)
- Explosive with 90px radius and falloff; you can hurt yourself with your own blast
- Only 5 ammo - make every shot count

### Acid Sprayer
- Very low damage (3), extreme fire rate (65ms)
- Very wide spread, 100 ammo
- Area denial weapon

## Mid-Match Scrap Bench

Every kill awards 1 scrap to the killer. Scrap is spent at the bench (press `B` or tap the
scrap readout) on upgrades that last until the match ends. Each upgrade has two levels at
3 scrap per level:

| Upgrade        | Effect per level                         |
| -------------- | ---------------------------------------- |
| Quick Hands    | Reload time -25%                         |
| Extended Mags  | Magazine capacity +50% (mags refill)     |
| Light Frame    | Move speed +8%                           |

Upgrades deliberately touch only client-side stats (ammo, reload, movement). Damage and HP
remain server-owned in online play, so crafting needs no protocol change and cannot desync
a match.

## Map: Junkyard

**Size**: 80x30 tiles (2560x960 pixels)

### Layout
- Ground level with scattered cover
- Mid-level platforms connected by grapple routes
- High perches for sniping
- Pipe structures for wall-cling spots
- Two radiation zones in lower areas

### Radiation Zones & Storms
- Green-tinted zones that build **exposure** while you stand in them (45 pts/sec)
- Exposure decays outside zones (25 pts/sec) and caps at 100
- Damage scales with exposure (50% at zero up to 100% at max, base 6 HP/sec)
- Every 30 seconds a 10-second **rad storm** hits the whole map at 2x exposure rate. Storms
  land at the end of each cycle (20s of calm first), so a match never opens inside one
- An on-screen exposure meter appears as soon as you are contaminated

### Pickups
- Health Packs: Restore 30 HP
- Weapon Pickups: Switch weapon and get full ammo
- Offline pickups respawn after 12-18s; online respawns (12s health / 18s weapon) are
  tracked and validated by the server so every client sees them disappear together
- Online uses a fixed, deterministic pickup layout (no random spawn differences)

### Respawn
- Dead players respawn after a 3-second delay
- Respawns are validated server-side: only from a map spawn point, once per death
- 1.5 seconds of spawn protection after each respawn

## Game Modes

### Practice vs Bots
- 1 human + 3 AI bots
- Learn mechanics at your own pace
- No pressure, pure practice

### Local FFA vs Bots
- 1 human + 5 AI bots in an offline free-for-all
- Full kill feed, hit markers, radiation and storms
- ESC opens a pause menu (resume / quit to menu)

### Online FFA (Server-authoritative)
- 2-6 players, kill limit (default 10) or time limit (5/10/15 min)
- Bullets, HP, radiation/rad storms, pickups and respawns decided by the server
- Highest kills at time-up wins

### Planned Modes
- Team Scrap (3v3 team deathmatch)
- Zone Control (capture and hold radiation-free zones)
- Last Survivor (shrinking radiation zone, battle royale style)

## Bot AI

Bots use simple but effective AI:
1. **Targeting**: Pick the nearest living player (human or bot), not just player 1
2. **Combat**: Shoot when within 400px range
3. **Evasion**: Back away when too close
4. **Pickups**: Seek the nearest health pack when below 40 HP
5. **Grapple**: Occasionally grapple toward high ground
6. **Difficulty**: Randomized reaction times and accuracy

## Progression (Planned)

The in-match scrap bench above is implemented. The following meta progression is still planned:

- **Scrap Currency**: Earned from kills and match performance
- **Character Customization**: Different scavenger outfits and accessories
- **Weapon Skins**: Cosmetic weapon appearances
- **Titles**: Achievement-based player titles
- **No Pay-to-Win**: All gameplay-affecting items earnable through play

## Art Style

- **Pixel Art**: 16x16 to 32x32 tile size
- **Color Palette**: Desert tones (browns, oranges, dark greens)
- **Radiation**: Bright green accents for danger zones
- **UI**: Dark panels with amber/cream text (wasteland terminal aesthetic)

## Sound Design (Planned)

- **Music**: Ambient desert tracks, intensity increases in combat
- **Weapons**: Distinct scrap-metal sounds per weapon
- **Environment**: Wind, radiation hum, metal creaking
- **UI**: Click/clunk sounds for menu navigation

## Technical Architecture

```
Web Build:     Phaser 3 → Vite → HTML5 Canvas → GitHub Pages
Android Build: Godot 4  → Android Export → APK → GitHub Releases
iOS Build:     Godot 4  → iOS Export → TestFlight → App Store
```

### Networking (Planned)
- **Web**: WebSocket with Node.js server
- **Mobile**: Godot's built-in high-level multiplayer API
- **Peer-to-peer**: For LAN play
- **Dedicated server**: For online play (future)

## Monetization (Future)

- **Free to Play**: Core game always free
- **Cosmetic Shop**: Character skins, weapon skins, emotes
- **Battle Pass**: Seasonal content with free and premium tracks
- **No Lootboxes**: Direct purchase only
