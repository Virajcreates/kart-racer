# TURBO KART ARENA — Arcade Grand Prix

[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-r187-000000?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Blender](https://img.shields.io/badge/Blender-5.3_Assets-F5792A?style=for-the-badge&logo=blender&logoColor=white)](https://www.blender.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-fbbf24?style=for-the-badge)](./LICENSE)

A fast, 4-player browser arcade kart racer built with **Three.js (`r187`)**, **TypeScript**, **Blender 5.3** custom low-poly GLB assets, **procedural Web Audio**, and serverless **Trystero WebRTC P2P** multiplayer.

![Blender Karts Preview](tools/blender/out/karts_preview.png)

## Circuits

| Circuit | Theme | Highlights |
| :--- | :--- | :--- |
| **Sunset Circuit** | Coastal Grandstand Dusk | Sweeping turns, grandstands, pine-lined off-road grass, twin-boost straight |
| **Orbital Tube** | Zero-Gravity Space Loop | 3D figure-8 suspended tube, animated thruster rings, starry sky dome, asteroids |
| **Canyon Mirage** | Desert Canyon & Oasis | Sandstone arches, rolling dunes, switchback hairpins, animated turquoise Oasis Lagoon |

![Blender Desert Props Preview](tools/blender/out/desert_props_preview.png)

## Features

- **Pure-TypeScript 60 Hz Simulation (`src/sim/`):** Deterministic arcade kart physics, 3-tier hop/drift mini-turbos (**Blue → Orange → Purple**), boost pads, energy charge pads, wall/kart collisions, 6-checkpoint 3-lap scoring, wrong-way respawn, and smart AI bots filling seats up to 4 racers.
- **4 Sculpted Blender Karts & Active Skills (`src/config/skills.ts`):**
  - **Apex — Turbo Dash (`8s` CD):** `1.6s` speed surge that ignores off-road slowdown and knocks rivals harder.
  - **Nova — Homing Orb (`10s` CD):** Spline-seeking orb targeting the leader/racer ahead, triggering a `1.2s` spin-out on hit.
  - **Vex — Shock Mine (`8s` CD):** Drops a `15s` hazard behind (max 2 active) that knocks back and spins out rivals.
  - **Aegis — Pulse Shield (`10s` CD):** `3.0s` hex barrier blocking 1 hit and unleashing a `10m` radial shockwave on cast and block.
- **Arcade Grand Prix UI & Live 4-Kart Chaos Title Screen (`src/ui/`, `src/sim/ChaosShowcaseAI.ts`):** Asymmetric skewed racing UI, live 4-kart attract-mode brawl behind the title menu, persistent audio/gameplay/graphics settings, How-To-Play guide, and fullscreen/keyboard/gamepad navigation.
- **Serverless 4-Player P2P Multiplayer (`src/net/`):** Host-authoritative WebRTC rooms via Trystero (`maxUsers: 4`), shareable `?room=...` invite URLs, 20 Hz pose sync, and automatic AI bot handoff on disconnect.
- **4 GB VRAM / 16 GB RAM Friendly (`src/render/`):** Capped `<= 1.5x` pixel ratio, single `1024x1024` directional shadow light + hemisphere fill + procedural `PMREMGenerator` IBL, `InstancedMesh` props, pooled particles, and full GPU resource disposal on track switch.

## Controls

| Action | Keyboard | Gamepad |
| :--- | :--- | :--- |
| Drive / Brake | `W` `S` / `↑` `↓` | `RT` / `LT` (`A` / `B`) |
| Steer | `A` `D` / `←` `→` | Left Stick / D-Pad |
| Hop & Drift | `Space` | `RB` |
| Active Skill | `Shift` / `E` | `X` / `Y` / `LB` |
| Reset Race | `R` | — |
| Mute Audio | `M` | — |
| Pause / Back | `Esc` / `P` | `Start` / `B` |
| Debug HUD | `F1` | — |

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173/` (or open a second browser tab with the `?room=...` invite link to test P2P multiplayer locally).

## Deployment

- **GitHub Pages:** Ready via [`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml) (enable **Settings → Pages → Source: GitHub Actions** in repository settings).
- **Cloudflare Pages:** Build command `npm run build`, output directory `dist`, Node `22.17.1` (`.nvmrc`). See [DEPLOY.md](./DEPLOY.md).

## License

Released under the [MIT License](./LICENSE).
