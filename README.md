# ryo_syn

**v3.4** — a generative audiovisual piece in which one algorithmic Web Audio engine drives **hot-swappable visual versions** in Three.js. It's a study after the surgical, synaesthetic and architectural style of Ryoichi Kurokawa (*syn_*, *galt*), and it isn't affiliated with the artist.

## ▶ [Launch ryo_syn](https://pixblend.github.io/ryo_syn/)

**https://pixblend.github.io/ryo_syn/** runs the app in the browser, straight from this repository. Add `#v2` to open the Gaussian-splat version, or `?src=<link to a 3D file>` to launch with a model.

Every push to `main` republishes the page (`.github/workflows/pages.yml`). It needs a one-time setting: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

| Version | What it is |
| --- | --- |
| **`v1 :: syn_mesh_plexus`** | The original scene, kept as-is. A procedural or loaded sculpture with noise displacement, contour slices and a point scan, a convex-hull envelope with red tension edges, the plexus P / L, and a 2D slit-scan with spectral stretch. Drop an **image** and it becomes a point cloud drawn from its brightness, shown over the photo in grayscale with the plexus laid on it (*mod.1 :: syn_* style). |
| **`v2 :: ryo_gaussian_splat`** | A 3D Gaussian Splatting renderer whose splat tensors react to the sound. `/seq` bursts stretch the splats along X or Z (anisotropic 3D slit-scan), `/trig` impacts contract them into fine points, plane waves slice the volume into negative slabs, and a `ryo_` overlay draws 150 tension lines with a few red edges. |
| **`v3 :: topo_lab`** | A pipeline lab: point generators **A** × link algorithms **B**, chosen by hand or through the presets LiDAR_Surface, Depth_Scan and Curl_Advection. **A.1** Poisson-disk sampling of a mesh surface (drop an .obj/.glb/.ply/.stl) · **A.2** depth-map projection (the bust's own depth render, or drop a png/jpg as a luma depth map) · **A.3** Lorenz / Halvorsen / Thomas attractors (RK4, fading trail) · **A.4** curl-noise advection, particles born on the mesh surface. **B.1** k-nearest links (spatial hash grid) · **B.2** convex hull carved concave by `hull_alpha`, longest edges in red · **B.3** Kruskal minimum spanning tree with a red pulse from the roots. `/trig` kicks the cloud, fires the tree pulse and the red edges, thickens the curl flow; `/seq` flashes the links and sweeps the depth-scan line. |
| **`v4 :: kolgen_field`** *(staged)* | Geophysical practice after Herman Kolgen: terrain, seismic waves and faults, traces / isolines, granular matter, instability. Presets `V4_PRESET`: Seismik_Wave · Dust_Field · Trace_Isoline. Families: Topographie & Ondes (relief_fbm, wave_front_trig, fault_shear) · Isolignes & Traceurs (contour_steps, time_waterfall, signal_drift) · Matière Granulaire (grain_density, friction_floor, scatter_burst) · Feedback / Instabilité (threshold_clip, phase_modulation). Panel and state are wired; the algorithms come next. |
| **`v5 :: bayle_morph`** *(staged)* | Morphogenesis after Julien Bayle: multi-agent systems, differential growth and trails, force fields with a life cycle, audio coupling. Presets `V5_PRESET`: Swarm_Morph · Growth_Trails · Pulse_System. Families: Multi-Agents (cohesion_align, separation_force, attractor_field) · Croissance & Filaments (branch_split, trail_decay, filament_tension) · Champs & Cycle de Vie (vortex_curl, spawn_dissipation, damping_drag) · Couplage Audio (env_follower, freq_band_split, impulse_mutation). Panel and state are wired; the algorithms come next. |

The engine keeps running when you switch versions (keys `1` / `2` / `3`, the selector at the top of the panel, or `#v1` / `#v2` in the URL).

> Contains strobe flashes (1–3 frame inversions on impacts). You can turn them off with the `strobe` toggle, and they're off by default when the OS asks for reduced motion.

## Launch it

| From | How |
| --- | --- |
| **One file** | Download [`ryo_syn.html`](ryo_syn.html) from GitHub and double-click it. All modules are inlined and three.js loads from jsdelivr, so you don't need a server. |
| **GitHub Pages** | Open https://pixblend.github.io/ryo_syn/. It's deployed automatically by the workflow once Pages → Source is set to *GitHub Actions*. |
| **Locally (dev)** | Run `npx serve .` (or `python3 -m http.server`) and open `index.html`. ES modules need a server for this one. |

### Launch with a 3D file from git

Add `?src=` to the URL and the file is fetched at launch, then sent to the right version:

```
https://pixblend.github.io/ryo_syn/?src=models/my_scan.glb
https://pixblend.github.io/ryo_syn/?src=https://github.com/Pixblend/ryo_syn/blob/main/models/room.splat
```

- `?src=` accepts a path inside the repo, a raw URL, or a `github.com/…/blob/…` link (converted to `raw.githubusercontent.com` automatically).
- Files stored with Git LFS aren't served by `raw.githubusercontent.com`, so keep scans under 100 MB or link them from another CORS-enabled host.

## Loading your own files

You can drag and drop anywhere. A file goes to the version that reads it, and the app switches to that version if needed.

| Version | Formats |
| --- | --- |
| v1 | `.glb` (Draco OK, textures stripped), `.gltf` + `.bin`, `.obj`, `.ply` (mesh or cloud), `.stl`. Meshes are welded, normals rebuilt, and the result is normalised. Images (`.png`, `.jpg`, `.webp`…) become luma point clouds. |
| v2 | `.splat` (antimatter15 32-byte layout), `.ply` 3DGS (`scale_*`, `rot_*`, `f_dc_*`, `opacity`), or a plain `.ply` point cloud turned into isotropic splats. Bounds are normalised robustly and background floaters culled, with a cap of 500k splats. |
| v3 | Meshes (as v1) are sampled by A.1 / seed A.4; images are depth maps for A.2. |

Rotate any source with **CAMERA & ORIENTATION** (X / Y / Z ± a configurable step). Z-up meshes and y-down 3DGS scenes are turned upright automatically when they load.

## Architecture

```
index.html                 markup, panel, import map → src/main.js
ryo_syn.html               generated single-file build (npm run build)
src/main.js                core: renderer, panel, version registry + hot switch, drop / URL routing,
                           shared final pass (Monochrome · invCh · strobe), loop
src/audio.js               generative engine — lookahead scheduler, sequencer, voices
src/bus.js                 /trig /seq /drone /sec dispatched at audible time
src/shared.js              GLSL noise, procedural bust, fullscreen passes
src/loaders/meshLoader.js  glb (Draco) / gltf / obj / ply / stl → welded geometry
src/loaders/splatLoader.js .splat / 3DGS .ply / point-cloud .ply → packed splat textures
src/versions/index.js      registry + contract
src/versions/v1_syn_mesh.js
src/versions/v2_ryo_3dgs.js
src/versions/v3_topo_lab.js
```

Each version is a factory `createVx(core)` that returns the same hooks: `init()`, `update(time, audioState)`, `render(renderer, target)`, `onTrig(data)`, `onSeq(data)`, `onDrone`, `onSection`, `onKey`, `onDrop(files)`, `resize`, `dispose()`. It also provides its own `params` and a declarative `ui` spec, which the core renders in the panel's dynamic section.

To add a v3:
1. Write `src/versions/v3_xxx.js`.
2. Add it to `VERSION_FACTORIES`.
3. Run `npm run build`.

It gets a selector button, the key `3` and the `#v3` URL.

**v2 renderer details.** Each instanced camera-facing quad reads its splat from float textures (`texelFetch`). The shader builds the 3D covariance Σ = R S Sᵀ Rᵀ and bends it with the audio uniforms (`uStretch`, `uPoint`, `uSlicePhase`), projects it with EWA (J W Σ Wᵀ Jᵀ), and shades a `exp(-0.5·dot(p,p))` gaussian with premultiplied alpha. Splats are sorted back to front by a 16-bit counting sort running in a Web Worker.

## Panel

Hover any parameter to get a tooltip explaining what it does. All sections start folded: click a title to open it. Sections with a red edge belong to the selected version and are rebuilt when you switch.

| Section | Contents |
| --- | --- |
| Header | `INITIALIZE ENGINE`, version selector, `OSC / AUDIO SYNC` LED, FPS |
| **AUDIO** | `bpm` (0–500; 0 freezes the sequencer), `master`, audio samples, `sample mix` (crossfade: 0 = synthesis, 1 = samples only, silent without samples) |
| **FX — REVERB / DELAY** | Send matrix: tracks (sub, clicks, noise/S&H, FM drones, metallic air, samples) × reverb / delay on/off. Also dry level, reverb wet and size, ping-pong delay wet, time and feedback. |
| **STRUCTURE** | section: auto · pulse · fracture · stream · void (starts on the next bar) |
| **LAYERS** | Show / hide / SOLO each element. v1: mesh, points, envelope, plexus, slit-scan fx (SOLO = permanent full-frame slit-scan). v2: splats, overlay. |
| **3D LOAD** | The same drop box for every version, current source and its count, back to the default subject |
| **3D SOURCE** | What is drawn from the source. v1: render mode, deform, points shown, contour lines, envelope points. v2: splat scale, splats shown, overlay lines. |
| **ALGORITHM** | The version's own algorithms. v1: plexus P / L (source: orbit or laid on the subject), slit-scan 2D. v2: anisotropy stretch, contraction, slicing. v3: A :: POINT_GEN and B :: TOPO_LINK. |
| **MORPH** (v1, v3) | Morph **effects** (v1: render modes sculpt · scan · slice · mass and the plexus flying between orbit and subject; v3: generators A.1–A.4 and the three presets, with the links fading in / out), **scenes** (`+ save scene` stores every setting; `→ S1` glides all the numbers into it — look, audio, FX, camera, version settings — kept in this browser) and **sources** (the bust + every mesh or image you drop). Settings: `morph time`, `morph stretch` (slit-scan stretch in v1, points drawn into lines in v3), `auto morph` (off · section · 4 bars · 1 bar) and `auto target` (sources · effects · scenes · all), `morph effects`, `morph on load`. |
| **CAMERA & ORIENTATION** | Auto cuts, orbit speed, subject spin, cut now, reset view, X / Y / Z rotation of any source by a configurable step. Mouse on the 3D view: left drag orbits, the wheel zooms, right drag pans, double-click resets. |
| **LOOK** | glitchIntensity (0–2: torn bands, displaced / copied blocks, smeared lines, red tear, noise lines on every version), Monochrome, keep the red, invCh, strobe |
| **OSC** | LED, per-address counts, message log, `SEND /trig` |

### Sound

Everything is synthesized live with the Web Audio API: sine sub with a pitch drop, filtered-noise clicks, hard-panned FM grains, an FM drone and resonant air. There are no audio files.

The `/trig`, `/seq` and `/sec` messages are generated by the internal sequencer (simulated OSC). Each one is dispatched to the visuals at the moment its sound is heard; nothing is received from the network.

**Samples.** You can drop up to 4 audio files (`.wav .mp3 .ogg .flac .m4a`). Each is cut to its first 3 s, mixed to mono and normalized. The engine then uses them in three ways:
- stuttered grains inside the bursts;
- replacements for some of the clicks;
- hits on impacts.

`sample mix` sets how often this happens.

## Controls

| Key | Action |
| --- | --- |
| `Space` | Force a `/trig` impact |
| `S` (hold) | Hold the stretch (v2) or the slit-scan (v1) |
| `I` | Black/white inversion |
| `1` – `5` | Switch version: the last frame of the old one cross-morphs into the new one, band by band (0.4 × morph time) |
| `C` | Camera cut |
| `H` | Hide the panel |
| `M` | Render mode (v1 only) |
| `O` / `Shift+O` | Rotate the source by ± the rotation step on X |

Global controls are `bpm`, `master`, `glitchIntensity`, `Monochrome`, `invCh`, `strobe` and `Cam Cut Auto`. Each version adds its own controls below them.
