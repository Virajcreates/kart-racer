# 4-Player Browser Kart Racer — Architecture Specification

## 1. Technology Stack & Networking
- **Engine / Renderer:** Three.js (`three` + `@types/three`)
- **Language & Bundler:** TypeScript + Vite (vanilla TypeScript template, static build deployable to Cloudflare Pages)
- **Multiplayer:** Trystero (`trystero`) over WebRTC P2P
  - Room capacity: `maxUsers: 4`
  - Topology & Authority: Host-authoritative simulation using Trystero `roles()` (or deterministic host election). Clients send compact input frames to the host; the host steps the authoritative 60 Hz simulation and broadcasts state snapshots to peers for interpolation/reconciliation.

## 2. Strict Simulation / Rendering Separation
To keep networking deterministic, physics testable, and frame pacing independent of display refresh rates:
- **`src/sim/`** is **100% pure TypeScript with ZERO Three.js imports** (no `three` types, math classes, or scene objects).
  - Runs on a **fixed 60 Hz timestep** (`dt = 1 / 60`).
  - Owns kart kinematics, drift/boost state, track spline/collision queries, lap/checkpoint progression, AI bot steering, and skill/item resolution.
- **`src/render/`** **only reads simulation state** (`sim` snapshots / readonly state) to update Three.js meshes, camera rigs, particles, and visual effects. It never mutates simulation state.

## 3. Directory Skeleton
- `src/config/` — Data-driven constants, track definitions, vehicle tuning tables, and character skill definitions (`src/config/skills.ts`).
- `src/sim/` — Pure TypeScript 60 Hz fixed-timestep physics, AI, race rules, and skill logic.
- `src/render/` — Three.js scene, lighting, procedural/instanced track & prop rendering, chase camera, and VFX.
- `src/net/` — Trystero WebRTC room management, `roles()` host/peer authority, input transmission, and snapshot sync.
- `src/input/` — Keyboard, gamepad, and optional touch input sampling into normalized input frames.
- `src/audio/` — Procedural Web Audio synthesizer for engine pitch, drift tire screech, boosts, skill SFX, and race cues.
- `src/ui/` — Lightweight DOM/HUD overlays (lobby/room join, character select, speedometer, lap/rank HUD, debug overlay).
- `public/assets/` — Static models, textures, and audio assets served as-is.
- `docs/` — Architecture and technical design documentation.

## 4. Hardware Guardrails (Target: 4 GB VRAM / 16 GB RAM)
All rendering defaults must stay lightweight for integrated/entry-level GPUs:
- **Pixel Ratio:** Capped at `Math.min(window.devicePixelRatio, 1.5)`.
- **Lighting & Shadows:** Single `DirectionalLight` with a maximum `1024x1024` shadow map (`PCFSoftShadowMap` or `PCFShadowMap`) paired with one `HemisphereLight`.
- **Post-Processing:** No heavy multi-pass post-processing pipelines (no SSAO, SSR, or expensive bloom passes).
- **Draw-Call Batching:** Use `THREE.InstancedMesh` for repeated track props (trees, barriers, pylons, boost pads, coins/markers).

## 5. Data-Driven 4-Character Skills (`src/config/skills.ts`)
Each racer selects one of four characters with a signature active skill configured via data tables in `src/config/skills.ts`:

| Character | Skill Name | Role / Effect Summary |
| :--- | :--- | :--- |
| **Apex** | **Turbo Dash** | Instant forward burst velocity + brief top-speed cap boost and invulnerability to light bumps. |
| **Nova** | **Homing Orb** | Fires a forward-seeking projectile that tracks the nearest kart ahead along the track and triggers a spin-out on hit. |
| **Vex** | **Shock Mine** | Drops an electrified hazard behind the kart that stuns and slows any rival driving over its trigger radius. |
| **Aegis** | **Pulse Shield** | Activates a timed defensive barrier that blocks incoming hits and emits a short-range knockback pulse on activation/impact. |

## 6. Six-Phase Build Plan
1. **Phase 0: Track & Debug HUD**
   - Loopable track spline/geometry, basic lighting within hardware guardrails, debug HUD (FPS, draw calls, coordinates), and build verification.
2. **Phase 1: Arcade Physics, Drift & Chase Cam**
   - Pure 60 Hz sim in `src/sim/` (acceleration, steering, drift charge/mini-turbo, wall response) + smooth spring-damped chase camera in `src/render/`.
3. **Phase 2: 3-Lap Race Loop & AI Bots**
   - Checkpoints, lap counting, race positions/rankings, countdown/finish states, and AI bot racers filling empty seats up to 4 karts.
4. **Phase 3: 4-Character Skills**
   - Data-driven `src/config/skills.ts`, cooldown/charge mechanics, Apex (Turbo Dash), Nova (Homing Orb), Vex (Shock Mine), and Aegis (Pulse Shield) simulation + VFX.
5. **Phase 4: Trystero 4-Player Online**
   - Lobby UI, Trystero P2P room join (`maxUsers: 4`), `roles()` host authority, client input streaming, and remote kart interpolation.
6. **Phase 5: Juice, Web Audio, Low-Poly Polish & Cloudflare Pages Build**
   - Web Audio engine/drift/skill soundscape, drift sparks/skid trails/screen-shake polish, instanced low-poly environment props, and production bundle verification for Cloudflare Pages.
