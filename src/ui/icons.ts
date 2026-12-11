import type { SkillId } from '../config/skills.ts';

const SVG_BASE = 'width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"';

export function getSkillIconSvg(skillId: SkillId, size = 20): string {
  const attrs = `width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"`;
  switch (skillId) {
    case 'turbo_dash':
      return `<svg ${attrs}><path d="M13 2L4 14h7l-1 8 10-12h-7l0-8z" fill="currentColor" fill-opacity="0.22"/></svg>`;
    case 'homing_orb':
      return `<svg ${attrs}><circle cx="12" cy="12" r="5" fill="currentColor" fill-opacity="0.24"/><circle cx="12" cy="12" r="9"/><path d="M12 1v3M12 20v3M1 12h3M20 12h3"/></svg>`;
    case 'shock_mine':
      return `<svg ${attrs}><polygon points="12,3 20,8 20,16 12,21 4,16 4,8" fill="currentColor" fill-opacity="0.2"/><path d="M12 7v4l3 2M8 14l4-3"/></svg>`;
    case 'pulse_shield':
      return `<svg ${attrs}><path d="M12 2l8 4v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6l8-4z" fill="currentColor" fill-opacity="0.22"/><path d="M8.5 12h7"/></svg>`;
    case 'phase_blink':
      return `<svg ${attrs}><path d="M5 17l5-5-5-5" /><path d="M12 17l5-5-5-5" /><path d="M19 5v14" /></svg>`;
  }
}

export const UI_ICONS = {
  play: `<svg ${SVG_BASE}><polygon points="6,4 20,12 6,20" fill="currentColor" fill-opacity="0.25"/></svg>`,
  multiplayer: `<svg ${SVG_BASE}><circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 2.7-5 6-5s6 2 6 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14c2.5 0 5 1.6 5 4.5"/></svg>`,
  manual: `<svg ${SVG_BASE}><path d="M4 5h7a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H4V5z"/><path d="M20 5h-7a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h8V5z"/></svg>`,
  settings: `<svg ${SVG_BASE}><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>`,
  back: `<svg ${SVG_BASE}><path d="M15 5l-7 7 7 7"/><path d="M8 12h12"/></svg>`,
  volumeOn: `<svg ${SVG_BASE}><polygon points="4,9 9,9 14,4 14,20 9,15 4,15" fill="currentColor" fill-opacity="0.2"/><path d="M18 8a5 5 0 0 1 0 8"/></svg>`,
  volumeMuted: `<svg ${SVG_BASE}><polygon points="4,9 9,9 14,4 14,20 9,15 4,15" fill="currentColor" fill-opacity="0.15"/><path d="M18 9l4 6M22 9l-4 6"/></svg>`,
  flag: `<svg ${SVG_BASE}><path d="M5 3v18"/><path d="M5 4h12l-2 4 2 4H5" fill="currentColor" fill-opacity="0.22"/></svg>`,
  pause: `<svg ${SVG_BASE}><rect x="6" y="4" width="4" height="16" fill="currentColor" fill-opacity="0.25"/><rect x="14" y="4" width="4" height="16" fill="currentColor" fill-opacity="0.25"/></svg>`,
  gamepad: `<svg ${SVG_BASE}><rect x="2" y="7" width="20" height="10" rx="3"/><path d="M7 10v4M5 12h4"/><circle cx="16.5" cy="10.5" r="0.8" fill="currentColor"/><circle cx="18.5" cy="12.5" r="0.8" fill="currentColor"/></svg>`,
  trophy: `<svg ${SVG_BASE}><path d="M7 4h10v6a5 5 0 0 1-10 0V4z" fill="currentColor" fill-opacity="0.24"/><path d="M7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3M12 15v4M8 21h8"/></svg>`,
} as const;
