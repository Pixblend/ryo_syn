// v4 :: kolgen_field — geophysical practice: terrain, seismic waves and faults, traces / isolines,
// granular matter, instability (after Herman Kolgen). STAGED: panel + state ready, algorithms to come.
import { createStaged } from './staged.js';

export const V4_ALGOS = [
  { key: 'topo', short: 'TOPO', label: 'Topographie & Ondes', desc: 'Relief and seismic waves: an fBm terrain, a wave front fired by /trig, faults that shear the ground.', params: [
    { key: 'relief_fbm', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'Height of the fBm relief (fractal noise terrain). 0 = flat plate.' },
    { key: 'wave_front_trig', min: 0, max: 1, step: .01, dec: 2, def: .6, help: 'Strength of the seismic wave front each /trig sends across the terrain.' },
    { key: 'fault_shear', min: 0, max: 1, step: .01, dec: 2, def: .2, help: 'How far the terrain slides along its fault lines (shear offset).' } ] },
  { key: 'iso', short: 'ISO', label: 'Isolignes & Traceurs', desc: 'Contour lines of the relief, stacked in time like a seismograph waterfall, drifting with the signal.', params: [
    { key: 'contour_steps', min: 2, max: 64, step: 1, dec: 0, def: 16, help: 'Number of isolines cut through the relief.' },
    { key: 'time_waterfall', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'How many past traces are kept and offset in depth (time waterfall).' },
    { key: 'signal_drift', min: 0, max: 1, step: .01, dec: 2, def: .3, help: 'How much the audio signal bends the traces as they scroll.' } ] },
  { key: 'grain', short: 'GRAIN', label: 'Matière Granulaire / Poussière', desc: 'Dust and grains resting on the ground, held by friction, thrown up in bursts.', params: [
    { key: 'grain_density', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'Amount of grains / dust particles.' },
    { key: 'friction_floor', min: 0, max: 1, step: .01, dec: 2, def: .6, help: 'Friction of the ground: high = grains settle fast, low = they slide and drift.' },
    { key: 'scatter_burst', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'How hard a /trig throws the grains up.' } ] },
  { key: 'fb', short: 'FB', label: 'Feedback / Instabilité', desc: 'Instability: the image clips past a threshold and its phase is modulated (feedback).', params: [
    { key: 'threshold_clip', min: 0, max: 1, step: .01, dec: 2, def: .7, help: 'Level above which the field clips into hard white / black.' },
    { key: 'phase_modulation', min: 0, max: 1, step: .01, dec: 2, def: .25, help: 'Amount of phase modulation fed back into the field (wobble, drift).' } ] },
];

export const V4_PRESETS = {
  Seismik_Wave: { desc: 'relief / grid + seismic wave propagation + tracer', on: { topo: true, iso: true },
    set: { topo: { relief_fbm: .55, wave_front_trig: .85, fault_shear: .15 }, iso: { contour_steps: 12, time_waterfall: .3, signal_drift: .5 } } },
  Dust_Field: { desc: 'granular matter / dust + shear / faults + noise', on: { grain: true, topo: true, fb: true },
    set: { topo: { relief_fbm: .25, wave_front_trig: .3, fault_shear: .7 }, grain: { grain_density: .8, friction_floor: .45, scatter_burst: .75 }, fb: { threshold_clip: .8, phase_modulation: .15 } } },
  Trace_Isoline: { desc: 'isolines / time-shifted curves + signal modulation', on: { iso: true, fb: true },
    set: { iso: { contour_steps: 32, time_waterfall: .85, signal_drift: .65 }, fb: { threshold_clip: .6, phase_modulation: .5 } } },
};

export function createV4(core) {
  return createStaged(core, { id: 'v4', tag: 'kolgen_field', short: 'kolgen', label: 'v4 :: kolgen_field', title: 'ACTIVE_V4', presetLabel: 'V4_PRESET',
    scene: 'field', families: V4_ALGOS, presets: V4_PRESETS });
}
