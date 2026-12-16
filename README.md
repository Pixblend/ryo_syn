# ryo_syn

**v2.0** — a generative audiovisual piece in which one algorithmic Web Audio engine drives **hot-swappable visual versions** in Three.js. It's a study after the surgical, synaesthetic and architectural style of Ryoichi Kurokawa (*syn_*, *galt*), and it isn't affiliated with the artist.

| Version | What it is |
| --- | --- |
| **`v1 :: syn_mesh_plexus`** | The original scene, kept as-is. A procedural or loaded sculpture with noise displacement, contour slices and a point scan, a convex-hull envelope with red tension edges, the plexus P / L, and a 2D slit-scan with spectral stretch. |
| **`v2 :: ryo_gaussian_splat`** | A 3D Gaussian Splatting renderer whose splat tensors react to the sound. `/seq` bursts stretch the splats along X or Z (anisotropic 3D slit-scan), `/trig` impacts contract them into fine points, plane waves slice the volume into negative slabs, and a `ryo_` overlay draws 150 tension lines with a few red edges. |

The engine keeps running when you switch versions (keys `1` / `2`, the selector at the top of the panel, or `#v1` / `#v2` in the URL).

> Contains strobe flashes (1–3 frame inversions on impacts). You can turn them off with the `strobe` toggle, and they're off by default when the OS asks for reduced motion.

## Launch it

| From | How |
| --- | --- |
| **One file** | Download [`ryo_syn.html`](ryo_syn.html) from GitHub and double-click it. All modules are inlined and three.js loads from jsdelivr, so you don't need a server. |
| **GitHub Pages** | Settings → Pages → *Deploy from a branch* → `main` / `(root)`. Then open `https://pixblend.github.io/ryo_syn/`. |
| **Locally (dev)** | Run `npx serve .` (or `python3 -m http.server`) and open `index.html`. ES modules need a server for this one. |

### Launch with a 3D file from git

Add `?src=` to the URL and the file is fetched at launch, then sent to the right version:

```
https://pixblend.github.io/ryo_syn/?src=models/my_scan.glb
https://pixblend.github.io/ryo_syn/?src=https://github.com/Pixblend/ryo_syn/blob/main/models/room.splat
```

- `?src=` accepts a path inside the repo, a raw URL, or a `github.com/…/blob/…` link (converted to `raw.githubusercontent.com` automatically).
- The same field exists in the panel as **load URL**: paste the link and press ⏎.
- Files stored with Git LFS aren't served by `raw.githubusercontent.com`, so keep scans under 100 MB or link them from another CORS-enabled host.

## Loading your own files

You can drag and drop anywhere. A file goes to the version that reads it, and the app switches to that version if needed.

| Version | Formats |
| --- | --- |
| v1 | `.glb` (Draco OK, textures stripped), `.gltf` + `.bin`, `.obj`, `.ply` (mesh or cloud), `.stl`. Meshes are welded, normals rebuilt, and the result is normalised. |
| v2 | `.splat` (antimatter15 32-byte layout), `.ply` 3DGS (`scale_*`, `rot_*`, `f_dc_*`, `opacity`), or a plain `.ply` point cloud turned into isotropic splats. Bounds are normalised robustly and background floaters culled, with a cap of 500k splats. |

`ROT X 90°` (key `O`) reorients a loaded file. 3DGS scenes are y-down, so they're rotated 180° by default.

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
```

Each version is a factory `createVx(core)` that returns the same hooks: `init()`, `update(time, audioState)`, `render(renderer, target)`, `onTrig(data)`, `onSeq(data)`, `onDrone`, `onSection`, `onKey`, `onDrop(files)`, `resize`, `dispose()`. It also provides its own `params` and a declarative `ui` spec, which the core renders in the panel's dynamic section.

To add a v3:
1. Write `src/versions/v3_xxx.js`.
2. Add it to `VERSION_FACTORIES`.
3. Run `npm run build`.

It gets a selector button, the key `3` and the `#v3` URL.

**v2 renderer details.** Each instanced camera-facing quad reads its splat from float textures (`texelFetch`). The shader builds the 3D covariance Σ = R S Sᵀ Rᵀ and bends it with the audio uniforms (`uStretch`, `uPoint`, `uSlicePhase`), projects it with EWA (J W Σ Wᵀ Jᵀ), and shades a `exp(-0.5·dot(p,p))` gaussian with premultiplied alpha. Splats are sorted back to front by a 16-bit counting sort running in a Web Worker.

## Controls

| Key | Action |
| --- | --- |
| `Space` | Force a `/trig` impact |
| `S` (hold) | Hold the stretch (v2) or the slit-scan (v1) |
| `I` | Black/white inversion |
| `1` / `2` | Switch version |
| `C` | Camera cut |
| `H` | Hide the panel |
| `M` | Render mode (v1 only) |
| `O` | Rotate the loaded file |

Global controls are `bpm`, `master`, `glitchIntensity`, `Monochrome`, `invCh`, `strobe` and `Cam Cut Auto`. Each version adds its own controls below them.
