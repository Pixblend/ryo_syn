// v5 :: bayle_morph — morphogenesis: multi-agent systems, differential growth and trails, force fields
// with a life cycle, continuous coupling to the audio envelopes / bands (after Julien Bayle).
// STAGED: panel + state ready, algorithms to come.
import { createStaged } from './staged.js';

export const V5_ALGOS = [
  { key: 'agents', short: 'AGENTS', label: 'Multi-Agents & Collectif', desc: 'A swarm: agents hold together, keep apart and are pulled by an attractor field.', params: [
    { key: 'cohesion_align', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'How much each agent steers towards and aligns with its neighbours.' },
    { key: 'separation_force', min: 0, max: 1, step: .01, dec: 2, def: .4, help: 'How hard agents push each other away when too close.' },
    { key: 'attractor_field', min: 0, max: 1, step: .01, dec: 2, def: .3, help: 'Pull of the attractor points that shape the swarm.' } ] },
  { key: 'growth', short: 'GROWTH', label: 'Croissance & Filaments', desc: 'Differential growth: filaments split into branches and leave fading trails under tension.', params: [
    { key: 'branch_split', min: 0, max: 1, step: .01, dec: 2, def: .35, help: 'Chance that a growing filament splits into a new branch.' },
    { key: 'trail_decay', min: 0, max: 1, step: .01, dec: 2, def: .6, help: 'How fast the trails fade (0 = they stay, 1 = gone almost at once).' },
    { key: 'filament_tension', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'Stiffness of the filaments: low = organic folds, high = taut lines.' } ] },
  { key: 'fields', short: 'FIELDS', label: 'Champs & Cycle de Vie', desc: 'Force fields with a life cycle: vortices, particles born and dissipating, drag.', params: [
    { key: 'vortex_curl', min: 0, max: 1, step: .01, dec: 2, def: .4, help: 'Strength of the swirling curl field.' },
    { key: 'spawn_dissipation', min: 0, max: 1, step: .01, dec: 2, def: .5, help: 'Birth / death rate: high = short-lived particles constantly renewed.' },
    { key: 'damping_drag', min: 0, max: 1, step: .01, dec: 2, def: .3, help: 'Drag slowing everything down (viscosity of the medium).' } ] },
  { key: 'audio', short: 'AUDIO', label: 'Couplage Morphologique Audio', desc: 'How the sound shapes the forms: envelope breathing, frequency bands, mutations on impulses.', params: [
    { key: 'env_follower', min: 0, max: 1, step: .01, dec: 2, def: .6, help: 'How much the audio envelope (loudness) makes the forms breathe.' },
    { key: 'freq_band_split', min: 1, max: 8, step: 1, dec: 0, def: 3, help: 'Number of frequency bands, each driving a part of the system.' },
    { key: 'impulse_mutation', min: 0, max: 1, step: .01, dec: 2, def: .4, help: 'How much each /trig mutates the rules (sudden change of behaviour).' } ] },
];

export const V5_PRESETS = {
  Swarm_Morph: { desc: 'multi-agents / cohesion-separation + response to bands / transients', on: { agents: true, audio: true },
    set: { agents: { cohesion_align: .65, separation_force: .45, attractor_field: .4 }, audio: { env_follower: .5, freq_band_split: 4, impulse_mutation: .6 } } },
  Growth_Trails: { desc: 'differential growth / organic filaments and trails', on: { growth: true, fields: true },
    set: { growth: { branch_split: .45, trail_decay: .35, filament_tension: .4 }, fields: { vortex_curl: .25, spawn_dissipation: .3, damping_drag: .5 } } },
  Pulse_System: { desc: 'modulated force fields + life cycle + breathing by the audio envelope', on: { fields: true, audio: true },
    set: { fields: { vortex_curl: .6, spawn_dissipation: .7, damping_drag: .25 }, audio: { env_follower: .85, freq_band_split: 2, impulse_mutation: .3 } } },
};

export function createV5(core) {
  return createStaged(core, { id: 'v5', tag: 'bayle_morph', short: 'bayle', label: 'v5 :: bayle_morph', title: 'ACTIVE_V5', presetLabel: 'V5_PRESET',
    scene: 'swarm', families: V5_ALGOS, presets: V5_PRESETS });
}
