// ryo_syn — visual version registry.
//
// Every version is a factory `createVx(core)` returning a module with the same contract:
//
//   id, tag, label            'v2', 'ryo_3dgs', 'v2 :: ryo_gaussian_splat'
//   params                    its own parameter object (kept across hot switches)
//   ui                        panel spec, rendered by the core in the dynamic section:
//                             { t:'sep'|'range'|'toggle'|'info'|'cycle'|'buttons'|'drop', … }
//   accept                    file extensions it loads by drag & drop ([] if none)
//   init()                    build scene + GPU resources (called on activation)
//   update(time, audioState)  audioState = { dt, running, rms, hasWave, waveL, waveR }
//   render(renderer, target)  draw the version's final image into `target`
//   onTrig(data) / onSeq(data) / onDrone(data) / onSection(data)   audio events (/trig /seq …)
//   onKey(key), cut(), onDrop(files), resize(w, h, W, H, pixelRatio)
//   dispose()                 free every GPU resource (called on switch-out)
//
// The core owns the audio engine, the event bus, the panel header + global controls, drag & drop
// routing and the shared final pass (monochrome / black-white inversion / strobe).
//
// To stack a version: write versions/vN_xxx.js exporting createVN(core) and add it below —
// it gets a selector button, its number key and a #vN URL automatically.
// v4 and v5 are staged (panel + state, algorithms to come): see staged.js.
import { createV1 } from './v1_syn_mesh.js';
import { createV2 } from './v2_ryo_3dgs.js';
import { createV3 } from './v3_topo_lab.js';
import { createV4 } from './v4_kolgen_field.js';
import { createV5 } from './v5_bayle_morph.js';

export const VERSION_FACTORIES = [createV1, createV2, createV3, createV4, createV5];
