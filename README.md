# Kart Racer — 4-Player Arcade Kart Racer

A 4-player browser arcade kart racer built with **Three.js (`r187`)**, **TypeScript**, **Vite**, **procedural Web Audio**, and serverless **Trystero WebRTC P2P** multiplayer.

## Features

- **Strict Pure-TypeScript 60 Hz Simulation (`src/sim/`):** Deterministic arcade kart physics, 3-tier hop/drift mini-turbos, boost pads, energy charge pads, wall/kart bump physics, 6-checkpoint 3-lap race state, and smart AI bots filling empty seats up to 4 racers.
- **4-Character Skill Roster (`src/config/skills.ts`):**
  - **Apex — Turbo Dash (`8s` CD):** `1.6s` high-speed surge that ignores off-road slowdown and bumps rivals harder.
  - **Nova — Homing Orb (`10s` CD):** Spline-seeking orb targeting the racer ahead, causing a `1.2s` spin-out on hit.
  - **Vex — Shock Mine (`8s` CD):** Drops a `15s` hazard behind (max 2 active) that knocks back and spins out rivals.
  - **Aegis — Pulse Shield (`10s` CD):** `3.0s` translucent shield blocking 1 incoming hit and unleashing a `10m` radial knockback pulse on cast and on block.
- **Serverless 4-Player P2P Multiplayer (`src/net/`):** Host-authoritative WebRTC rooms via Trystero (`maxUsers: 4`), shareable `?room=...` invite links, 20 Hz pose sync with ~90 ms interpolation and `>8 m` snap recovery, plus automatic AI bot handoff on disconnect.
- **Procedural Web Audio (`src/audio/`):** Zero external audio files — speed-reactive engine synth, drift tire screech, tier chimes, skill SFX, countdown/lap cues, mute (`M`), and volume controls.
- **Lightweight 3D Rendering (`src/render/`):** Capped `1.5x` pixel ratio, single `1024x1024` shadow-casting directional light + hemisphere fill, `InstancedMesh` trackside scenery, pooled particles, and Reduced Motion toggle.

## Controls

| Action | Keyboard | Gamepad |
| :--- | :--- | :--- |
| Drive / Brake | `W` `S` / `↑` `↓` | `RT` / `LT` (`A` / `B`) |
| Steer | `A` `D` / `←` `→` | Left Stick |
| Hop & Drift | `Space` | `RB` |
| Active Skill | `Shift` / `E` | `X` / `Y` / `LB` |
| Reset Race | `R` | — |
| Mute Audio | `M` | — |
| Debug HUD | `F1` | — |

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173/` (and open a second browser tab with the `?room=...` invite link to test P2P multiplayer locally).

## Cloudflare Pages Deployment

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Node version:** `22.17.1` (configured via `.nvmrc`)

See [DEPLOY.md](./DEPLOY.md) for step-by-step Cloudflare Pages Direct Upload and GitHub auto-deploy instructions.
