import { PhysicsTuningParams, SpawnDirection, VehicleTelemetry } from '../types';
import { VirtualControlKey } from '../input/InputManager';
import { detectMobileDevice } from '../graphics/SceneManager';

export interface HudCallbacks {
  onToggleSpawn: () => SpawnDirection;
  onRecoverInPlace: () => void;
  onFullRestart: () => void;
  onCycleCamera: () => string;
  onToggleWeather: () => boolean;
  onToggleMute: () => boolean;
  onTuningChange: (params: PhysicsTuningParams) => void;
  onVirtualControl: (control: VirtualControlKey, active: boolean) => void;
  onVirtualThrottle: (value: number) => void;
}

const DIAL_MAX_RPM = 9000;
const REDLINE_RPM = 8000;
const START_DEG = 150; // 8 o'clock in SVG coords (+X right, +Y down)
const SWEEP_DEG = 240; // 240 deg clockwise to 4 o'clock
const CX = 110;
const CY = 86;
const ARC_R = 68;

// Inner grip channel height inside the Accelerator SVG viewBox (y: 13 .. 137)
const GAS_CHANNEL_TOP = 13;
const GAS_CHANNEL_HEIGHT = 124;
const GAS_CHANNEL_BOTTOM = GAS_CHANNEL_TOP + GAS_CHANNEL_HEIGHT;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const [sx, sy] = polarToCartesian(cx, cy, r, startDeg);
  const [ex, ey] = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

function buildFh4TicksMarkup(): string {
  const parts: string[] = [];
  for (let i = 0; i <= 18; i++) {
    const val = i * 0.5;
    const frac = val / 9;
    const deg = START_DEG + frac * SWEEP_DEG;
    const isMajor = i % 2 === 0;
    const isRed = val >= 8.0;

    const rOuter = ARC_R + 4.5;
    const rInner = isMajor ? ARC_R - 7.5 : ARC_R - 3.5;
    const [x1, y1] = polarToCartesian(CX, CY, rInner, deg);
    const [x2, y2] = polarToCartesian(CX, CY, rOuter, deg);

    const stroke = isRed ? '#ff2438' : isMajor ? '#ffffff' : 'rgba(255,255,255,0.52)';
    const width = isMajor ? (isRed ? 2.2 : 1.9) : 1.1;

    parts.push(
      `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="butt" />`
    );

    if (isMajor && val >= 1) {
      const [tx, ty] = polarToCartesian(CX, CY, ARC_R - 17.5, deg);
      parts.push(
        `<text x="${tx.toFixed(2)}" y="${ty.toFixed(2)}" class="fh4-tick-num${isRed ? ' is-red' : ''}" text-anchor="middle" dominant-baseline="central">${Math.round(val)}</text>`
      );
    }
  }
  return parts.join('');
}

/**
 * Forza Horizon 4 Top-Right Floating Tachometer + Consolidated Top-Left Utility Icon Row
 * + Car Parking Multiplayer 2 Mobile Controls with True Vertical Analog Accelerator Pedal (0.0 .. 1.0).
 */
export class HudController {
  private readonly root: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly gearEl: HTMLElement;
  private readonly gearBadgeEl: HTMLElement;
  private readonly absIndEl: HTMLElement;
  private readonly driftIndEl: HTMLElement;
  private readonly whiteArcEl: SVGPathElement;
  private readonly redArcEl: SVGPathElement;
  private readonly needleGroupEl: SVGGElement;
  private readonly drawerEl: HTMLElement;

  private readonly btnSpawn: HTMLButtonElement;
  private readonly btnCam: HTMLButtonElement;
  private readonly btnTune: HTMLButtonElement;
  private readonly btnWeather: HTMLButtonElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly btnMobile: HTMLButtonElement;

  private readonly gasBtn: HTMLButtonElement;
  private readonly gasSvg: SVGSVGElement;
  private readonly gasFillRect: SVGRectElement;
  private readonly gasBars: SVGRectElement[];

  private readonly loadingOverlay: HTMLElement;
  private readonly loadingBar: HTMLElement;
  private readonly loadingText: HTMLElement;

  private drawerOpen = false;
  private mobileMode = false;
  private gasPointerId: number | null = null;
  private currentGasValue = 0;

  private readonly whiteArcTotalLen: number;
  private readonly redArcTotalLen: number;

  // Multi-touch pointer tracking for binary virtual controls (independent from analog gas pointer)
  private readonly activePointers = new Map<VirtualControlKey, Set<number>>([
    ['left', new Set()],
    ['right', new Set()],
    ['backward', new Set()],
    ['handbrake', new Set()],
  ]);

  constructor(
    container: HTMLElement,
    initialTuning: PhysicsTuningParams,
    private readonly callbacks: HudCallbacks
  ) {
    this.mobileMode = detectMobileDevice();

    const fullArcPath = describeArc(CX, CY, ARC_R, START_DEG, START_DEG + SWEEP_DEG);
    const redStartDeg = START_DEG + (REDLINE_RPM / DIAL_MAX_RPM) * SWEEP_DEG;
    const whiteZonePath = describeArc(CX, CY, ARC_R, START_DEG, redStartDeg);
    const redZonePath = describeArc(CX, CY, ARC_R, redStartDeg, START_DEG + SWEEP_DEG);

    const fullCircumference = 2 * Math.PI * ARC_R;
    this.whiteArcTotalLen = fullCircumference * ((redStartDeg - START_DEG) / 360);
    this.redArcTotalLen = fullCircumference * ((START_DEG + SWEEP_DEG - redStartDeg) / 360);

    const ticksMarkup = buildFh4TicksMarkup();

    this.root = document.createElement('div');
    this.root.className = 'e75-hud-root';
    this.root.innerHTML = `
      <!-- Loading Curtain -->
      <div class="e75-loading" id="e75-loading">
        <div class="e75-loading-card">
          <div class="e75-route-tag">MURREE EXPRESSWAY // 13B-REW</div>
          <h1>E-75 MURREE // <span>VEILSIDE RX-7 FD3S</span></h1>
          <p class="e75-sub">6.5 KM CHARRA PANI → GHORA GALI • RAPIER3D RWD SIMULATION</p>
          <div class="e75-progress-track">
            <div class="e75-progress-fill" id="e75-loading-bar"></div>
          </div>
          <div class="e75-loading-status" id="e75-loading-status">Initializing engine...</div>
        </div>
      </div>

      <!-- Consolidated Top-Left Minimal Utility Icon Row (all 7 controls in one tight horizontal strip) -->
      <nav class="e75-topbar-icons" aria-label="Game Controls">
        <button class="e75-icon-btn" id="btn-spawn" title="Switch Uphill / Downhill (U)" aria-label="Toggle Uphill Downhill">
          <svg viewBox="0 0 24 24" class="e75-ic" id="ic-spawn">
            <path d="M5 17L17 5M17 5H9M17 5V13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button class="e75-icon-btn" id="btn-recover" title="Recover Upright In Place (R) • Shift+Click Restart" aria-label="Recover Car">
          <svg viewBox="0 0 24 24" class="e75-ic">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M3 3v5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button class="e75-icon-btn" id="btn-cam" title="Cycle Camera: CHASE (C)" aria-label="Cycle Camera">
          <svg viewBox="0 0 24 24" class="e75-ic">
            <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h8A2.5 2.5 0 0 1 16 8.5v7a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 3 15.5v-7Z" fill="none" stroke="currentColor" stroke-width="1.9"/>
            <path d="M16 10.2l5-2.7v9l-5-2.7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
          </svg>
        </button>
        <button class="e75-icon-btn" id="btn-tune" title="Live Physics Tuning (T)" aria-label="Physics Tuning">
          <svg viewBox="0 0 24 24" class="e75-ic">
            <path d="M14.7 6.3a4.5 4.5 0 0 0-6.1 6.1L4 17a2.1 2.1 0 0 0 3 3l4.6-4.6a4.5 4.5 0 0 0 6.1-6.1l-2.6 2.6-3-3 2.6-2.6Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button class="e75-icon-btn is-active" id="btn-weather" title="Rain & Mist (F)" aria-label="Toggle Rain and Mist">
          <svg viewBox="0 0 24 24" class="e75-ic">
            <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6-1.4A3.8 3.8 0 0 0 6.5 14.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
            <path d="M8.5 18l-1 2.5M12.5 18l-1 2.5M16.5 18l-1 2.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
          </svg>
        </button>
        <button class="e75-icon-btn" id="btn-mute" title="Audio On / Mute (M)" aria-label="Toggle Audio">
          <svg viewBox="0 0 24 24" class="e75-ic" id="ic-audio-on">
            <path d="M11 5L6.5 9H3v6h3.5L11 19V5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
            <path d="M15.5 8.8a4.8 4.8 0 0 1 0 6.4M18.6 6.2a8.5 8.5 0 0 1 0 11.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
          </svg>
          <svg viewBox="0 0 24 24" class="e75-ic is-hidden" id="ic-audio-off">
            <path d="M11 5L6.5 9H3v6h3.5L11 19V5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
            <path d="M16 9l5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
        <button class="e75-icon-btn" id="btn-mobile" title="Toggle Mobile Touch Controls" aria-label="Toggle Mobile Controls">
          <svg viewBox="0 0 24 24" class="e75-ic">
            <rect x="6.5" y="2.8" width="11" height="18.4" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.9"/>
            <line x1="10.5" y1="18" x2="13.5" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
      </nav>

      <!-- Forza Horizon 4 Floating Top-Right Tachometer & Speedometer (NO box/card!) -->
      <section class="fh4-hud" aria-label="Speedometer">
        <svg class="fh4-svg" viewBox="0 0 220 144" overflow="visible">
          <defs>
            <filter id="fh4-glow-w" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="2.4" result="blur"/>
              <feMerge>
                <feMergeNode in="blur"/>
                <feMergeNode in="SourceGraphic"/>
              </feMerge>
            </filter>
            <filter id="fh4-glow-r" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="3.0" result="blur"/>
              <feMerge>
                <feMergeNode in="blur"/>
                <feMergeNode in="SourceGraphic"/>
              </feMerge>
            </filter>
          </defs>

          <!-- Faint base track & static redline zone underlay -->
          <path d="${fullArcPath}" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="5.5" stroke-linecap="butt" />
          <path d="${redZonePath}" fill="none" stroke="rgba(255,36,56,0.42)" stroke-width="5.5" stroke-linecap="butt" />

          <!-- Dynamic White RPM Progress Arc (0..7500) -->
          <path
            id="fh4-arc-white"
            d="${whiteZonePath}"
            fill="none"
            stroke="#ffffff"
            stroke-width="6.2"
            stroke-linecap="butt"
            stroke-dasharray="${this.whiteArcTotalLen.toFixed(2)}"
            stroke-dashoffset="${this.whiteArcTotalLen.toFixed(2)}"
          />

          <!-- Dynamic Crimson Redline Progress Arc (7500..9000) -->
          <path
            id="fh4-arc-red"
            d="${redZonePath}"
            fill="none"
            stroke="#ff2438"
            stroke-width="6.8"
            stroke-linecap="butt"
            filter="url(#fh4-glow-r)"
            stroke-dasharray="${this.redArcTotalLen.toFixed(2)}"
            stroke-dashoffset="${this.redArcTotalLen.toFixed(2)}"
          />

          <!-- Crisp radial FH4 ticks & 1..9 numerals -->
          <g class="fh4-ticks">${ticksMarkup}</g>

          <!-- Sharp Glowing Needle Tip riding the exact RPM angle -->
          <g id="fh4-needle" transform="rotate(${START_DEG} ${CX} ${CY})">
            <polygon
              class="fh4-needle-tip"
              points="${CX + ARC_R - 11},${CY} ${CX + ARC_R + 7.5},${CY - 2.3} ${CX + ARC_R + 7.5},${CY + 2.3}"
              fill="#ffffff"
              filter="url(#fh4-glow-w)"
            />
          </g>
        </svg>

        <!-- Center Digital Speed Readout -->
        <div class="fh4-center">
          <div class="fh4-speed" id="e75-speed">0</div>
          <div class="fh4-unit">KM/H</div>
        </div>

        <!-- Bottom-Arc Gear Badge + Minimal ABS / DRIFT Status Micro-Indicators -->
        <div class="fh4-bottom-row">
          <span class="fh4-ind fh4-ind-abs" id="fh4-abs">ABS</span>
          <div class="fh4-gear-badge" id="fh4-gear-badge">
            <span id="e75-gear">1</span>
          </div>
          <span class="fh4-ind fh4-ind-drift" id="fh4-drift">DRIFT</span>
        </div>
      </section>

      <!-- Collapsible Live Physics Tuning Drawer (T) -->
      <aside class="e75-tuning-drawer" id="e75-drawer">
        <div class="e75-drawer-header">
          <span>LIVE CHASSIS & ATMOSPHERE SETUP</span>
          <button class="e75-reset-tune" id="btn-tune-defaults">DEFAULTS</button>
        </div>
        <div class="e75-sliders" id="e75-sliders"></div>
        <div class="e75-controls-hint">
          <span><b>WASD</b> Drive</span>
          <span><b>SPACE</b> Drift</span>
          <span><b>R</b> Recover</span>
          <span><b>⇧R</b> Restart</span>
          <span><b>Q / E</b> Shift</span>
        </div>
      </aside>

      <!-- CPM2 Mobile Controls: Bottom-Left Sleek Translucent Steering Arrows (< and >) -->
      <div class="cpm2-steer-cluster" aria-label="Steering Controls">
        <button class="cpm2-touch-zone cpm2-steer-btn" data-control="left" type="button" aria-label="Steer Left">
          <svg viewBox="0 0 88 74" class="cpm2-arrow-svg">
            <path
              d="M78 12 L34 12 L8 37 L34 62 L78 62 L56 37 Z"
              fill="rgba(255,255,255,0.12)"
              stroke="rgba(255,255,255,0.88)"
              stroke-width="2.4"
              stroke-linejoin="round"
            />
            <path
              d="M42 23 L26 37 L42 51"
              fill="none"
              stroke="rgba(255,255,255,0.92)"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>

        <button class="cpm2-touch-zone cpm2-steer-btn" data-control="right" type="button" aria-label="Steer Right">
          <svg viewBox="0 0 88 74" class="cpm2-arrow-svg">
            <path
              d="M10 12 L54 12 L80 37 L54 62 L10 62 L32 37 Z"
              fill="rgba(255,255,255,0.12)"
              stroke="rgba(255,255,255,0.88)"
              stroke-width="2.4"
              stroke-linejoin="round"
            />
            <path
              d="M46 23 L62 37 L46 51"
              fill="none"
              stroke="rgba(255,255,255,0.92)"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </div>

      <!-- CPM2 Mobile Controls: Bottom-Right Pedals (True Analog Gas Slider + Ribbed Brake + (P) Handbrake) -->
      <div class="cpm2-pedal-cluster" aria-label="Pedal Controls">
        <div class="cpm2-left-stack">
          <button class="cpm2-touch-zone cpm2-handbrake-btn" data-control="handbrake" type="button" aria-label="Handbrake">
            <svg viewBox="0 0 64 64" class="cpm2-hb-svg">
              <circle cx="32" cy="32" r="22" fill="rgba(16,20,28,0.36)" stroke="rgba(255,255,255,0.88)" stroke-width="2.4"/>
              <path d="M10.5 18 A25.5 25.5 0 0 0 10.5 46" fill="none" stroke="rgba(255,255,255,0.86)" stroke-width="2.6" stroke-linecap="round"/>
              <path d="M53.5 18 A25.5 25.5 0 0 1 53.5 46" fill="none" stroke="rgba(255,255,255,0.86)" stroke-width="2.6" stroke-linecap="round"/>
              <text x="32" y="33.5" text-anchor="middle" dominant-baseline="central" class="cpm2-hb-p">P</text>
            </svg>
          </button>

          <button class="cpm2-touch-zone cpm2-brake-btn" data-control="backward" type="button" aria-label="Brake">
            <svg viewBox="0 0 96 86" class="cpm2-brake-svg">
              <defs>
                <linearGradient id="cpm2-metal-b" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stop-color="#f2f6fc" stop-opacity="0.72"/>
                  <stop offset="45%" stop-color="#9aa7b8" stop-opacity="0.48"/>
                  <stop offset="100%" stop-color="#cfd8e6" stop-opacity="0.65"/>
                </linearGradient>
              </defs>
              <path
                d="M12 10 Q12 4 19 4 L77 4 Q84 4 84 10 L90 70 Q90 80 80 80 L16 80 Q6 80 6 70 Z"
                fill="url(#cpm2-metal-b)"
                stroke="rgba(255,255,255,0.9)"
                stroke-width="2.2"
              />
              <rect x="16" y="13" width="64" height="58" rx="6" fill="rgba(12,16,24,0.48)" stroke="rgba(255,255,255,0.35)" stroke-width="1.2"/>
              <rect x="22" y="20" width="52" height="5" rx="2.5" fill="rgba(255,255,255,0.82)"/>
              <rect x="22" y="31" width="52" height="5" rx="2.5" fill="rgba(255,255,255,0.82)"/>
              <rect x="22" y="42" width="52" height="5" rx="2.5" fill="rgba(255,255,255,0.82)"/>
              <rect x="22" y="53" width="52" height="5" rx="2.5" fill="rgba(255,255,255,0.82)"/>
              <circle cx="19" cy="11" r="2.2" fill="rgba(255,255,255,0.85)"/>
              <circle cx="77" cy="11" r="2.2" fill="rgba(255,255,255,0.85)"/>
              <circle cx="16" cy="73" r="2.2" fill="rgba(255,255,255,0.85)"/>
              <circle cx="80" cy="73" r="2.2" fill="rgba(255,255,255,0.85)"/>
            </svg>
          </button>
        </div>

        <!-- True Vertical Analog Accelerator Pedal (slide thumb up for 0.15 -> 1.00 continuous throttle) -->
        <button class="cpm2-touch-zone cpm2-gas-btn" id="cpm2-gas-pedal" type="button" aria-label="Analog Accelerator Pedal">
          <svg viewBox="0 0 68 152" class="cpm2-gas-svg" id="cpm2-gas-svg">
            <defs>
              <linearGradient id="cpm2-metal-g" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#f5f8ff" stop-opacity="0.74"/>
                <stop offset="45%" stop-color="#9ca9bc" stop-opacity="0.46"/>
                <stop offset="100%" stop-color="#d5dfed" stop-opacity="0.68"/>
              </linearGradient>
              <!-- Vertical fill gradient inside recessed grip channel: glowing white -> amber -> red at 90-100% -->
              <linearGradient id="cpm2-gas-fill-grad" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stop-color="#ffffff" stop-opacity="0.34"/>
                <stop offset="68%" stop-color="#ffffff" stop-opacity="0.58"/>
                <stop offset="86%" stop-color="#f5a623" stop-opacity="0.78"/>
                <stop offset="100%" stop-color="#ff2b3c" stop-opacity="0.92"/>
              </linearGradient>
              <clipPath id="cpm2-gas-channel-clip">
                <rect x="18" y="13" width="34" height="124" rx="5"/>
              </clipPath>
            </defs>

            <!-- Slender tapered sport accelerator plate -->
            <path
              d="M14 6 Q14 2 20 2 L54 2 Q62 2 62 10 L58 140 Q58 148 50 148 L16 148 Q10 148 10 140 Z"
              fill="url(#cpm2-metal-g)"
              stroke="rgba(255,255,255,0.92)"
              stroke-width="2.2"
            />
            <!-- Inner recessed grip channel -->
            <rect x="18" y="13" width="34" height="124" rx="5" fill="rgba(12,16,24,0.52)" stroke="rgba(255,255,255,0.34)" stroke-width="1.2"/>

            <!-- Real-time vertical analog throttle fill clipped inside channel -->
            <rect
              id="cpm2-gas-fill"
              x="18"
              y="${GAS_CHANNEL_BOTTOM}"
              width="34"
              height="0"
              fill="url(#cpm2-gas-fill-grad)"
              clip-path="url(#cpm2-gas-channel-clip)"
            />

            <!-- 9 ribbed metallic grip bars illuminated cleanly by thumb height -->
            <rect class="cpm2-gas-bar" data-bar-idx="8" x="23" y="21" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="7" x="23" y="34" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="6" x="23" y="47" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="5" x="23" y="60" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="4" x="23" y="73" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="3" x="23" y="86" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="2" x="23" y="99" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="1" x="23" y="112" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>
            <rect class="cpm2-gas-bar" data-bar-idx="0" x="23" y="125" width="24" height="4.5" rx="2.2" fill="rgba(255,255,255,0.55)"/>

            <!-- Top & bottom mounting bolts -->
            <circle cx="35" cy="8" r="2.2" fill="rgba(255,255,255,0.86)"/>
            <circle cx="34" cy="142" r="2.2" fill="rgba(255,255,255,0.86)"/>
          </svg>
        </button>
      </div>
    `;

    container.appendChild(this.root);

    this.speedEl = this.root.querySelector('#e75-speed')!;
    this.gearEl = this.root.querySelector('#e75-gear')!;
    this.gearBadgeEl = this.root.querySelector('#fh4-gear-badge')!;
    this.absIndEl = this.root.querySelector('#fh4-abs')!;
    this.driftIndEl = this.root.querySelector('#fh4-drift')!;
    this.whiteArcEl = this.root.querySelector('#fh4-arc-white')!;
    this.redArcEl = this.root.querySelector('#fh4-arc-red')!;
    this.needleGroupEl = this.root.querySelector('#fh4-needle')!;
    this.drawerEl = this.root.querySelector('#e75-drawer')!;

    this.btnSpawn = this.root.querySelector('#btn-spawn')!;
    this.btnCam = this.root.querySelector('#btn-cam')!;
    this.btnTune = this.root.querySelector('#btn-tune')!;
    this.btnWeather = this.root.querySelector('#btn-weather')!;
    this.btnMute = this.root.querySelector('#btn-mute')!;
    this.btnMobile = this.root.querySelector('#btn-mobile')!;

    this.gasBtn = this.root.querySelector('#cpm2-gas-pedal')!;
    this.gasSvg = this.root.querySelector('#cpm2-gas-svg')!;
    this.gasFillRect = this.root.querySelector('#cpm2-gas-fill')!;
    this.gasBars = Array.from(this.root.querySelectorAll<SVGRectElement>('.cpm2-gas-bar')).sort(
      (a, b) => Number(a.dataset.barIdx) - Number(b.dataset.barIdx)
    );

    this.loadingOverlay = this.root.querySelector('#e75-loading')!;
    this.loadingBar = this.root.querySelector('#e75-loading-bar')!;
    this.loadingText = this.root.querySelector('#e75-loading-status')!;

    const btnRecover = this.root.querySelector('#btn-recover') as HTMLButtonElement;

    this.btnSpawn.addEventListener('click', () => {
      this.handleSpawnToggle();
      this.btnSpawn.blur();
    });
    btnRecover.addEventListener('click', (e) => {
      if (e.shiftKey) {
        this.callbacks.onFullRestart();
      } else {
        this.callbacks.onRecoverInPlace();
      }
      btnRecover.blur();
    });
    this.btnCam.addEventListener('click', () => {
      this.handleCameraCycle();
      this.btnCam.blur();
    });
    this.btnTune.addEventListener('click', () => {
      this.toggleTuningDrawer();
      this.btnTune.blur();
    });
    this.btnWeather.addEventListener('click', () => {
      this.handleWeatherToggle();
      this.btnWeather.blur();
    });
    this.btnMute.addEventListener('click', () => {
      this.handleMuteToggle();
      this.btnMute.blur();
    });
    this.btnMobile.addEventListener('click', () => {
      this.setMobileMode(!this.mobileMode);
      this.btnMobile.blur();
    });

    this.bindTouchControls();
    this.bindAnalogGasPedal();
    this.buildSliders(initialTuning);
    this.setMobileMode(this.mobileMode);
  }

  private updateGasVisual(throttle: number): void {
    const t = Math.max(0, Math.min(1, throttle));
    this.currentGasValue = t;

    const fillH = t * GAS_CHANNEL_HEIGHT;
    const fillY = GAS_CHANNEL_BOTTOM - fillH;
    this.gasFillRect.setAttribute('y', fillY.toFixed(1));
    this.gasFillRect.setAttribute('height', fillH.toFixed(1));

    const isPressed = t > 0.001;
    this.gasBtn.classList.toggle('is-pressed', isPressed);
    this.gasBtn.classList.toggle('is-full-throttle', t >= 0.90);

    // Subtle progressive physical tilt & brightness tracking real analog throttle
    const opacity = isPressed ? 0.56 + t * 0.38 : 0.48;
    const tiltDeg = t * 15;
    const scale = 1 - t * 0.06;
    this.gasBtn.style.opacity = opacity.toFixed(2);
    this.gasBtn.style.transform = isPressed
      ? `perspective(260px) rotateX(${tiltDeg.toFixed(1)}deg) scale(${scale.toFixed(3)})`
      : '';

    const barCount = this.gasBars.length;
    for (let i = 0; i < barCount; i++) {
      const bar = this.gasBars[i];
      const barFrac = (i + 0.5) / barCount;
      if (isPressed && t >= barFrac - 0.05) {
        if (barFrac >= 0.88 && t >= 0.90) {
          bar.setAttribute('fill', '#ff3444');
        } else if (barFrac >= 0.72 && t >= 0.74) {
          bar.setAttribute('fill', '#f7b238');
        } else {
          bar.setAttribute('fill', '#ffffff');
        }
      } else {
        bar.setAttribute('fill', 'rgba(255,255,255,0.48)');
      }
    }
  }

  private computeGasFromClientY(clientY: number): number {
    const rect = this.gasSvg.getBoundingClientRect();
    const h = Math.max(1, rect.height);
    // 0 at bottom rim -> 1 near top 8% so sliding near or past the top cleanly hits full 1.0
    const raw = (rect.bottom - clientY) / (h * 0.92);
    const clamped = Math.max(0, Math.min(1, raw));
    // Touching near the very bottom gives light ~0.15 cruising throttle
    return Math.max(0.15, Math.min(1.0, 0.15 + clamped * 0.85));
  }

  private bindAnalogGasPedal(): void {
    const applyPointerThrottle = (clientY: number): void => {
      const val = this.computeGasFromClientY(clientY);
      this.updateGasVisual(val);
      this.callbacks.onVirtualThrottle(val);
    };

    const releaseGas = (pointerId?: number): void => {
      if (this.gasPointerId === null) return;
      if (pointerId !== undefined && pointerId !== this.gasPointerId) return;
      this.gasPointerId = null;
      this.updateGasVisual(0);
      this.callbacks.onVirtualThrottle(0);
    };

    this.gasBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.gasPointerId !== null) return;
      this.gasPointerId = e.pointerId;
      try {
        this.gasBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events without capture
      }
      applyPointerThrottle(e.clientY);
    });

    this.gasBtn.addEventListener('pointermove', (e) => {
      if (this.gasPointerId !== e.pointerId) return;
      e.preventDefault();
      applyPointerThrottle(e.clientY);
    });

    this.gasBtn.addEventListener('pointerup', (e) => {
      e.preventDefault();
      releaseGas(e.pointerId);
    });

    this.gasBtn.addEventListener('pointercancel', (e) => {
      releaseGas(e.pointerId);
    });

    this.gasBtn.addEventListener('lostpointercapture', (e) => {
      releaseGas(e.pointerId);
    });

    this.gasBtn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private bindTouchControls(): void {
    const pads = this.root.querySelectorAll<HTMLButtonElement>('.cpm2-touch-zone[data-control]');

    pads.forEach((pad) => {
      const control = pad.dataset.control as VirtualControlKey;
      const pointerSet = this.activePointers.get(control);
      if (!pointerSet) return;

      const syncPad = (): void => {
        const pressed = pointerSet.size > 0;
        pad.classList.toggle('is-pressed', pressed);
        this.callbacks.onVirtualControl(control, pressed);
      };

      const releasePointer = (e: PointerEvent): void => {
        if (pointerSet.delete(e.pointerId)) {
          syncPad();
        }
      };

      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          pad.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic events
        }
        pointerSet.add(e.pointerId);
        syncPad();
      });

      pad.addEventListener('pointerup', (e) => {
        e.preventDefault();
        releasePointer(e);
      });

      pad.addEventListener('pointercancel', (e) => {
        releasePointer(e);
      });

      pad.addEventListener('lostpointercapture', (e) => {
        releasePointer(e);
      });

      pad.addEventListener('contextmenu', (e) => e.preventDefault());
    });

    window.addEventListener('blur', () => {
      this.releaseAllTouchControls();
    });
  }

  private releaseAllTouchControls(): void {
    for (const [control, set] of this.activePointers.entries()) {
      if (set.size > 0) {
        set.clear();
        this.callbacks.onVirtualControl(control, false);
      }
    }
    this.root.querySelectorAll('.cpm2-touch-zone.is-pressed').forEach((el) => {
      el.classList.remove('is-pressed');
    });
    if (this.gasPointerId !== null || this.currentGasValue > 0) {
      this.gasPointerId = null;
      this.updateGasVisual(0);
      this.callbacks.onVirtualThrottle(0);
    }
  }

  public setMobileMode(enabled: boolean): void {
    this.mobileMode = enabled;
    this.root.classList.toggle('is-mobile-ui', enabled);
    this.btnMobile.classList.toggle('is-active', enabled);
    this.btnMobile.title = enabled ? 'Mobile Controls: ON' : 'Toggle Mobile Touch Controls';
    if (!enabled) {
      this.releaseAllTouchControls();
    }
  }

  private buildSliders(initial: PhysicsTuningParams): void {
    const defaults: PhysicsTuningParams = { ...initial };
    const current: PhysicsTuningParams = { ...initial };

    const specs: {
      key: keyof PhysicsTuningParams;
      label: string;
      min: number;
      max: number;
      step: number;
      format: (v: number) => string;
    }[] = [
      {
        key: 'suspensionStiffness',
        label: 'Suspension Stiffness',
        min: 28,
        max: 90,
        step: 1,
        format: (v) => `${v.toFixed(0)} N/mm`,
      },
      {
        key: 'dampingCompression',
        label: 'Bump / Rebound Damping',
        min: 2.5,
        max: 11.0,
        step: 0.2,
        format: (v) => `${v.toFixed(1)}`,
      },
      {
        key: 'frontGrip',
        label: 'Front Tire Grip',
        min: 1.8,
        max: 4.2,
        step: 0.05,
        format: (v) => `${v.toFixed(2)} μ`,
      },
      {
        key: 'rearGrip',
        label: 'Rear Tire Grip',
        min: 1.7,
        max: 4.2,
        step: 0.05,
        format: (v) => `${v.toFixed(2)} μ`,
      },
      {
        key: 'brakeBias',
        label: 'Front Brake Bias',
        min: 0.45,
        max: 0.80,
        step: 0.01,
        format: (v) => `${Math.round(v * 100)}% F`,
      },
      {
        key: 'enginePower',
        label: '13B-REW Power Output',
        min: 0.70,
        max: 1.50,
        step: 0.05,
        format: (v) => `${Math.round(v * 280)} PS`,
      },
      {
        key: 'fogDensity',
        label: 'Mountain Mist Density',
        min: 0.0010,
        max: 0.0080,
        step: 0.0002,
        format: (v) => `${(v * 1000).toFixed(1)}`,
      },
    ];

    const host = this.root.querySelector('#e75-sliders')!;
    const inputs = new Map<
      keyof PhysicsTuningParams,
      { input: HTMLInputElement; valEl: HTMLElement; fmt: (v: number) => string }
    >();

    for (const sp of specs) {
      const row = document.createElement('div');
      row.className = 'e75-slider-row';
      row.innerHTML = `
        <div class="e75-slider-top">
          <span>${sp.label}</span>
          <span class="e75-slider-val">${sp.format(current[sp.key])}</span>
        </div>
        <input type="range" min="${sp.min}" max="${sp.max}" step="${sp.step}" value="${current[sp.key]}" />
      `;
      const input = row.querySelector('input')!;
      const valEl = row.querySelector('.e75-slider-val') as HTMLElement;

      input.addEventListener('input', () => {
        const val = parseFloat(input.value);
        current[sp.key] = val;
        if (sp.key === 'dampingCompression') {
          current.dampingRelaxation = +(val * 1.1).toFixed(2);
        }
        valEl.textContent = sp.format(val);
        this.callbacks.onTuningChange({ ...current });
      });

      host.appendChild(row);
      inputs.set(sp.key, { input, valEl, fmt: sp.format });
    }

    const resetBtn = this.root.querySelector('#btn-tune-defaults') as HTMLButtonElement;
    resetBtn.addEventListener('click', () => {
      Object.assign(current, defaults);
      for (const [k, item] of inputs.entries()) {
        item.input.value = String(current[k]);
        item.valEl.textContent = item.fmt(current[k]);
      }
      this.callbacks.onTuningChange({ ...current });
      resetBtn.blur();
    });
  }

  public handleSpawnToggle(): void {
    const dir = this.callbacks.onToggleSpawn();
    const ic = this.root.querySelector('#ic-spawn') as SVGElement;
    if (dir === 'uphill') {
      ic.classList.remove('is-downhill');
      this.btnSpawn.title = 'Direction: UPHILL (U to switch)';
    } else {
      ic.classList.add('is-downhill');
      this.btnSpawn.title = 'Direction: DOWNHILL (U to switch)';
    }
  }

  public handleCameraCycle(): void {
    const camName = this.callbacks.onCycleCamera();
    this.btnCam.title = `Camera: ${camName} (C)`;
  }

  public toggleTuningDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
    this.drawerEl.classList.toggle('is-open', this.drawerOpen);
    this.btnTune.classList.toggle('is-active', this.drawerOpen);
  }

  public handleWeatherToggle(): void {
    const heavy = this.callbacks.onToggleWeather();
    this.btnWeather.classList.toggle('is-active', heavy);
    this.btnWeather.title = heavy ? 'Rain & Mist: ON (F)' : 'Rain & Mist: CLEAR (F)';
  }

  public handleMuteToggle(): void {
    const muted = this.callbacks.onToggleMute();
    this.btnMute.classList.toggle('is-muted', muted);
    this.btnMute.title = muted ? 'Audio: MUTED (M)' : 'Audio: ON (M)';
    this.root.querySelector('#ic-audio-on')?.classList.toggle('is-hidden', muted);
    this.root.querySelector('#ic-audio-off')?.classList.toggle('is-hidden', !muted);
  }

  public setLoadingProgress(status: string, percent: number): void {
    this.loadingText.textContent = status;
    this.loadingBar.style.width = `${Math.max(5, Math.min(100, percent))}%`;
  }

  public hideLoading(): void {
    this.loadingOverlay.classList.add('is-hidden');
  }

  public updateTelemetry(t: VehicleTelemetry): void {
    this.speedEl.textContent = String(Math.round(t.speedKmh));

    // Exact 1:1 9,000 RPM RX-7 FD3S tachometer mapping (crimson redline starts at 8,000 RPM)
    const displayRpm = Math.max(0, Math.min(DIAL_MAX_RPM, t.rpm));

    const whiteFrac = Math.min(1, displayRpm / REDLINE_RPM);
    this.whiteArcEl.style.strokeDashoffset = (this.whiteArcTotalLen * (1 - whiteFrac)).toFixed(2);

    const redFrac =
      displayRpm > REDLINE_RPM
        ? Math.min(1, (displayRpm - REDLINE_RPM) / (DIAL_MAX_RPM - REDLINE_RPM))
        : 0;
    this.redArcEl.style.strokeDashoffset = (this.redArcTotalLen * (1 - redFrac)).toFixed(2);

    const needleDeg = START_DEG + (displayRpm / DIAL_MAX_RPM) * SWEEP_DEG;
    this.needleGroupEl.setAttribute('transform', `rotate(${needleDeg.toFixed(1)} ${CX} ${CY})`);

    const inRedline = displayRpm >= REDLINE_RPM;
    this.needleGroupEl.classList.toggle('is-redline', inRedline);
    this.gearBadgeEl.classList.toggle('is-redline', inRedline);

    const gearText = t.gear === -1 ? 'R' : t.gear === 0 ? 'N' : String(t.gear);
    this.gearEl.textContent = gearText;

    const absActive = t.brake > 0.14 && t.speedKmh > 10;
    const driftActive = t.handbrake > 0.15 || (t.lateralSlip > 0.34 && t.speedKmh > 18);
    this.absIndEl.classList.toggle('is-lit', absActive);
    this.driftIndEl.classList.toggle('is-lit', driftActive);
  }
}
