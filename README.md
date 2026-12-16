# ryo_syn

**v1.3** — a generative audiovisual piece in a single HTML file: an algorithmic Web Audio engine drives a Three.js scene in real time. It's a study after the surgical, synaesthetic and architectural style of Ryoichi Kurokawa (*syn_*, *galt*), and it isn't affiliated with the artist.

Open `index.html`, press **START AUDIO / ENGINE** and listen on headphones. Drop your own 3D scans or sculptures anywhere in the window and they replace the procedural bust.

> Contains strobe flashes (1–3 frame inversions on strong impacts). You can turn them off with the `strobe` toggle, and they're off by default when the OS asks for reduced motion.

## Run

Three.js r170 loads from jsdelivr through an import map, so you only need a browser. Serve the folder locally:

```sh
npx serve .            # or: python3 -m http.server
```

## Architecture

| Layer | What it does |
| --- | --- |
| **Audio engine** (Web Audio) | `AudioContext.currentTime` lookahead scheduler driven by a Worker timer (adaptive 120–450 ms window). 130–150 BPM micro-rhythmic sequencer with Euclidean patterns, tense silences followed by impacts, and ratchets in 1/32, 1/64, 1/128, tuplets, accel and decel. Voices: pure sine sub (40–70 Hz, percussive pitch drop), filtered-noise clicks and pops (2–15 ms), hard-panned FM metal grains, a low FM drone and resonant air. |
| **Event bus** (`/trig`, `/seq`, `/drone`, `/sec`) | Every sound event is scheduled at its exact audio time and dispatched to the visuals when it is actually heard (`getOutputTimestamp`). Each event carries intensity, frequency, duration and L/R channel. |
| **ryo_ subject** | Procedural bust: a high-density lathe with noise displacement in the vertex shader, contour slices, a point scan and glitch slices. It sits inside a convex-hull polyhedral envelope with red tension edges and cables. Render modes: `sculpt`, `scan`, `slice`, `mass`. |
| **Plexus P / L** | Up to 3000 orbiting particles linked when `minDist < d < maxDist`, using a uniform spatial grid and preallocated `BufferGeometry` (60k lines). `/trig` events kick the particles and widen the thresholds, and `/seq` bursts quantise positions to a lattice. |
| **Post** (GLSL) | Temporal slit-scan with a feedback buffer, spectral stretch from the centre in horizontal bands (biased toward the L or R side of the event), a vertical fracture line drawn from the live stereo waveform, block glitch, and strobe inversion that keeps the red. |
| **Panel** | Monospace parameter panel styled after `cinder::params::InterfaceGl`, with an OSC RcvMsg LED and log. |

## Loading your own models

Drag and drop anywhere, or use **LOAD…** in the panel.

| Format | Notes |
| --- | --- |
| `.glb` | Draco (`KHR_draco_mesh_compression`) is decoded with the pure-JS decoder, loaded on demand. Materials and textures are stripped before parsing, so KTX2 and WebP textures can't block a load. |
| `.gltf` | Embedded `data:` buffers work. For external buffers, drop the `.gltf` together with its `.bin` files. |
| `.obj` | All objects are merged. MTL files are ignored. |
| `.ply` | Both meshes and point clouds work. Point clouds switch to `scan` mode and use their own normals when the file has them. |
| `.stl` | Binary and ASCII. |

Every mesh goes through the same steps:

1. Flatten to world space.
2. Weld coincident vertices, so the noise displacement opens no cracks.
3. Recompute smooth normals.
4. Centre and scale into the bust's frame.
5. Build an area-weighted surface sampler for the hull envelope.

STL and PLY are assumed to be Z-up. Press **ROT X 90°** (or `O`) to reorient a model, and **BUST** to go back to the procedural bust. Point clouds are capped at about 2.5M points.

## Controls

| Key | Action |
| --- | --- |
| `Space` | Force a `/trig` impact |
| `I` | Toggle `invCh`, the persistent black/white inversion |
| `S` (hold) | Hold the slit-scan |
| `C` | Camera cut |
| `M` | Cycle the render mode (auto, sculpt, scan, slice, mass) |
| `O` | Rotate the loaded model 90° on X |
| `H` | Hide the panel |

Panel parameters: `bpm`, `master`, `deform`, `pNum`, `minDist`, `maxDist`, `glitchIntensity`, `slitScanStretch`, `invCh`, `strobe`, `camCut`.
