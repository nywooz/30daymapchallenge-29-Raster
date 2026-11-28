/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Download,
  Eye,
  Grid3X3,
  HelpCircle,
  Layers,
  MapPinOff,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Upload,
  Waves,
  Wind,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

// ============================================================================
// TYPES & CONSTANTS
// ============================================================================

type PresetId = 'wind' | 'jet' | 'ocean' | 'custom';

interface RasterBounds {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

interface RasterField {
  id: PresetId;
  label: string;
  unit: string;
  width: number;
  height: number;
  bounds: RasterBounds;
  u: Float32Array;
  v: Float32Array;
  speed: Float32Array;
  maxSpeed: number;
  wrapsLongitude: boolean;
  isOceanMasked: boolean;
}

interface CameraState {
  lon: number;
  lat: number;
  zoom: number;
}

interface SampleInspection {
  lon: number;
  lat: number;
  col: number;
  row: number;
  uInterp: number;
  vInterp: number;
  speedInterp: number;
  bearingDeg: number;
  uCell: number;
  vCell: number;
  speedCell: number;
  isLand: boolean;
  inBounds: boolean;
}

interface TourStep {
  id: string;
  targetId: string | null;
  title: string;
  description: string;
  details: string[];
  hint: string;
  durationMs: number;
  ensurePanelOpen?: boolean;
  demoAction?:
    | 'switch-jet'
    | 'switch-ocean'
    | 'show-raster'
    | 'switch-wind'
    | 'pin-probe'
    | 'zoom-preview'
    | 'reset-view';
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const GRID_W = 360;
const GRID_H = 180;
const COLOR_BUCKETS = 16;

// Accessible perceptually-ordered scientific ramp:
// Deep Teal -> Cyan -> Emerald -> Amber -> Coral -> Magenta -> Ice White
const RAMP_STOPS: [number, number, number, number][] = [
  [0.0, 12, 74, 110],     // Deep ocean teal
  [0.18, 6, 182, 212],    // Calibrated cyan
  [0.36, 34, 211, 238],   // Bright cyan
  [0.52, 52, 211, 153],   // Emerald
  [0.68, 245, 158, 11],   // Telemetry amber
  [0.84, 244, 63, 94],    // Coral / crimson
  [0.94, 232, 121, 249],  // Magenta
  [1.0, 248, 250, 252],   // Ice white jet core
];

function sampleRampRGB(tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  for (let i = 0; i < RAMP_STOPS.length - 1; i++) {
    const a = RAMP_STOPS[i];
    const b = RAMP_STOPS[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        Math.round(a[1] + (b[1] - a[1]) * f),
        Math.round(a[2] + (b[2] - a[2]) * f),
        Math.round(a[3] + (b[3] - a[3]) * f),
      ];
    }
  }
  const last = RAMP_STOPS[RAMP_STOPS.length - 1];
  return [last[1], last[2], last[3]];
}

const BUCKET_STYLES: string[] = Array.from({ length: COLOR_BUCKETS }, (_, i) => {
  const t = (i + 0.5) / COLOR_BUCKETS;
  const [r, g, b] = sampleRampRGB(t);
  const alpha = (0.52 + t * 0.45).toFixed(2);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
});

const BUCKET_PIXEL_STYLES: string[] = Array.from({ length: COLOR_BUCKETS }, (_, i) => {
  const t = (i + 0.5) / COLOR_BUCKETS;
  const [r, g, b] = sampleRampRGB(t);
  const alpha = (0.42 + t * 0.26).toFixed(2);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
});

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// ============================================================================
// EMBEDDED CONTINENTAL POLYGONS (ZERO EXTERNAL DEPENDENCIES)
// ============================================================================

const LAND_POLYGONS: [number, number][][] = [
  // North America + Central America
  [
    [-168, 65], [-162, 70], [-150, 70], [-136, 69], [-125, 71], [-110, 72],
    [-95, 71], [-83, 70], [-78, 63], [-80, 56], [-78, 52], [-66, 60],
    [-56, 52], [-60, 46], [-67, 45], [-70, 42], [-75, 39], [-76, 35],
    [-81, 31], [-80, 25], [-82, 26], [-83, 29], [-89, 30], [-97, 26],
    [-96, 19], [-90, 21], [-87, 21], [-88, 16], [-84, 15], [-83, 10],
    [-78, 8], [-80, 8], [-85, 10], [-92, 14], [-105, 19], [-110, 24],
    [-114, 31], [-117, 32], [-122, 37], [-124, 42], [-125, 49], [-131, 55],
    [-139, 59], [-150, 60], [-158, 56], [-164, 55], [-166, 60], [-168, 65],
  ],
  // Greenland
  [
    [-55, 60], [-52, 68], [-60, 76], [-45, 82], [-20, 81], [-18, 74],
    [-24, 70], [-36, 65], [-44, 60], [-55, 60],
  ],
  // Cuba / Hispaniola (simplified)
  [[-85, 22], [-74, 20], [-74, 21], [-84, 23], [-85, 22]],
  // South America
  [
    [-78, 9], [-75, 11], [-71, 12], [-63, 10], [-52, 5], [-49, 0],
    [-35, -6], [-38, -13], [-40, -21], [-48, -26], [-53, -34], [-58, -38],
    [-65, -43], [-68, -52], [-66, -55], [-74, -53], [-75, -46], [-72, -37],
    [-71, -28], [-70, -18], [-77, -12], [-81, -5], [-79, 2], [-78, 9],
  ],
  // British Isles
  [[-6, 50], [-5, 55], [-2, 58], [1, 53], [1, 51], [-6, 50]],
  [[-10, 52], [-9, 55], [-6, 54], [-7, 52], [-10, 52]],
  // Europe + Eurasia + SE Asia
  [
    [-9, 37], [-9, 43], [-2, 43], [-4, 48], [2, 51], [8, 54], [9, 57],
    [12, 55], [14, 54], [20, 55], [22, 60], [18, 63], [12, 65], [18, 70],
    [28, 71], [32, 69], [42, 67], [55, 69], [68, 72], [85, 74], [105, 76],
    [125, 73], [150, 71], [178, 67], [172, 62], [160, 59], [162, 54],
    [156, 51], [142, 55], [140, 48], [135, 43], [129, 40], [128, 35],
    [126, 38], [121, 39], [122, 31], [118, 24], [108, 21], [109, 12],
    [104, 10], [103, 2], [100, 6], [98, 15], [92, 22], [86, 20],
    [80, 13], [77, 8], [72, 20], [67, 24], [58, 25], [56, 23],
    [59, 22], [53, 16], [44, 13], [41, 20], [35, 29], [36, 36],
    [27, 37], [24, 38], [22, 37], [19, 40], [14, 45], [16, 40],
    [12, 42], [9, 44], [3, 43], [-1, 38], [-5, 36], [-9, 37],
  ],
  // Africa
  [
    [-6, 36], [10, 37], [15, 32], [25, 32], [33, 31], [39, 21],
    [43, 12], [51, 12], [45, 2], [40, -10], [35, -24], [28, -33],
    [18, -35], [14, -22], [12, -6], [9, 4], [2, 6], [-8, 5],
    [-17, 15], [-16, 22], [-10, 30], [-6, 36],
  ],
  // Madagascar
  [[44, -25], [47, -25], [50, -15], [49, -12], [44, -18], [44, -25]],
  // Japan
  [[130, 32], [135, 34], [141, 38], [145, 44], [141, 45], [139, 39], [132, 35], [130, 32]],
  // Borneo & Sumatra & Java & New Guinea (Maritime Continent)
  [[95, 5], [104, -1], [106, -6], [102, -4], [95, 5]],
  [[109, -3], [118, -3], [118, 5], [112, 4], [109, -3]],
  [[131, -2], [141, -3], [150, -9], [143, -9], [134, -5], [131, -2]],
  // Australia
  [
    [114, -22], [122, -17], [130, -12], [136, -12], [136, -15], [141, -16],
    [143, -11], [147, -19], [153, -26], [150, -37], [142, -38], [136, -35],
    [129, -32], [121, -34], [115, -34], [114, -27], [114, -22],
  ],
  // New Zealand
  [[167, -46], [174, -41], [178, -37], [173, -35], [171, -42], [167, -46]],
  // Antarctica
  [
    [-180, -72], [-150, -76], [-120, -74], [-90, -72], [-60, -64], [-55, -72],
    [-20, -71], [10, -70], [45, -68], [80, -67], [120, -67], [155, -70],
    [175, -73], [180, -72], [180, -90], [-180, -90], [-180, -72],
  ],
];

function pointInPolygon(lon: number, lat: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isPointOnLand(lon: number, lat: number): boolean {
  if (lat < -82) return true;
  for (let p = 0; p < LAND_POLYGONS.length; p++) {
    if (pointInPolygon(lon, lat, LAND_POLYGONS[p])) return true;
  }
  return false;
}

function buildLandMask(width: number, height: number): {
  mask: Uint8Array;
  gradX: Float32Array;
  gradY: Float32Array;
  smoothLand: Float32Array;
} {
  const n = width * height;
  const mask = new Uint8Array(n);
  const cellW = 360 / width;
  const cellH = 180 / height;

  for (let r = 0; r < height; r++) {
    const lat = 90 - (r + 0.5) * cellH;
    for (let c = 0; c < width; c++) {
      const lon = -180 + (c + 0.5) * cellW;
      mask[r * width + c] = isPointOnLand(lon, lat) ? 1 : 0;
    }
  }

  // Smooth land field (3 passes of 3x3 box blur) for coastal deflection gradients
  let cur = new Float32Array(n);
  let nxt = new Float32Array(n);
  for (let i = 0; i < n; i++) cur[i] = mask[i];

  for (let pass = 0; pass < 4; pass++) {
    for (let r = 0; r < height; r++) {
      const rUp = Math.max(0, r - 1);
      const rDn = Math.min(height - 1, r + 1);
      for (let c = 0; c < width; c++) {
        const cL = (c - 1 + width) % width;
        const cR = (c + 1) % width;
        const sum =
          cur[rUp * width + cL] +
          cur[rUp * width + c] +
          cur[rUp * width + cR] +
          cur[r * width + cL] +
          cur[r * width + c] +
          cur[r * width + cR] +
          cur[rDn * width + cL] +
          cur[rDn * width + c] +
          cur[rDn * width + cR];
        nxt[r * width + c] = sum / 9;
      }
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }

  // Gradient pointing AWAY from land (into ocean)
  const gradX = new Float32Array(n);
  const gradY = new Float32Array(n);
  for (let r = 0; r < height; r++) {
    const rUp = Math.max(0, r - 1);
    const rDn = Math.min(height - 1, r + 1);
    for (let c = 0; c < width; c++) {
      const cL = (c - 1 + width) % width;
      const cR = (c + 1) % width;
      // Note: rUp is North (+lat), rDn is South (-lat)
      const dLandDLon = (cur[r * width + cR] - cur[r * width + cL]) * 0.5;
      const dLandDLat = (cur[rUp * width + c] - cur[rDn * width + c]) * 0.5;
      gradX[r * width + c] = -dLandDLon;
      gradY[r * width + c] = -dLandDLat;
    }
  }

  return { mask, gradX, gradY, smoothLand: cur };
}

// ============================================================================
// PROCEDURAL GEOPHYSICAL RASTER FIELD GENERATORS
// ============================================================================

function gaussian(x: number, mu: number, sigma: number): number {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

function generateAtmosphericWindField(landMask: Uint8Array): RasterField {
  const u = new Float32Array(GRID_W * GRID_H);
  const v = new Float32Array(GRID_W * GRID_H);
  const speed = new Float32Array(GRID_W * GRID_H);
  let maxSpeed = 0;

  for (let r = 0; r < GRID_H; r++) {
    const lat = 90 - (r + 0.5);
    const absLat = Math.abs(lat);
    const latRad = lat * DEG2RAD;
    const hemi = lat >= 0 ? 1 : -1;

    for (let c = 0; c < GRID_W; c++) {
      const lon = -180 + (c + 0.5);
      const lonRad = lon * DEG2RAD;
      const idx = r * GRID_W + c;

      // 1. Zonal wind belts: Trades (0-28°), Westerlies (28-64°), Polar Easterlies (>64°)
      const itczLat = 5.5 * Math.sin(lonRad * 1.0 - 0.5) + 2.5;
      const dItcz = lat - itczLat;

      const tradeCore = -12.5 * gaussian(absLat, 15, 11);
      const westerlyCore =
        24.0 * gaussian(lat, 44 + 4.5 * Math.sin(lonRad * 4 + 0.4), 11.5) +
        28.5 * gaussian(lat, -48 + 3.5 * Math.cos(lonRad * 5 - 0.3), 10.5);
      const polarEasterly = -9.5 * gaussian(absLat, 74, 8.5);

      let uVal = tradeCore + westerlyCore + polarEasterly;

      // 2. Rossby wave meridional meanders + subtropical storm tracks
      const rossby4 = Math.sin(4 * lonRad + 0.6 * Math.cos(latRad * 2));
      const rossby5 = Math.cos(5 * lonRad - 0.9);
      const midLatBand = gaussian(absLat, 45, 16);

      let vVal =
        midLatBand * (9.5 * rossby4 + 4.8 * rossby5) -
        hemi * 4.2 * gaussian(Math.abs(dItcz), 11, 8.5); // Hadley convergence

      // 3. Subtropical anticyclones (Azores High, N. Pacific High, S. Atlantic/Pacific Highs)
      const gyres: [number, number, number, number][] = [
        [-36, 32, 1.0, 9.0],   // Azores High (clockwise)
        [-144, 34, 1.0, 9.5],  // North Pacific High
        [-24, -27, -1.0, 8.5], // South Atlantic High (counter-clockwise)
        [-115, -29, -1.0, 9.0],// South Pacific High
        [75, -28, -1.0, 8.0],  // Mascarene High
        [-35, 61, -1.0, 10.5], // Icelandic Low (counter-clockwise)
        [-170, 56, -1.0, 11.0],// Aleutian Low
      ];

      for (let g = 0; g < gyres.length; g++) {
        const [gLon, gLat, sense, amp] = gyres[g];
        let dLon = lon - gLon;
        if (dLon > 180) dLon -= 360;
        if (dLon < -180) dLon += 360;
        const dLat = lat - gLat;
        const distSq = (dLon / 28) ** 2 + (dLat / 15) ** 2;
        if (distSq < 9) {
          const w = amp * Math.exp(-distSq);
          // Anticyclone in NH: clockwise -> u ~ +dLat, v ~ -dLon
          uVal += sense * w * (dLat / 15);
          vVal += -sense * w * (dLon / 28);
        }
      }

      // 4. Somali / Indian Ocean Monsoon Jet
      const somali = gaussian(lon, 56, 14) * gaussian(lat, 11, 8);
      uVal += 10.5 * somali;
      vVal += 9.5 * somali;

      // 5. Land surface roughness attenuation
      const friction = landMask[idx] ? 0.72 : 1.0;
      uVal *= friction;
      vVal *= friction;

      const spd = Math.hypot(uVal, vVal);
      u[idx] = uVal;
      v[idx] = vVal;
      speed[idx] = spd;
      if (spd > maxSpeed) maxSpeed = spd;
    }
  }

  return {
    id: 'wind',
    label: 'Atmospheric Wind (Surface + Troposphere)',
    unit: 'm/s',
    width: GRID_W,
    height: GRID_H,
    bounds: { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 },
    u,
    v,
    speed,
    maxSpeed: Math.max(maxSpeed, 1),
    wrapsLongitude: true,
    isOceanMasked: false,
  };
}

function generateJetStreamField(): RasterField {
  const u = new Float32Array(GRID_W * GRID_H);
  const v = new Float32Array(GRID_W * GRID_H);
  const speed = new Float32Array(GRID_W * GRID_H);
  let maxSpeed = 0;

  for (let r = 0; r < GRID_H; r++) {
    const lat = 90 - (r + 0.5);
    for (let c = 0; c < GRID_W; c++) {
      const lon = -180 + (c + 0.5);
      const lonRad = lon * DEG2RAD;
      const idx = r * GRID_W + c;

      // Polar & Subtropical 250 hPa Jet axes with dynamic planetary Rossby waves
      const nhJetLat =
        39 + 8.5 * Math.sin(4 * lonRad - 0.5) + 3.5 * Math.cos(6 * lonRad + 1.1);
      const shJetLat =
        -47 + 6.0 * Math.sin(5 * lonRad + 0.8) + 2.5 * Math.cos(3 * lonRad);

      const nhCore =
        (52 + 15 * Math.cos(2 * lonRad + 0.9)) * gaussian(lat, nhJetLat, 6.2);
      const shCore =
        (50 + 10 * Math.sin(3 * lonRad - 0.4)) * gaussian(lat, shJetLat, 6.8);

      // Tropical Easterly Jet over Africa / Indian Ocean
      const tej =
        -26 * gaussian(lat, 8, 7.5) * gaussian(lon, 45, 55);

      const uVal = nhCore + shCore + tej + 4.5 * Math.cos(3 * lonRad) * gaussian(Math.abs(lat), 55, 14);

      // Tangent derivative of jet axis for v-component
      const dNhDLon =
        8.5 * 4 * Math.cos(4 * lonRad - 0.5) - 3.5 * 6 * Math.sin(6 * lonRad + 1.1);
      const dShDLon =
        6.0 * 5 * Math.cos(5 * lonRad + 0.8) - 2.5 * 3 * Math.sin(3 * lonRad);

      const vVal =
        nhCore * (dNhDLon / 48) +
        shCore * (dShDLon / 48) +
        8.0 * Math.sin(5 * lonRad) * gaussian(Math.abs(lat), 42, 15);

      const spd = Math.hypot(uVal, vVal);
      u[idx] = uVal;
      v[idx] = vVal;
      speed[idx] = spd;
      if (spd > maxSpeed) maxSpeed = spd;
    }
  }

  return {
    id: 'jet',
    label: 'Upper Jet Stream (250 hPa)',
    unit: 'm/s',
    width: GRID_W,
    height: GRID_H,
    bounds: { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 },
    u,
    v,
    speed,
    maxSpeed: Math.max(maxSpeed, 1),
    wrapsLongitude: true,
    isOceanMasked: false,
  };
}

function generateOceanCurrentsField(
  landMask: Uint8Array,
  gradX: Float32Array,
  gradY: Float32Array,
  smoothLand: Float32Array
): RasterField {
  const u = new Float32Array(GRID_W * GRID_H);
  const v = new Float32Array(GRID_W * GRID_H);
  const speed = new Float32Array(GRID_W * GRID_H);
  let maxSpeed = 0;

  // Major ocean gyres & boundary jets: [lon, lat, radiusLon, radiusLat, sense(+CW/-CCW), strength]
  const oceanGyres: [number, number, number, number, number, number][] = [
    [-46, 29, 26, 14, 1, 1.25],    // North Atlantic Gyre
    [-20, -24, 24, 14, -1, 1.05],  // South Atlantic Gyre
    [172, 28, 44, 14, 1, 1.2],     // North Pacific Gyre
    [-135, -26, 48, 15, -1, 1.1],  // South Pacific Gyre
    [76, -24, 26, 13, -1, 1.15],   // Indian Ocean Gyre
    [-42, 58, 16, 8, -1, 0.75],    // North Atlantic Subpolar Gyre
  ];

  for (let r = 0; r < GRID_H; r++) {
    const lat = 90 - (r + 0.5);
    for (let c = 0; c < GRID_W; c++) {
      const lon = -180 + (c + 0.5);
      const idx = r * GRID_W + c;

      if (landMask[idx] === 1) {
        u[idx] = 0;
        v[idx] = 0;
        speed[idx] = 0;
        continue;
      }

      let uVal = 0;
      let vVal = 0;

      // 1. Subtropical & Subpolar Gyres
      for (let g = 0; g < oceanGyres.length; g++) {
        const [gLon, gLat, rLon, rLat, sense, amp] = oceanGyres[g];
        let dLon = lon - gLon;
        if (dLon > 180) dLon -= 360;
        if (dLon < -180) dLon += 360;
        const dLat = lat - gLat;
        const distSq = (dLon / rLon) ** 2 + (dLat / rLat) ** 2;
        if (distSq < 6.5) {
          const falloff = Math.exp(-distSq * 0.95);
          uVal += sense * amp * (dLat / rLat) * falloff;
          vVal += -sense * amp * (dLon / rLon) * falloff;
        }
      }

      // 2. Western Boundary Current Intensification (Gulf Stream & Kuroshio & Agulhas)
      // Gulf Stream: ~25N..42N, ~-79W..-45W
      const gulfStream =
        gaussian(lat, 35 + 0.16 * (lon + 72), 3.2) * gaussian(lon, -64, 16);
      uVal += 1.45 * gulfStream;
      vVal += 0.65 * gulfStream;

      // Kuroshio Current: ~24N..40N, ~126E..158E
      const kuroshio =
        gaussian(lat, 33 + 0.14 * (lon - 134), 3.0) * gaussian(lon, 144, 15);
      uVal += 1.4 * kuroshio;
      vVal += 0.55 * kuroshio;

      // Agulhas Current: ~-26S..-38S, ~22E..38E
      const agulhas = gaussian(lat, -33, 3.8) * gaussian(lon, 30, 8);
      uVal -= 0.9 * agulhas;
      vVal -= 0.85 * agulhas;

      // 3. Equatorial Currents & Equatorial Countercurrent
      const nEq = -0.85 * gaussian(lat, 12, 4.0) * gaussian(Math.abs(lat), 12, 6);
      const eqCounter = 0.95 * gaussian(lat, 5.5, 2.2);
      const sEq = -0.95 * gaussian(lat, -4, 4.2);
      uVal += nEq + eqCounter + sEq;

      // 4. Antarctic Circumpolar Current (Southern Ocean, ~46S-60S)
      const accLat = -53 + 2.8 * Math.sin(3 * lon * DEG2RAD);
      const acc = (1.45 + 0.35 * Math.cos(2 * lon * DEG2RAD)) * gaussian(lat, accLat, 5.8);
      uVal += acc;
      vVal += 0.18 * Math.cos(3 * lon * DEG2RAD) * acc;

      // 5. Coastal tangent deflection (prevent flow piercing landmasses)
      const gx = gradX[idx];
      const gy = gradY[idx];
      const gLen = Math.hypot(gx, gy);
      if (gLen > 0.01 && smoothLand[idx] > 0.04) {
        const nx = gx / gLen;
        const ny = gy / gLen;
        const dot = uVal * nx + vVal * ny;
        if (dot < 0) {
          // Remove inward normal component + slight outward nudge
          uVal -= dot * 1.15 * nx;
          vVal -= dot * 1.15 * ny;
        }
        // Coastal drag taper very close to shore
        const coastalScale = Math.max(0.35, 1.0 - smoothLand[idx] * 0.9);
        uVal *= coastalScale;
        vVal *= coastalScale;
      }

      const spd = Math.hypot(uVal, vVal);
      u[idx] = uVal;
      v[idx] = vVal;
      speed[idx] = spd;
      if (spd > maxSpeed) maxSpeed = spd;
    }
  }

  return {
    id: 'ocean',
    label: 'Global Ocean Surface Currents',
    unit: 'm/s',
    width: GRID_W,
    height: GRID_H,
    bounds: { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 },
    u,
    v,
    speed,
    maxSpeed: Math.max(maxSpeed, 0.5),
    wrapsLongitude: true,
    isOceanMasked: true,
  };
}

// ============================================================================
// BILINEAR RASTER SAMPLING & INSPECTION
// ============================================================================

function sampleFieldUV(
  field: RasterField,
  lon: number,
  lat: number,
  out: [number, number]
): boolean {
  const { width, height, bounds, u, v, wrapsLongitude } = field;
  const spanLon = bounds.maxLon - bounds.minLon;
  const spanLat = bounds.maxLat - bounds.minLat;

  if (lat < bounds.minLat || lat > bounds.maxLat) return false;
  let normLon = lon;
  if (wrapsLongitude) {
    normLon = ((((lon - bounds.minLon) % spanLon) + spanLon) % spanLon) + bounds.minLon;
  } else if (lon < bounds.minLon || lon > bounds.maxLon) {
    return false;
  }

  const cellW = spanLon / width;
  const cellH = spanLat / height;

  const gx = (normLon - bounds.minLon) / cellW - 0.5;
  const gy = (bounds.maxLat - lat) / cellH - 0.5;

  let x0 = Math.floor(gx);
  let x1 = x0 + 1;
  const fx = gx - x0;

  if (wrapsLongitude) {
    x0 = ((x0 % width) + width) % width;
    x1 = (x0 + 1) % width;
  } else {
    x0 = Math.max(0, Math.min(width - 1, x0));
    x1 = Math.max(0, Math.min(width - 1, x1));
  }

  const y0 = Math.max(0, Math.min(height - 1, Math.floor(gy)));
  const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
  const fy = Math.max(0, Math.min(1, gy - y0));

  const i00 = y0 * width + x0;
  const i10 = y0 * width + x1;
  const i01 = y1 * width + x0;
  const i11 = y1 * width + x1;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  out[0] = u[i00] * w00 + u[i10] * w10 + u[i01] * w01 + u[i11] * w11;
  out[1] = v[i00] * w00 + v[i10] * w10 + v[i01] * w01 + v[i11] * w11;
  return true;
}

function inspectAtLonLat(
  field: RasterField,
  landMask: Uint8Array,
  lon: number,
  lat: number
): SampleInspection {
  const { width, height, bounds, u, v, speed, wrapsLongitude } = field;
  const spanLon = bounds.maxLon - bounds.minLon;
  const spanLat = bounds.maxLat - bounds.minLat;

  const clampedLat = Math.max(-90, Math.min(90, lat));
  let wrappedLon = lon;
  while (wrappedLon > 180) wrappedLon -= 360;
  while (wrappedLon < -180) wrappedLon += 360;

  const inBounds =
    clampedLat >= bounds.minLat &&
    clampedLat <= bounds.maxLat &&
    (wrapsLongitude || (wrappedLon >= bounds.minLon && wrappedLon <= bounds.maxLon));

  const cellW = spanLon / width;
  const cellH = spanLat / height;
  let col = Math.floor((wrappedLon - bounds.minLon) / cellW);
  if (wrapsLongitude) {
    col = ((col % width) + width) % width;
  } else {
    col = Math.max(0, Math.min(width - 1, col));
  }
  const row = Math.max(0, Math.min(height - 1, Math.floor((bounds.maxLat - clampedLat) / cellH)));
  const cellIdx = row * width + col;

  const uv: [number, number] = [0, 0];
  const sampled = inBounds && sampleFieldUV(field, wrappedLon, clampedLat, uv);

  const uInterp = sampled ? uv[0] : 0;
  const vInterp = sampled ? uv[1] : 0;
  const speedInterp = Math.hypot(uInterp, vInterp);
  // Flow vector bearing (0° = North, 90° = East, 180° = South, 270° = West)
  const bearingDeg = ((Math.atan2(uInterp, vInterp) * RAD2DEG) % 360 + 360) % 360;

  const landCol = (((Math.floor(wrappedLon + 180) % GRID_W) + GRID_W) % GRID_W);
  const landRow = Math.max(0, Math.min(GRID_H - 1, Math.floor(90 - clampedLat)));
  const isLand = landMask[landRow * GRID_W + landCol] === 1;

  return {
    lon: wrappedLon,
    lat: clampedLat,
    col,
    row,
    uInterp,
    vInterp,
    speedInterp,
    bearingDeg,
    uCell: inBounds ? u[cellIdx] : 0,
    vCell: inBounds ? v[cellIdx] : 0,
    speedCell: inBounds ? speed[cellIdx] : 0,
    isLand,
    inBounds,
  };
}

function formatBearingOctant(deg: number): string {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return dirs[Math.round(deg / 22.5) % 16];
}

function formatCoord(val: number, posLabel: string, negLabel: string): string {
  const abs = Math.abs(val).toFixed(2);
  return `${abs}° ${val >= 0 ? posLabel : negLabel}`;
}

// ============================================================================
// CUSTOM RASTER PARSERS (JSON / CSV / BINARY FLOAT32)
// ============================================================================

function buildCustomField(
  width: number,
  height: number,
  bounds: RasterBounds,
  uArr: Float32Array,
  vArr: Float32Array,
  label: string
): RasterField {
  const n = width * height;
  const speed = new Float32Array(n);
  let maxSpeed = 0;
  for (let i = 0; i < n; i++) {
    const s = Math.hypot(uArr[i], vArr[i]);
    speed[i] = s;
    if (s > maxSpeed) maxSpeed = s;
  }
  const spanLon = bounds.maxLon - bounds.minLon;
  return {
    id: 'custom',
    label,
    unit: 'm/s',
    width,
    height,
    bounds,
    u: uArr,
    v: vArr,
    speed,
    maxSpeed: Math.max(maxSpeed, 0.1),
    wrapsLongitude: spanLon >= 359.5,
    isOceanMasked: false,
  };
}

function parseBounds(rawBounds: unknown): RasterBounds {
  if (Array.isArray(rawBounds) && rawBounds.length === 4) {
    const [minLon, minLat, maxLon, maxLat] = rawBounds.map(Number);
    if ([minLon, minLat, maxLon, maxLat].every(Number.isFinite) && maxLon > minLon && maxLat > minLat) {
      return { minLon, minLat, maxLon, maxLat };
    }
  } else if (rawBounds && typeof rawBounds === 'object') {
    const b = rawBounds as Record<string, unknown>;
    const minLon = Number(b.minLon ?? b.west ?? -180);
    const minLat = Number(b.minLat ?? b.south ?? -90);
    const maxLon = Number(b.maxLon ?? b.east ?? 180);
    const maxLat = Number(b.maxLat ?? b.north ?? 90);
    if ([minLon, minLat, maxLon, maxLat].every(Number.isFinite) && maxLon > minLon && maxLat > minLat) {
      return { minLon, minLat, maxLon, maxLat };
    }
  }
  return { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 };
}

function parseJsonRaster(text: string, filename: string): RasterField {
  const raw = JSON.parse(text);
  const root = raw.grid ?? raw;
  const width = Number(root.width ?? root.nx ?? root.cols);
  const height = Number(root.height ?? root.ny ?? root.rows);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    throw new Error('JSON must specify integer "width" and "height" >= 2.');
  }
  const n = width * height;
  let uArr: Float32Array;
  let vArr: Float32Array;

  if (Array.isArray(root.u) && Array.isArray(root.v)) {
    if (root.u.length !== n || root.v.length !== n) {
      throw new Error(`Expected u/v arrays of length ${n}, got ${root.u.length} and ${root.v.length}.`);
    }
    uArr = Float32Array.from(root.u, (x: unknown) => Number(x) || 0);
    vArr = Float32Array.from(root.v, (x: unknown) => Number(x) || 0);
  } else if (Array.isArray(root.data) && root.data.length === n) {
    uArr = new Float32Array(n);
    vArr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pt = root.data[i];
      uArr[i] = Number(Array.isArray(pt) ? pt[0] : pt.u) || 0;
      vArr[i] = Number(Array.isArray(pt) ? pt[1] : pt.v) || 0;
    }
  } else {
    throw new Error('JSON must contain "u" & "v" arrays or "data" array matching width*height.');
  }

  const bounds = parseBounds(root.bounds);
  return buildCustomField(width, height, bounds, uArr, vArr, `Custom: ${filename}`);
}

function parseCsvRaster(text: string, filename: string): RasterField {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length < 4) {
    throw new Error('CSV must contain at least 4 data rows.');
  }

  const firstParts = lines[0].split(',').map((s) => s.trim().toLowerCase());
  const hasHeader = firstParts.some((p) => Number.isNaN(Number(p)));
  const startIdx = hasHeader ? 1 : 0;

  const rows = lines.slice(startIdx).map((line) => line.split(',').map((s) => Number(s.trim())));
  const colCount = rows[0].length;

  if (colCount >= 4) {
    // Expect lon, lat, u, v (or col, row, u, v)
    let lonIdx = 0;
    let latIdx = 1;
    let uIdx = 2;
    let vIdx = 3;
    if (hasHeader) {
      const fLon = firstParts.findIndex((h) => h === 'lon' || h === 'lng' || h === 'x' || h === 'col');
      const fLat = firstParts.findIndex((h) => h === 'lat' || h === 'y' || h === 'row');
      const fU = firstParts.findIndex((h) => h === 'u' || h === 'u10' || h === 'vx');
      const fV = firstParts.findIndex((h) => h === 'v' || h === 'v10' || h === 'vy');
      if (fLon >= 0) lonIdx = fLon;
      if (fLat >= 0) latIdx = fLat;
      if (fU >= 0) uIdx = fU;
      if (fV >= 0) vIdx = fV;
    }

    const lonsSet = new Set<number>();
    const latsSet = new Set<number>();
    for (const r of rows) {
      if (Number.isFinite(r[lonIdx]) && Number.isFinite(r[latIdx])) {
        lonsSet.add(r[lonIdx]);
        latsSet.add(r[latIdx]);
      }
    }
    const lons = Array.from(lonsSet).sort((a, b) => a - b);
    const lats = Array.from(latsSet).sort((a, b) => b - a); // North to South
    const width = lons.length;
    const height = lats.length;

    if (width < 2 || height < 2) {
      throw new Error('Could not infer a 2D lon/lat grid from CSV rows.');
    }

    const lonMap = new Map<number, number>();
    lons.forEach((val, idx) => lonMap.set(val, idx));
    const latMap = new Map<number, number>();
    lats.forEach((val, idx) => latMap.set(val, idx));

    const uArr = new Float32Array(width * height);
    const vArr = new Float32Array(width * height);
    for (const r of rows) {
      const c = lonMap.get(r[lonIdx]);
      const row = latMap.get(r[latIdx]);
      if (c !== undefined && row !== undefined) {
        const idx = row * width + c;
        uArr[idx] = Number.isFinite(r[uIdx]) ? r[uIdx] : 0;
        vArr[idx] = Number.isFinite(r[vIdx]) ? r[vIdx] : 0;
      }
    }

    const dLon = (lons[width - 1] - lons[0]) / Math.max(1, width - 1);
    const dLat = (lats[0] - lats[height - 1]) / Math.max(1, height - 1);
    const bounds: RasterBounds = {
      minLon: Math.max(-180, lons[0] - dLon * 0.5),
      maxLon: Math.min(180, lons[width - 1] + dLon * 0.5),
      minLat: Math.max(-90, lats[height - 1] - dLat * 0.5),
      maxLat: Math.min(90, lats[0] + dLat * 0.5),
    };

    return buildCustomField(width, height, bounds, uArr, vArr, `Custom: ${filename}`);
  } else if (colCount === 2) {
    // u, v pairs in row-major order; infer 2:1 global grid
    const n = rows.length;
    const width = Math.round(Math.sqrt(n * 2));
    const height = Math.round(n / width);
    if (width * height !== n) {
      throw new Error(`2-column CSV has ${n} rows; expected a 2:1 grid (e.g. 180×90 or 360×180).`);
    }
    const uArr = new Float32Array(n);
    const vArr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      uArr[i] = Number.isFinite(rows[i][0]) ? rows[i][0] : 0;
      vArr[i] = Number.isFinite(rows[i][1]) ? rows[i][1] : 0;
    }
    return buildCustomField(
      width,
      height,
      { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 },
      uArr,
      vArr,
      `Custom: ${filename}`
    );
  }

  throw new Error('CSV must have columns (lon, lat, u, v) or (u, v).');
}

// ============================================================================
// TOUR CONFIGURATION
// ============================================================================

const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    targetId: 'viewport-stage',
    title: '01. Global Equirectangular Velocity Raster',
    description:
      'Built for #30DayMapChallenge Day 29 ("Raster"). Beneath the flowing particles sits a 360 × 180 equirectangular velocity raster (64,800 1° × 1° cells) storing zonal (U), meridional (V), and derived speed values across latitudes −90° to +90° and longitudes −180° to +180°.',
    details: [
      'Cosine-weighted latitude seeding avoids polar over-clustering',
      '2nd-order Runge-Kutta (RK2 midpoint) integration advects particles smoothly',
      'Spherical cos(lat) metric scaling keeps east–west speeds true across latitudes',
    ],
    hint: 'On startup, calm scattered pixels align onto the equirectangular lattice before entering flow.',
    durationMs: 7000,
  },
  {
    id: 'wind-jet',
    targetId: 'tour-regimes',
    title: '02. Atmospheric Wind & Upper Jet Stream (250 hPa)',
    description:
      'Compare surface/tropospheric Atmospheric Wind against the high-altitude 250 hPa Jet Stream. Wind models tropical trade winds converging on the ITCZ, mid-latitude Westerlies, subtropical anticyclones (Azores & Pacific Highs), and surface friction over continents.',
    details: [
      'Wind: Trade winds, monsoon jets, polar easterlies, and Rossby wave meanders',
      'Jet 250: Fast planetary upper-level jet ribbons peaking above 65 m/s',
      'Instant switching clears trails cleanly and re-seeds particles across the new field',
    ],
    hint: 'Live preview switched to Upper Jet Stream (250 hPa) so you can watch planetary wave cores.',
    durationMs: 7000,
    ensurePanelOpen: true,
    demoAction: 'switch-jet',
  },
  {
    id: 'ocean-currents',
    targetId: 'tour-regimes',
    title: '03. Global Ocean Currents & Coastal Deflection',
    description:
      'Ocean mode activates a continental basin mask built from embedded world landmass polygons. Particles spawn exclusively in ocean basins and trace western boundary intensifications, equatorial countercurrents, and the unbroken Antarctic Circumpolar Current.',
    details: [
      'Captures Gulf Stream, Kuroshio, Agulhas, and Equatorial Countercurrent',
      'Coastal normal-vector deflection steers flow parallel to continental shelves',
      'Particles never pool or strand on land—any coastal collision respawns cleanly at sea',
    ],
    hint: 'Live preview switched to Ocean Currents—notice the Gulf Stream off North America.',
    durationMs: 7000,
    ensurePanelOpen: true,
    demoAction: 'switch-ocean',
  },
  {
    id: 'raster-pixels',
    targetId: 'tour-raster-layer',
    title: '04. Underlying Raster Pixels, Cell Grid & Map Layers',
    description:
      'Reveal the discrete 1° × 1° raster heatmap directly beneath the particles. Because the heatmap is blitted with imageSmoothingEnabled = false, every individual pixel cell remains razor-sharp—demonstrating how bilinear interpolation turns discrete cells into continuous streamlines.',
    details: [
      'Pixels On / Off & Opacity slider blend raw velocity cells behind trails',
      'Cell Grid renders individual 1° cell borders when zoomed in',
      'Independent Coasts and 30° Graticule toggles keep cartographic context crisp',
    ],
    hint: 'Raster Pixels and Cell Grid are enabled here to expose the underlying 360 × 180 grid.',
    durationMs: 7500,
    ensurePanelOpen: true,
    demoAction: 'show-raster',
  },
  {
    id: 'advection-controls',
    targetId: 'tour-advection',
    title: '05. Particle Advection & Frame-Rate Safeguards',
    description:
      'Fine-tune simulation speed, trail persistence, and active particle count (1,500 to 12,000) in real time. Offscreen trail compositing keeps coastlines and raster cells crisp while adaptive frame-time monitoring safeguards 60 fps responsiveness.',
    details: [
      'Speed Multiplier (0.2×–3.0×) scales RK2 advection step distance',
      'Trail Persistence uses destination-in alpha fade with 8-bit ghost prevention',
      '16-bucket Path2D batching reduces thousands of draws to just 16 stroke calls/frame',
    ],
    hint: 'Initial density defaults to a comfortable 4,000 particles; raise or lower anytime.',
    durationMs: 7000,
    ensurePanelOpen: true,
    demoAction: 'switch-wind',
  },
  {
    id: 'color-ramp',
    targetId: 'tour-legend',
    title: '06. Calibrated Velocity Magnitude Color Ramp',
    description:
      'Both the discrete raster pixels and flowing particle streamlines share a calibrated perceptual ramp normalized to the active dataset’s peak velocity, preventing visual distortion across different physical units.',
    details: [
      'Deep Teal → Cyan: Calm equatorial doldrums and slow abyssal gyre centers',
      'Emerald → Amber: Moderate trade winds and mid-latitude westerlies',
      'Coral → Magenta → Ice White: High-energy jet stream cores & western boundary jets',
    ],
    hint: 'Legend min, midpoint, and max scale dynamically when loading Jet, Ocean, or custom grids.',
    durationMs: 6000,
    ensurePanelOpen: true,
  },
  {
    id: 'inspector',
    targetId: 'tour-inspector',
    title: '07. Live Crosshair & Bilinear Vector Probe',
    description:
      'Move your cursor over the globe—or click anywhere to pin a persistent reticle—to inspect the exact geographic coordinates, discrete grid cell [col, row], and compare raw cell values against the bilinearly interpolated velocity vector.',
    details: [
      'Displays Lat/Lon, grid [col, row], and Land vs. Ocean classification',
      'Compares Bilinear Interpolated (U, V) against Raw Cell (U, V)',
      'Live vector compass needle rotates to exact flow bearing (0°–359° & octant)',
    ],
    hint: 'A probe is pinned over the North Atlantic so you can compare raw vs. interpolated values.',
    durationMs: 7000,
    demoAction: 'pin-probe',
  },
  {
    id: 'camera',
    targetId: 'tour-camera',
    title: '08. Camera Pan, Zoom & Pixel-Level Inspection',
    description:
      'Explore regional eddies or inspect individual 1° raster cells up close. Scroll with the mouse wheel to zoom toward the cursor (0.85×–24×), drag to pan across basins, or use the top toolbar to pause, step zoom, and reset.',
    details: [
      'Trail canvas dynamically reprojects during pan and zoom to prevent smearing',
      'Pause / Play freezes particle advection while keeping probe inspection active',
      'Reset View snaps camera back to the full global equirectangular extent',
    ],
    hint: 'Zoomed in over the North Atlantic with Raster Pixels on to show individual grid cells.',
    durationMs: 7000,
    demoAction: 'zoom-preview',
  },
  {
    id: 'upload',
    targetId: 'tour-upload',
    title: '09. Custom Raster Import & Sample Export',
    description:
      'Load your own gridded velocity fields directly in the browser with zero backend required, or export a downsampled 90 × 45 sample of the current field to inspect the schema and test custom edits.',
    details: [
      'JSON: { width, height, bounds?, u: [...], v: [...] } or data point array',
      'CSV: lon, lat, u, v (auto-infers grid bounds) or 2-column row-major u, v',
      'Binary (.bin / .f32): Float32Array with planar or interleaved layout selector',
    ],
    hint: 'Tour complete—you can pause auto-advance or replay this Tour anytime from the top bar.',
    durationMs: 7500,
    ensurePanelOpen: true,
    demoAction: 'reset-view',
  },
];

// ============================================================================
// MAIN APPLICATION COMPONENT
// ============================================================================

export default function App() {
  // 1. Static geophysical land mask & built-in presets (computed once on mount)
  const geo = useMemo(() => {
    const land = buildLandMask(GRID_W, GRID_H);
    const wind = generateAtmosphericWindField(land.mask);
    const jet = generateJetStreamField();
    const ocean = generateOceanCurrentsField(land.mask, land.gradX, land.gradY, land.smoothLand);
    return { land, presets: { wind, jet, ocean } };
  }, []);

  // 2. UI & simulation state
  const [activePreset, setActivePreset] = useState<PresetId>('wind');
  const [customField, setCustomField] = useState<RasterField | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [binaryModal, setBinaryModal] = useState<{
    file: File;
    buffer: ArrayBuffer;
    width: number;
    height: number;
    layout: 'planar' | 'interleaved';
  } | null>(null);

  const [isPlaying, setIsPlaying] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [speedMultiplier, setSpeedMultiplier] = useState(1.0);
  const [trailFade, setTrailFade] = useState(0.94);
  const [particleCount, setParticleCount] = useState(4000);
  const [showRaster, setShowRaster] = useState(false);
  const [rasterOpacity, setRasterOpacity] = useState(0.55);
  const [showRasterGrid, setShowRasterGrid] = useState(false);
  const [showCoastlines, setShowCoastlines] = useState(true);
  const [showGraticule, setShowGraticule] = useState(true);

  const [camera, setCamera] = useState<CameraState>({ lon: 0, lat: 0, zoom: 1.0 });
  const [hoverPoint, setHoverPoint] = useState<{ lon: number; lat: number } | null>(null);
  const [pinnedPoint, setPinnedPoint] = useState<{ lon: number; lat: number } | null>(null);
  const [fpsDisplay, setFpsDisplay] = useState<number>(60);
  const [activeRenderedCount, setActiveRenderedCount] = useState<number>(4000);

  // Tour state (starts active on load and auto-advances smoothly)
  const [tourActive, setTourActive] = useState(true);
  const [tourStepIdx, setTourStepIdx] = useState(0);
  const [tourAutoPlay, setTourAutoPlay] = useState(true);
  const [tourHoverPaused, setTourHoverPaused] = useState(false);
  const [tourProgress, setTourProgress] = useState(0);
  const [spotlightRect, setSpotlightRect] = useState<DOMRect | null>(null);

  // Active raster field
  const activeField: RasterField = useMemo(() => {
    if (activePreset === 'custom' && customField) return customField;
    if (activePreset === 'jet') return geo.presets.jet;
    if (activePreset === 'ocean') return geo.presets.ocean;
    return geo.presets.wind;
  }, [activePreset, customField, geo.presets]);

  // Refs for 60fps imperative canvas rendering without React re-render overhead
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trailCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tempTrailCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const cameraRef = useRef<CameraState>(camera);
  cameraRef.current = camera;

  const simRef = useRef({
    field: activeField,
    isPlaying,
    speedMultiplier,
    trailFade,
    particleCount,
    showRaster,
    rasterOpacity,
    showRasterGrid,
    showCoastlines,
    showGraticule,
    hoverPoint,
    pinnedPoint,
  });
  simRef.current = {
    field: activeField,
    isPlaying,
    speedMultiplier,
    trailFade,
    particleCount,
    showRaster,
    rasterOpacity,
    showRasterGrid,
    showCoastlines,
    showGraticule,
    hoverPoint,
    pinnedPoint,
  };

  // Pre-allocated typed buffers for up to 12,000 particles (including intro convergence state)
  const MAX_PARTICLES = 12000;
  const particlesRef = useRef({
    lon: new Float32Array(MAX_PARTICLES),
    lat: new Float32Array(MAX_PARTICLES),
    age: new Float32Array(MAX_PARTICLES),
    maxAge: new Float32Array(MAX_PARTICLES),
    startLon: new Float32Array(MAX_PARTICLES),
    startLat: new Float32Array(MAX_PARTICLES),
    prevDrawLon: new Float32Array(MAX_PARTICLES),
    prevDrawLat: new Float32Array(MAX_PARTICLES),
    delay: new Float32Array(MAX_PARTICLES),
    swirl: new Float32Array(MAX_PARTICLES),
    initialized: false,
  });

  const introRef = useRef<{
    active: boolean;
    elapsed: number;
    duration: number;
  }>({
    active:
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? false
        : true,
    elapsed: 0,
    duration: 3.0,
  });

  const isFirstFieldMountRef = useRef(true);

  // Viewport size ref
  const sizeRef = useRef({ width: 1280, height: 720, dpr: 1 });

  // Helper: spawn particle i inside active field (respecting ocean mask if ocean preset)
  const respawnParticle = useCallback(
    (i: number, field: RasterField, randomAge = false) => {
      const p = particlesRef.current;
      const { bounds, isOceanMasked } = field;
      const spanLon = bounds.maxLon - bounds.minLon;
      const spanLat = bounds.maxLat - bounds.minLat;

      let lon = bounds.minLon + Math.random() * spanLon;
      let lat = bounds.minLat + Math.random() * spanLat;

      // Cosine-weighted latitude sampling avoids polar over-clustering on equirectangular grid
      if (spanLat > 160) {
        lat = Math.asin(Math.random() * 1.94 - 0.97) * RAD2DEG;
      }

      if (isOceanMasked) {
        for (let attempt = 0; attempt < 18; attempt++) {
          const c = (((Math.floor(lon + 180) % GRID_W) + GRID_W) % GRID_W);
          const r = Math.max(0, Math.min(GRID_H - 1, Math.floor(90 - lat)));
          if (geo.land.mask[r * GRID_W + c] === 0) break;
          lon = bounds.minLon + Math.random() * spanLon;
          lat = Math.asin(Math.random() * 1.92 - 0.96) * RAD2DEG;
        }
      }

      p.lon[i] = lon;
      p.lat[i] = lat;
      p.maxAge[i] = 3.2 + Math.random() * 4.5;
      p.age[i] = randomAge ? Math.random() * p.maxAge[i] : 0;
    },
    [geo.land.mask]
  );

  // Initialize particle pool once with calm scattered-pixel -> equirectangular grid convergence
  useEffect(() => {
    if (!particlesRef.current.initialized) {
      const p = particlesRef.current;
      const latticeCols = 150;
      const latticeRows = 80; // 150 * 80 = 12,000 equirectangular grid targets
      const totalSlots = latticeCols * latticeRows;

      for (let i = 0; i < MAX_PARTICLES; i++) {
        // Coprime permutation ensures any active particle subset covers the globe uniformly
        const slot = (i * 4999 + 137) % totalSlots;
        const col = slot % latticeCols;
        const row = Math.floor(slot / latticeCols);

        const targetLon = -180 + ((col + 0.5) / latticeCols) * 360;
        const targetLat = 82 - ((row + 0.5) / latticeRows) * 164;

        p.lon[i] = targetLon;
        p.lat[i] = targetLat;
        p.maxAge[i] = 4.2 + Math.random() * 4.5;
        p.age[i] = Math.random() * (p.maxAge[i] * 0.55);

        // Scatter initial pixels calmly across the canvas space
        const angle = Math.random() * Math.PI * 2;
        const radialBoost = 0.4 + Math.random() * 0.85;
        const sLon = Math.cos(angle) * 230 * radialBoost + (Math.random() - 0.5) * 90;
        const sLat = Math.sin(angle) * 125 * radialBoost + (Math.random() - 0.5) * 55;

        p.startLon[i] = sLon;
        p.startLat[i] = sLat;
        p.prevDrawLon[i] = sLon;
        p.prevDrawLat[i] = sLat;

        // Gentle outer-to-inner stagger
        const rNorm = Math.min(1, Math.hypot(targetLon / 180, targetLat / 85));
        p.delay[i] = 0.02 + (1 - rNorm) * 0.24 + Math.random() * 0.12;
        p.swirl[i] = (Math.random() - 0.5) * 18;
      }
      particlesRef.current.initialized = true;
    }
  }, []);

  // Re-seed particles cleanly when switching fields & rebuild offscreen raster heatmap ImageData
  useEffect(() => {
    if (isFirstFieldMountRef.current) {
      isFirstFieldMountRef.current = false;
    } else {
      introRef.current.active = false;
      for (let i = 0; i < MAX_PARTICLES; i++) {
        respawnParticle(i, activeField, true);
      }
      const trail = trailCanvasRef.current;
      if (trail) {
        const tCtx = trail.getContext('2d');
        tCtx?.clearRect(0, 0, trail.width, trail.height);
      }
    }

    // Build crisp raster heatmap canvas (exact width x height pixels)
    let hm = heatmapCanvasRef.current;
    if (!hm) {
      hm = document.createElement('canvas');
      heatmapCanvasRef.current = hm;
    }
    hm.width = activeField.width;
    hm.height = activeField.height;
    const hmCtx = hm.getContext('2d');
    if (hmCtx) {
      const img = hmCtx.createImageData(activeField.width, activeField.height);
      const data = img.data;
      const invMax = 1 / Math.max(activeField.maxSpeed, 0.01);
      for (let i = 0; i < activeField.width * activeField.height; i++) {
        const spd = activeField.speed[i];
        const px = i * 4;
        if (activeField.isOceanMasked && geo.land.mask[i] === 1) {
          data[px] = 14;
          data[px + 1] = 21;
          data[px + 2] = 34;
          data[px + 3] = 0;
        } else {
          const [r, g, b] = sampleRampRGB(Math.pow(spd * invMax, 0.85));
          data[px] = r;
          data[px + 1] = g;
          data[px + 2] = b;
          data[px + 3] = 235;
        }
      }
      hmCtx.putImageData(img, 0, 0);
    }
  }, [activeField, geo.land.mask, respawnParticle]);

  // Camera coordinate helpers
  const getBasePxPerDeg = useCallback((w: number, h: number) => {
    return Math.min(w / 360, h / 180) * 0.96;
  }, []);

  const transformTrailBuffer = useCallback((prevCam: CameraState, nextCam: CameraState) => {
    const trail = trailCanvasRef.current;
    if (!trail || trail.width === 0 || trail.height === 0) return;

    let tmp = tempTrailCanvasRef.current;
    if (!tmp) {
      tmp = document.createElement('canvas');
      tempTrailCanvasRef.current = tmp;
    }
    if (tmp.width !== trail.width || tmp.height !== trail.height) {
      tmp.width = trail.width;
      tmp.height = trail.height;
    }

    const tmpCtx = tmp.getContext('2d');
    const tCtx = trail.getContext('2d');
    if (!tmpCtx || !tCtx) return;

    tmpCtx.clearRect(0, 0, tmp.width, tmp.height);
    tmpCtx.drawImage(trail, 0, 0);

    const { width: vw, height: vh } = sizeRef.current;
    const basePx = getBasePxPerDeg(vw, vh);
    const prevScale = basePx * prevCam.zoom;
    const nextScale = basePx * nextCam.zoom;
    const ratio = nextScale / prevScale;

    // Where prevCam.lon/lat appears under nextCam
    const cx = trail.width / 2;
    const cy = trail.height / 2;
    const dpr = sizeRef.current.dpr;
    const prevCenterXInNext = cx + (prevCam.lon - nextCam.lon) * nextScale * dpr;
    const prevCenterYInNext = cy - (prevCam.lat - nextCam.lat) * nextScale * dpr;

    tCtx.clearRect(0, 0, trail.width, trail.height);
    tCtx.save();
    tCtx.translate(prevCenterXInNext, prevCenterYInNext);
    tCtx.scale(ratio, ratio);
    tCtx.drawImage(tmp, -cx, -cy);
    tCtx.restore();
  }, [getBasePxPerDeg]);

  const updateCamera = useCallback(
    (updater: (prev: CameraState) => CameraState) => {
      setCamera((prev) => {
        const raw = updater(prev);
        const clamped: CameraState = {
          lon: Math.max(-180, Math.min(180, raw.lon)),
          lat: Math.max(-85, Math.min(85, raw.lat)),
          zoom: Math.max(0.85, Math.min(24, raw.zoom)),
        };
        transformTrailBuffer(prev, clamped);
        return clamped;
      });
    },
    [transformTrailBuffer]
  );

  // Resize observer for crisp HiDPI canvas sizing
  useEffect(() => {
    const stage = stageRef.current;
    const main = mainCanvasRef.current;
    if (!stage || !main) return;

    const resize = () => {
      const rect = stage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(300, Math.floor(rect.width));
      const h = Math.max(300, Math.floor(rect.height));
      sizeRef.current = { width: w, height: h, dpr };

      main.width = Math.floor(w * dpr);
      main.height = Math.floor(h * dpr);

      if (!trailCanvasRef.current) {
        trailCanvasRef.current = document.createElement('canvas');
      }
      trailCanvasRef.current.width = Math.floor(w * dpr);
      trailCanvasRef.current.height = Math.floor(h * dpr);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  // ============================================================================
  // MAIN 60FPS REQUESTANIMATIONFRAME SIMULATION & COMPOSITING LOOP
  // ============================================================================
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let emaFrameMs = 16.6;
    let qualityFactor = 1.0;
    let uiSyncCounter = 0;
    const uvSample: [number, number] = [0, 0];

    // Pre-allocate 16 path batches for streamlines and converging pixel squares
    const bucketPaths: Path2D[] = Array.from({ length: COLOR_BUCKETS }, () => new Path2D());
    const bucketPixelPaths: Path2D[] = Array.from({ length: COLOR_BUCKETS }, () => new Path2D());

    const tick = (now: number) => {
      const rawDtMs = now - lastTime;
      lastTime = now;
      const dt = Math.min(Math.max(rawDtMs / 1000, 0.001), 0.05); // Delta-time normalization & spike clamp

      // Adaptive frame-rate safeguard
      emaFrameMs = emaFrameMs * 0.92 + Math.min(rawDtMs, 80) * 0.08;
      if (emaFrameMs > 24 && qualityFactor > 0.5) {
        qualityFactor = Math.max(0.5, qualityFactor - 0.02);
      } else if (emaFrameMs < 18 && qualityFactor < 1.0) {
        qualityFactor = Math.min(1.0, qualityFactor + 0.01);
      }

      const sim = simRef.current;
      const cam = cameraRef.current;
      const { width: vw, height: vh, dpr } = sizeRef.current;
      const main = mainCanvasRef.current;
      const trail = trailCanvasRef.current;
      if (!main || !trail) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const ctx = main.getContext('2d');
      const tCtx = trail.getContext('2d');
      if (!ctx || !tCtx) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const basePx = getBasePxPerDeg(vw, vh);
      const pxPerDeg = basePx * cam.zoom;
      const halfW = vw * 0.5;
      const halfH = vh * 0.5;
      const toX = (lon: number) => halfW + (lon - cam.lon) * pxPerDeg;
      const toY = (lat: number) => halfH - (lat - cam.lat) * pxPerDeg;

      const field = sim.field;
      const effectiveCount = Math.max(
        500,
        Math.min(MAX_PARTICLES, Math.round(sim.particleCount * qualityFactor))
      );

      uiSyncCounter++;
      if (uiSyncCounter % 20 === 0) {
        setFpsDisplay(Math.round(Math.min(60, 1000 / Math.max(16.6, emaFrameMs))));
        setActiveRenderedCount(effectiveCount);
      }

      // ----------------------------------------------------------------------
      // 1. ADVECT PARTICLES & DRAW TO OFFSCREEN TRAIL CANVAS
      // ----------------------------------------------------------------------
      const intro = introRef.current;
      let introGlobalT = 1.0;
      if (intro.active && sim.isPlaying) {
        intro.elapsed += dt;
        introGlobalT = Math.min(1, intro.elapsed / intro.duration);
      } else if (!intro.active) {
        introGlobalT = 1.0;
      }

      if (sim.isPlaying) {
        tCtx.save();
        tCtx.setTransform(1, 0, 0, 1, 0, 0);
        tCtx.globalCompositeOperation = 'destination-in';
        // During early convergence fade slightly faster to keep incoming pixel streaks crisp
        const targetFade = intro.active
          ? 0.82 + (sim.trailFade - 0.82) * smoothstep(0.45, 1.0, introGlobalT)
          : sim.trailFade;
        // Periodic slightly stronger fade prevents 8-bit alpha quantization from leaving faint permanent ghosts
        const fadeAlpha = uiSyncCounter % 16 === 0 ? Math.min(targetFade, 0.88) : targetFade;
        tCtx.fillStyle = `rgba(0, 0, 0, ${fadeAlpha})`;
        tCtx.fillRect(0, 0, trail.width, trail.height);
        tCtx.globalCompositeOperation = 'source-over';
        tCtx.scale(dpr, dpr);

        for (let b = 0; b < COLOR_BUCKETS; b++) {
          bucketPaths[b] = new Path2D();
          if (intro.active) bucketPixelPaths[b] = new Path2D();
        }

        const p = particlesRef.current;
        // Scale velocity to degrees/sec so wind (~20 m/s) & ocean (~1.2 m/s) both flow smoothly
        const baseScale = field.id === 'ocean' ? 2.4 : field.id === 'jet' ? 0.14 : 0.21;
        const flowBlend = intro.active ? smoothstep(0.54, 1.0, introGlobalT) : 1.0;
        const stepFactor =
          (dt * sim.speedMultiplier * baseScale * flowBlend) / Math.pow(cam.zoom, 0.25);
        const invMax = 1 / Math.max(field.maxSpeed, 0.01);

        const { minLon, maxLon, minLat, maxLat } = field.bounds;
        const spanLon = maxLon - minLon;

        // Calm startup particle ramp: begin with ~900 gentle pixels and ease into full count
        const loopCount = intro.active
          ? Math.min(
              effectiveCount,
              Math.round(900 + Math.max(0, effectiveCount - 900) * smoothstep(0.38, 1.0, introGlobalT))
            )
          : effectiveCount;

        for (let i = 0; i < loopCount; i++) {
          if (!intro.active || introGlobalT >= 0.88) {
            p.age[i] += dt;
            if (p.age[i] >= p.maxAge[i]) {
              respawnParticle(i, field, false);
              if (intro.active) {
                p.prevDrawLon[i] = p.lon[i];
                p.prevDrawLat[i] = p.lat[i];
              }
              continue;
            }
          }

          const lon0 = p.lon[i];
          const lat0 = p.lat[i];

          if (!sampleFieldUV(field, lon0, lat0, uvSample)) {
            if (!intro.active) respawnParticle(i, field, false);
            continue;
          }
          const u1 = uvSample[0];
          const v1 = uvSample[1];
          const spd = Math.hypot(u1, v1);

          if (spd < 0.015 && !intro.active) {
            respawnParticle(i, field, false);
            continue;
          }

          let lon1 = lon0;
          let lat1 = lat0;
          let wrapped = false;

          if (flowBlend > 0.001) {
            // RK2 Midpoint advection with cos(lat) spherical metric correction
            const cosLat = Math.max(0.24, Math.cos(lat0 * DEG2RAD));
            const midLon = lon0 + 0.5 * (u1 / cosLat) * stepFactor;
            const midLat = lat0 + 0.5 * v1 * stepFactor;

            let uAdv = u1;
            let vAdv = v1;
            if (sampleFieldUV(field, midLon, midLat, uvSample)) {
              uAdv = uvSample[0];
              vAdv = uvSample[1];
            }

            lon1 = lon0 + (uAdv / cosLat) * stepFactor;
            lat1 = lat0 + vAdv * stepFactor;

            if (lat1 > Math.min(86, maxLat) || lat1 < Math.max(-86, minLat)) {
              if (!intro.active) respawnParticle(i, field, false);
              continue;
            }

            if (field.isOceanMasked) {
              const c = (((Math.floor(lon1 + 180) % GRID_W) + GRID_W) % GRID_W);
              const r = Math.max(0, Math.min(GRID_H - 1, Math.floor(90 - lat1)));
              if (geo.land.mask[r * GRID_W + c] === 1) {
                if (!intro.active) respawnParticle(i, field, false);
                continue;
              }
            }

            if (field.wrapsLongitude) {
              if (lon1 > maxLon) {
                lon1 -= spanLon;
                wrapped = true;
              } else if (lon1 < minLon) {
                lon1 += spanLon;
                wrapped = true;
              }
            } else if (lon1 < minLon || lon1 > maxLon) {
              if (!intro.active) respawnParticle(i, field, false);
              continue;
            }

            p.lon[i] = lon1;
            p.lat[i] = lat1;
          }

          const normSpd = Math.min(0.999, Math.pow(spd * invMax, 0.85));
          const bucket = Math.floor(normSpd * COLOR_BUCKETS);

          if (intro.active) {
            const d = p.delay[i];
            const localT = Math.max(0, Math.min(1, (introGlobalT - d) / Math.max(0.15, 1 - d)));
            const ease = 1 - Math.pow(1 - localT, 4);
            const arc = Math.sin(localT * Math.PI) * (1 - ease) * p.swirl[i];

            const drawLon = p.startLon[i] + (lon1 - p.startLon[i]) * ease + arc * 0.65;
            const drawLat = p.startLat[i] + (lat1 - p.startLat[i]) * ease + arc * 0.35;

            const prevLon = p.prevDrawLon[i];
            const prevLat = p.prevDrawLat[i];
            p.prevDrawLon[i] = drawLon;
            p.prevDrawLat[i] = drawLat;

            if (!wrapped && Math.abs(drawLon - prevLon) < 120) {
              const x0 = toX(prevLon);
              const y0 = toY(prevLat);
              const x1 = toX(drawLon);
              const y1 = toY(drawLat);

              if (x1 >= -36 && x1 <= vw + 36 && y1 >= -36 && y1 <= vh + 36) {
                if (localT > 0.02) {
                  bucketPaths[bucket].moveTo(x0, y0);
                  bucketPaths[bucket].lineTo(x1, y1);
                }
                const pxSize = 2.0 * (1 - smoothstep(0.65, 1.0, localT));
                if (pxSize > 0.35) {
                  bucketPixelPaths[bucket].rect(x1 - pxSize * 0.5, y1 - pxSize * 0.5, pxSize, pxSize);
                }
              }
            }
          } else if (!wrapped) {
            const x0 = toX(lon0);
            const y0 = toY(lat0);
            const x1 = toX(lon1);
            const y1 = toY(lat1);

            if (x0 >= -24 && x0 <= vw + 24 && y0 >= -24 && y0 <= vh + 24) {
              const path = bucketPaths[bucket];
              path.moveTo(x0, y0);
              path.lineTo(x1, y1);
            }
          }
        }

        tCtx.lineWidth = cam.zoom > 3 ? 1.5 : 1.25;
        tCtx.lineCap = 'round';
        for (let b = 0; b < COLOR_BUCKETS; b++) {
          tCtx.strokeStyle = BUCKET_STYLES[b];
          tCtx.stroke(bucketPaths[b]);
          if (intro.active) {
            tCtx.fillStyle = BUCKET_PIXEL_STYLES[b];
            tCtx.fill(bucketPixelPaths[b]);
          }
        }
        tCtx.restore();

        if (intro.active && introGlobalT >= 1.0) {
          intro.active = false;
        }
      }

      // ----------------------------------------------------------------------
      // 2. RENDER CARTOGRAPHIC BASE + RASTER HEATMAP + LAND + TRAIL COMPOSITE
      // ----------------------------------------------------------------------
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#07090E';
      ctx.fillRect(0, 0, main.width, main.height);
      ctx.scale(dpr, dpr);

      // Equirectangular frame bounds
      const xLeft = toX(-180);
      const xRight = toX(180);
      const yTop = toY(90);
      const yBottom = toY(-90);
      const mapW = xRight - xLeft;
      const mapH = yBottom - yTop;

      // Subtle deep-ocean map bounds backdrop & intro fade-in
      const mapStageAlpha = intro.active ? smoothstep(0.18, 0.86, introGlobalT) : 1.0;

      ctx.save();
      ctx.globalAlpha = mapStageAlpha;
      ctx.fillStyle = '#0A0F1A';
      ctx.fillRect(xLeft, yTop, mapW, mapH);

      // Underlying Discrete Raster Pixel Layer
      if (sim.showRaster && heatmapCanvasRef.current) {
        const fLeft = toX(field.bounds.minLon);
        const fRight = toX(field.bounds.maxLon);
        const fTop = toY(field.bounds.maxLat);
        const fBottom = toY(field.bounds.minLat);

        ctx.save();
        ctx.imageSmoothingEnabled = false; // Crisp raw pixel cells!
        ctx.globalAlpha = mapStageAlpha * sim.rasterOpacity;
        ctx.drawImage(heatmapCanvasRef.current, fLeft, fTop, fRight - fLeft, fBottom - fTop);
        ctx.restore();
      }

      // Graticule (30° latitude/longitude lines)
      if (sim.showGraticule) {
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let lon = -180; lon <= 180; lon += 30) {
          const x = toX(lon);
          ctx.moveTo(x, yTop);
          ctx.lineTo(x, yBottom);
        }
        for (let lat = -60; lat <= 60; lat += 30) {
          const y = toY(lat);
          ctx.moveTo(xLeft, y);
          ctx.lineTo(xRight, y);
        }
        ctx.stroke();

        // Equator emphasis
        ctx.strokeStyle = 'rgba(6, 182, 212, 0.22)';
        ctx.beginPath();
        ctx.moveTo(xLeft, toY(0));
        ctx.lineTo(xRight, toY(0));
        ctx.stroke();
        ctx.restore();
      }

      // Optional Discrete Raster Cell Grid Lines
      if (sim.showRaster && sim.showRasterGrid) {
        const cellLon = (field.bounds.maxLon - field.bounds.minLon) / field.width;
        const cellLat = (field.bounds.maxLat - field.bounds.minLat) / field.height;
        const cellPx = cellLon * pxPerDeg;
        if (cellPx >= 3.5) {
          ctx.save();
          ctx.strokeStyle = `rgba(226, 232, 240, ${Math.min(0.28, (cellPx - 3) * 0.03)})`;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          const fTop = toY(field.bounds.maxLat);
          const fBot = toY(field.bounds.minLat);
          const fLeft = toX(field.bounds.minLon);
          const fRight = toX(field.bounds.maxLon);

          for (let c = 0; c <= field.width; c++) {
            const lon = field.bounds.minLon + c * cellLon;
            const x = toX(lon);
            if (x >= -2 && x <= vw + 2) {
              ctx.moveTo(x, fTop);
              ctx.lineTo(x, fBot);
            }
          }
          for (let r = 0; r <= field.height; r++) {
            const lat = field.bounds.maxLat - r * cellLat;
            const y = toY(lat);
            if (y >= -2 && y <= vh + 2) {
              ctx.moveTo(fLeft, y);
              ctx.lineTo(fRight, y);
            }
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      // Landmass silhouettes & coastlines
      if (sim.showCoastlines || field.isOceanMasked) {
        ctx.save();
        ctx.beginPath();
        for (let p = 0; p < LAND_POLYGONS.length; p++) {
          const poly = LAND_POLYGONS[p];
          for (let k = 0; k < poly.length; k++) {
            const px = toX(poly[k][0]);
            const py = toY(poly[k][1]);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
        }
        ctx.fillStyle = field.isOceanMasked
          ? '#0E1420'
          : sim.showRaster
          ? 'rgba(13, 19, 31, 0.35)'
          : 'rgba(18, 26, 41, 0.72)';
        ctx.fill();

        if (sim.showCoastlines) {
          ctx.strokeStyle = field.isOceanMasked
            ? 'rgba(100, 116, 139, 0.55)'
            : 'rgba(148, 163, 184, 0.32)';
          ctx.lineWidth = cam.zoom > 2.5 ? 1.2 : 0.9;
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.restore();

      // Composite Particle Streamlines from Trail Canvas
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(trail, 0, 0);
      ctx.restore();

      // Map Outer Border
      ctx.save();
      ctx.globalAlpha = mapStageAlpha;
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.65)';
      ctx.lineWidth = 1;
      ctx.strokeRect(xLeft, yTop, mapW, mapH);
      ctx.restore();

      // Active Hover / Pinned Cell Highlight & Reticle
      const activeProbe = sim.pinnedPoint ?? sim.hoverPoint;
      if (activeProbe) {
        const px = toX(activeProbe.lon);
        const py = toY(activeProbe.lat);
        const cellW = (field.bounds.maxLon - field.bounds.minLon) / field.width;
        const cellH = (field.bounds.maxLat - field.bounds.minLat) / field.height;

        // Highlight exact raster pixel cell under probe
        const col = Math.floor((activeProbe.lon - field.bounds.minLon) / cellW);
        const row = Math.floor((field.bounds.maxLat - activeProbe.lat) / cellH);
        if (col >= 0 && col < field.width && row >= 0 && row < field.height) {
          const cx0 = toX(field.bounds.minLon + col * cellW);
          const cy0 = toY(field.bounds.maxLat - row * cellH);
          const cwPx = cellW * pxPerDeg;
          const chPx = cellH * pxPerDeg;
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
          ctx.lineWidth = 1.25;
          ctx.strokeRect(cx0, cy0, cwPx, chPx);
        }

        // Crosshair reticle
        ctx.save();
        ctx.strokeStyle = sim.pinnedPoint ? '#F59E0B' : '#22D3EE';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(px, py, 6, 0, Math.PI * 2);
        ctx.moveTo(px - 12, py);
        ctx.lineTo(px - 4, py);
        ctx.moveTo(px + 4, py);
        ctx.lineTo(px + 12, py);
        ctx.moveTo(px, py - 12);
        ctx.lineTo(px, py - 4);
        ctx.moveTo(px, py + 4);
        ctx.lineTo(px, py + 12);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [geo.land.mask, getBasePxPerDeg, respawnParticle]);

  // ============================================================================
  // POINTER INTERACTION (PAN, WHEEL ZOOM, CLICK-TO-PIN, HOVER INSPECTION)
  // ============================================================================
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, lastX: 0, lastY: 0 });

  const screenToLonLat = useCallback(
    (clientX: number, clientY: number) => {
      const stage = stageRef.current;
      if (!stage) return null;
      const rect = stage.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const cam = cameraRef.current;
      const pxPerDeg = getBasePxPerDeg(rect.width, rect.height) * cam.zoom;
      const lon = cam.lon + (x - rect.width * 0.5) / pxPerDeg;
      const lat = cam.lat - (y - rect.height * 0.5) / pxPerDeg;
      return { lon, lat, x, y, width: rect.width, height: rect.height };
    },
    [getBasePxPerDeg]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d.active) {
      const dx = e.clientX - d.lastX;
      const dy = e.clientY - d.lastY;
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 4) {
        d.moved = true;
      }
      d.lastX = e.clientX;
      d.lastY = e.clientY;

      if (d.moved) {
        const { width, height } = sizeRef.current;
        const pxPerDeg = getBasePxPerDeg(width, height) * cameraRef.current.zoom;
        updateCamera((prev) => ({
          ...prev,
          lon: prev.lon - dx / pxPerDeg,
          lat: prev.lat + dy / pxPerDeg,
        }));
        return;
      }
    }

    const pt = screenToLonLat(e.clientX, e.clientY);
    if (pt && pt.lon >= -180 && pt.lon <= 180 && pt.lat >= -90 && pt.lat <= 90) {
      setHoverPoint({ lon: pt.lon, lat: pt.lat });
    } else {
      setHoverPoint(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d.active && !d.moved) {
      const pt = screenToLonLat(e.clientX, e.clientY);
      if (pt && pt.lon >= -180 && pt.lon <= 180 && pt.lat >= -90 && pt.lat <= 90) {
        setPinnedPoint({ lon: pt.lon, lat: pt.lat });
      }
    }
    d.active = false;
  };

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const pt = screenToLonLat(e.clientX, e.clientY);
      if (!pt) return;

      const factor = Math.exp(-e.deltaY * 0.0014);
      updateCamera((prev) => {
        const nextZoom = Math.max(0.85, Math.min(24, prev.zoom * factor));
        const basePx = getBasePxPerDeg(pt.width, pt.height);
        const nextPx = basePx * nextZoom;
        // Keep cursor world coordinate fixed beneath mouse pointer
        const nextLon = pt.lon - (pt.x - pt.width * 0.5) / nextPx;
        const nextLat = pt.lat + (pt.y - pt.height * 0.5) / nextPx;
        return { lon: nextLon, lat: nextLat, zoom: nextZoom };
      });
    },
    [getBasePxPerDeg, screenToLonLat, updateCamera]
  );

  // ============================================================================
  // CUSTOM RASTER UPLOAD & SAMPLE EXPORT HANDLERS
  // ============================================================================
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    try {
      if (ext === 'json') {
        const text = await file.text();
        const parsed = parseJsonRaster(text, file.name);
        setCustomField(parsed);
        setActivePreset('custom');
        setShowRaster(true);
      } else if (ext === 'csv' || ext === 'txt') {
        const text = await file.text();
        const parsed = parseCsvRaster(text, file.name);
        setCustomField(parsed);
        setActivePreset('custom');
        setShowRaster(true);
      } else if (ext === 'bin' || ext === 'f32' || ext === 'raw') {
        const buffer = await file.arrayBuffer();
        const totalFloats = Math.floor(buffer.byteLength / 8); // 2 components (u,v) * 4 bytes
        let guessW = 180;
        let guessH = 90;
        if (totalFloats === 360 * 180) {
          guessW = 360;
          guessH = 180;
        } else if (totalFloats === 180 * 90) {
          guessW = 180;
          guessH = 90;
        } else if (totalFloats === 720 * 360) {
          guessW = 720;
          guessH = 360;
        } else if (totalFloats > 4) {
          guessW = Math.round(Math.sqrt(totalFloats * 2));
          guessH = Math.max(2, Math.round(totalFloats / guessW));
        }
        setBinaryModal({ file, buffer, width: guessW, height: guessH, layout: 'planar' });
      } else {
        setUploadError('Unsupported format. Please upload .json, .csv, or Float32 .bin.');
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to parse raster file.');
    }
  };

  const confirmBinaryImport = () => {
    if (!binaryModal) return;
    const { file, buffer, width, height, layout } = binaryModal;
    const n = width * height;
    const floats = new Float32Array(buffer);
    if (floats.length < n * 2) {
      setUploadError(
        `Binary file has ${floats.length} float32 values, but ${width}×${height}×2 requires ${n * 2}.`
      );
      return;
    }
    const uArr = new Float32Array(n);
    const vArr = new Float32Array(n);
    if (layout === 'planar') {
      uArr.set(floats.subarray(0, n));
      vArr.set(floats.subarray(n, n * 2));
    } else {
      for (let i = 0; i < n; i++) {
        uArr[i] = floats[i * 2];
        vArr[i] = floats[i * 2 + 1];
      }
    }
    const parsed = buildCustomField(
      width,
      height,
      { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 },
      uArr,
      vArr,
      `Binary: ${file.name}`
    );
    setCustomField(parsed);
    setActivePreset('custom');
    setShowRaster(true);
    setBinaryModal(null);
    setUploadError(null);
  };

  const downloadSample = (format: 'json' | 'csv') => {
    // Downsample active field to a clean 90x45 (4° cell) file for quick inspection & re-upload
    const outW = 90;
    const outH = 45;
    const uv: [number, number] = [0, 0];
    const uOut: number[] = [];
    const vOut: number[] = [];
    const csvLines = ['lon,lat,u,v'];

    for (let r = 0; r < outH; r++) {
      const lat = 90 - (r + 0.5) * (180 / outH);
      for (let c = 0; c < outW; c++) {
        const lon = -180 + (c + 0.5) * (360 / outW);
        sampleFieldUV(activeField, lon, lat, uv);
        const uVal = Number(uv[0].toFixed(3));
        const vVal = Number(uv[1].toFixed(3));
        uOut.push(uVal);
        vOut.push(vVal);
        if (format === 'csv') {
          csvLines.push(`${lon.toFixed(1)},${lat.toFixed(1)},${uVal},${vVal}`);
        }
      }
    }

    const content =
      format === 'json'
        ? JSON.stringify(
            {
              width: outW,
              height: outH,
              bounds: [-180, -90, 180, 90],
              unit: activeField.unit,
              u: uOut,
              v: vOut,
            },
            null,
            2
          )
        : csvLines.join('\n');

    const blob = new Blob([content], { type: format === 'json' ? 'application/json' : 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sample_${activeField.id}_${outW}x${outH}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ============================================================================
  // PRODUCT TOUR SPOTLIGHT, DEMO SYNCHRONIZATION & AUTO-ADVANCE
  // ============================================================================
  const currentTourStep = tourActive ? TOUR_STEPS[tourStepIdx] : null;

  const finishTour = useCallback(() => {
    setTourActive(false);
    setTourProgress(0);
    setShowRaster(false);
    setShowRasterGrid(false);
    setActivePreset('wind');
    setPinnedPoint(null);
    updateCamera(() => ({ lon: 0, lat: 0, zoom: 1.0 }));
  }, [updateCamera]);

  useEffect(() => {
    if (!tourActive || !currentTourStep) {
      setSpotlightRect(null);
      return;
    }

    setTourProgress(0);

    if (currentTourStep.ensurePanelOpen) {
      setPanelOpen(true);
    }

    // Gentle live feature demonstrations during the tour
    if (currentTourStep.demoAction === 'switch-jet') {
      setActivePreset('jet');
      setShowRaster(false);
      setShowRasterGrid(false);
    } else if (currentTourStep.demoAction === 'switch-ocean') {
      setActivePreset('ocean');
      setShowRaster(false);
      setShowRasterGrid(false);
    } else if (currentTourStep.demoAction === 'show-raster') {
      setShowRaster(true);
      setShowRasterGrid(true);
    } else if (currentTourStep.demoAction === 'switch-wind') {
      setActivePreset('wind');
      setShowRaster(false);
      setShowRasterGrid(false);
    } else if (currentTourStep.demoAction === 'pin-probe') {
      setPinnedPoint({ lon: -56.5, lat: 39.2 });
    } else if (currentTourStep.demoAction === 'zoom-preview') {
      setShowRaster(true);
      setShowRasterGrid(true);
      updateCamera(() => ({ lon: -52, lat: 36, zoom: 2.4 }));
    } else if (currentTourStep.demoAction === 'reset-view') {
      setShowRaster(false);
      setShowRasterGrid(false);
      setPinnedPoint(null);
      updateCamera(() => ({ lon: 0, lat: 0, zoom: 1.0 }));
    }

    const measure = () => {
      if (!currentTourStep.targetId) {
        setSpotlightRect(null);
        return;
      }
      const el = document.querySelector(`[data-tour-id="${currentTourStep.targetId}"]`);
      if (el) {
        setSpotlightRect(el.getBoundingClientRect());
      } else {
        setSpotlightRect(null);
      }
    };

    const timer = window.setTimeout(measure, 90);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', measure);
    };
  }, [tourActive, tourStepIdx, currentTourStep, panelOpen, updateCamera]);

  // Auto-advance timer with smooth countdown progress
  useEffect(() => {
    if (!tourActive || !tourAutoPlay || tourHoverPaused || !currentTourStep) {
      return;
    }

    const stepDuration = currentTourStep.durationMs;
    const tickMs = 50;
    const increment = tickMs / stepDuration;

    const interval = window.setInterval(() => {
      setTourProgress((prev) => {
        const next = prev + increment;
        if (next >= 1) {
          if (tourStepIdx < TOUR_STEPS.length - 1) {
            setTourStepIdx((s) => s + 1);
          } else {
            finishTour();
          }
          return 0;
        }
        return next;
      });
    }, tickMs);

    return () => window.clearInterval(interval);
  }, [tourActive, tourAutoPlay, tourHoverPaused, tourStepIdx, currentTourStep, finishTour]);

  // Keyboard shortcuts for Product Tour
  useEffect(() => {
    if (!tourActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finishTour();
      else if (e.key === 'ArrowRight') {
        if (tourStepIdx < TOUR_STEPS.length - 1) setTourStepIdx((s) => s + 1);
        else finishTour();
      } else if (e.key === 'ArrowLeft') {
        if (tourStepIdx > 0) setTourStepIdx((s) => s - 1);
      } else if (e.key === ' ') {
        e.preventDefault();
        setTourAutoPlay((a) => !a);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tourActive, tourStepIdx, finishTour]);

  // ============================================================================
  // LIVE INSPECTION COMPUTATION
  // ============================================================================
  const inspection: SampleInspection = useMemo(() => {
    const pt = pinnedPoint ?? hoverPoint ?? { lon: -58.4, lat: 37.8 };
    return inspectAtLonLat(activeField, geo.land.mask, pt.lon, pt.lat);
  }, [activeField, geo.land.mask, hoverPoint, pinnedPoint]);

  const isInspectingLive = Boolean(pinnedPoint || hoverPoint);

  // Tour card smart placement
  const tourCardStyle = useMemo((): React.CSSProperties => {
    const cardW = 410;
    const cardH = 315;
    const pad = 16;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;

    if (!spotlightRect || currentTourStep?.targetId === 'viewport-stage') {
      return {
        left: Math.max(pad, Math.round((vw - cardW) / 2)),
        bottom: 36,
        width: Math.min(cardW, vw - pad * 2),
      };
    }

    // Prefer left of right-side control panel, or above bottom-left inspector, or below top bar
    let left = spotlightRect.left - cardW - 18;
    let top = spotlightRect.top;

    if (left < pad) {
      left = spotlightRect.right + 18;
    }
    if (left + cardW > vw - pad) {
      left = Math.max(pad, Math.min(vw - cardW - pad, spotlightRect.left));
      top = spotlightRect.top - cardH - 18;
      if (top < pad) {
        top = spotlightRect.bottom + 18;
      }
    }

    top = Math.max(pad, Math.min(vh - cardH - pad, top));
    return { left, top, width: Math.min(cardW, vw - pad * 2) };
  }, [spotlightRect, currentTourStep]);

  return (
    <div className="relative w-screen h-screen bg-[#07090E] text-slate-100 overflow-hidden select-none">
      {/* FULL-VIEWPORT SIMULATION CANVAS STAGE */}
      <div
        ref={stageRef}
        data-tour-id="viewport-stage"
        className="absolute inset-0 w-full h-full"
      >
        <canvas
          ref={mainCanvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            dragRef.current.active = false;
            setHoverPoint(null);
          }}
          onWheel={handleWheel}
          className="block w-full h-full cursor-crosshair touch-none"
        />
      </div>

      {/* TOP BAR OVERLAY: TITLE BADGE + UTILITY CONTROLS */}
      <header className="pointer-events-none absolute top-0 left-0 right-0 z-20 flex items-center justify-between gap-4 px-5 py-3.5">
        {/* Clean unboxed typographic title badge */}
        <div className="pointer-events-auto bg-[#0B101B]/90 backdrop-blur-sm border border-slate-800/90 rounded-md px-3.5 py-2 flex flex-col">
          <div className="flex items-center gap-2 text-xs font-mono text-cyan-400 tracking-wide">
            <span>#30DayMapChallenge</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>Day 29: Raster</span>
          </div>
          <h1 className="text-sm sm:text-base font-semibold text-slate-100 tracking-tight leading-snug">
            Global Wind &amp; Ocean Particle Flow
          </h1>
        </div>

        {/* Camera & Simulation Utility Strip */}
        <div
          data-tour-id="tour-camera"
          className="pointer-events-auto flex items-center gap-1.5 bg-[#0B101B]/90 backdrop-blur-sm border border-slate-800/90 rounded-md p-1.5"
        >
          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            title={isPlaying ? 'Pause simulation' : 'Resume simulation'}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 text-cyan-400" /> : <Play className="w-3.5 h-3.5 text-cyan-400" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <div className="h-4 w-px bg-slate-800" aria-hidden="true" />

          <button
            type="button"
            onClick={() => updateCamera((c) => ({ ...c, zoom: c.zoom * 1.45 }))}
            title="Zoom in"
            aria-label="Zoom in"
            className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => updateCamera((c) => ({ ...c, zoom: c.zoom / 1.45 }))}
            title="Zoom out"
            aria-label="Zoom out"
            className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-1.5 text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
            {camera.zoom.toFixed(1)}×
          </span>
          <button
            type="button"
            onClick={() => updateCamera(() => ({ lon: 0, lat: 0, zoom: 1.0 }))}
            title="Reset global camera view"
            className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded text-slate-300 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reset View</span>
          </button>

          <div className="h-4 w-px bg-slate-800" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              setTourStepIdx(0);
              setTourProgress(0);
              setTourAutoPlay(true);
              setTourActive(true);
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded text-cyan-300 hover:bg-cyan-500/15 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Tour</span>
          </button>

          <button
            type="button"
            onClick={() => setPanelOpen((o) => !o)}
            aria-expanded={panelOpen}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded bg-slate-800/80 text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
            <span>{panelOpen ? 'Hide Controls' : 'Controls'}</span>
          </button>
        </div>
      </header>

      {/* FLOATING COLLAPSIBLE CONTROL PANEL (RIGHT SIDE) */}
      {panelOpen && (
        <aside className="absolute top-[74px] right-5 bottom-5 z-20 w-[328px] max-w-[calc(100vw-2.5rem)] flex flex-col bg-[#0B101B]/95 backdrop-blur-sm border border-slate-800 rounded-md overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800/90">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-cyan-400" />
              <span className="text-xs font-semibold tracking-wide text-slate-200">
                Raster &amp; Advection Controls
              </span>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-slate-400">
              {activeField.width}×{activeField.height} · {fpsDisplay} fps
            </span>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-5">
            {/* 1. Flow Regime Presets */}
            <section data-tour-id="tour-regimes" className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">Velocity Field Layer</label>
                <span className="text-[11px] font-mono text-slate-500">
                  Max {activeField.maxSpeed.toFixed(1)} {activeField.unit}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1 p-1 bg-[#07090E] border border-slate-800 rounded">
                <button
                  type="button"
                  onClick={() => setActivePreset('wind')}
                  className={`flex items-center justify-center gap-1 py-1.5 px-2 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    activePreset === 'wind'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Wind className="w-3.5 h-3.5" />
                  <span>Wind</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActivePreset('jet')}
                  className={`flex items-center justify-center gap-1 py-1.5 px-2 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    activePreset === 'jet'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Compass className="w-3.5 h-3.5" />
                  <span>Jet 250</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActivePreset('ocean')}
                  className={`flex items-center justify-center gap-1 py-1.5 px-2 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    activePreset === 'ocean'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Waves className="w-3.5 h-3.5" />
                  <span>Ocean</span>
                </button>
              </div>

              {customField && (
                <button
                  type="button"
                  onClick={() => setActivePreset('custom')}
                  className={`w-full py-1.5 px-2.5 text-xs font-medium rounded border text-left truncate transition-colors cursor-pointer ${
                    activePreset === 'custom'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                      : 'bg-[#07090E] text-slate-300 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  {customField.label} ({customField.width}×{customField.height})
                </button>
              )}
            </section>

            {/* 2. Underlying Raster Pixel Inspection */}
            <section
              data-tour-id="tour-raster-layer"
              className="pt-3 border-t border-slate-800/80 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-300">Underlying Raster Layer</span>
                <button
                  type="button"
                  onClick={() => setShowRaster((s) => !s)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border transition-colors cursor-pointer ${
                    showRaster
                      ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                      : 'bg-[#07090E] text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>{showRaster ? 'Pixels On' : 'Pixels Off'}</span>
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Raster Heatmap Opacity</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {Math.round(rasterOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.15}
                  max={1.0}
                  step={0.05}
                  value={rasterOpacity}
                  onChange={(e) => {
                    setRasterOpacity(Number(e.target.value));
                    if (!showRaster) setShowRaster(true);
                  }}
                  className="raster-slider"
                />
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!showRaster) setShowRaster(true);
                    setShowRasterGrid((g) => !g);
                  }}
                  className={`flex items-center justify-center gap-1 py-1.5 px-2 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                    showRasterGrid && showRaster
                      ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                      : 'bg-[#07090E] text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  <Grid3X3 className="w-3 h-3" />
                  <span>Cell Grid</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCoastlines((c) => !c)}
                  className={`py-1.5 px-2 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                    showCoastlines
                      ? 'bg-slate-800 text-slate-200 border-slate-700'
                      : 'bg-[#07090E] text-slate-500 border-slate-800 hover:text-slate-300'
                  }`}
                >
                  Coasts
                </button>
                <button
                  type="button"
                  onClick={() => setShowGraticule((g) => !g)}
                  className={`py-1.5 px-2 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                    showGraticule
                      ? 'bg-slate-800 text-slate-200 border-slate-700'
                      : 'bg-[#07090E] text-slate-500 border-slate-800 hover:text-slate-300'
                  }`}
                >
                  Graticule
                </button>
              </div>
            </section>

            {/* 3. Particle Advection Dynamics */}
            <section
              data-tour-id="tour-advection"
              className="pt-3 border-t border-slate-800/80 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-300">Particle Advection</span>
                <button
                  type="button"
                  onClick={() => {
                    setSpeedMultiplier(1.0);
                    setTrailFade(0.94);
                    setParticleCount(4000);
                  }}
                  className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-cyan-300 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Defaults</span>
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Speed Multiplier</span>
                  <span className="font-mono tabular-nums text-cyan-300">
                    {speedMultiplier.toFixed(2)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={3.0}
                  step={0.05}
                  value={speedMultiplier}
                  onChange={(e) => setSpeedMultiplier(Number(e.target.value))}
                  className="raster-slider"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Trail Persistence</span>
                  <span className="font-mono tabular-nums text-cyan-300">
                    {(trailFade * 100).toFixed(0)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.82}
                  max={0.98}
                  step={0.01}
                  value={trailFade}
                  onChange={(e) => setTrailFade(Number(e.target.value))}
                  className="raster-slider"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Particle Count</span>
                  <span className="font-mono tabular-nums text-cyan-300">
                    {activeRenderedCount.toLocaleString()}
                    {activeRenderedCount < particleCount && (
                      <span className="text-amber-400 ml-1" title="Adaptive frame-rate safeguard">
                        (capped)
                      </span>
                    )}
                  </span>
                </div>
                <input
                  type="range"
                  min={1500}
                  max={12000}
                  step={500}
                  value={particleCount}
                  onChange={(e) => setParticleCount(Number(e.target.value))}
                  className="raster-slider"
                />
              </div>
            </section>

            {/* 4. Calibrated Velocity Color Ramp Legend */}
            <section
              data-tour-id="tour-legend"
              className="pt-3 border-t border-slate-800/80 space-y-1.5"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Velocity Magnitude Ramp</span>
                <span className="font-mono text-[11px] text-slate-400">{activeField.unit}</span>
              </div>
              <div
                className="h-2.5 w-full rounded-sm border border-slate-700/80"
                style={{
                  background:
                    'linear-gradient(90deg, #0C4A6E 0%, #06B6D4 18%, #22D3EE 36%, #34D399 52%, #F59E0B 68%, #F43F5E 84%, #E879F9 94%, #F8FAFC 100%)',
                }}
              />
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                <span>0.0</span>
                <span>{(activeField.maxSpeed * 0.5).toFixed(1)}</span>
                <span>{activeField.maxSpeed.toFixed(1)}</span>
              </div>
            </section>

            {/* 5. Custom Raster Upload / Sample Export */}
            <section
              data-tour-id="tour-upload"
              className="pt-3 border-t border-slate-800/80 space-y-2.5"
            >
              <span className="block text-xs font-medium text-slate-300">
                Load Custom Raster Grid
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.csv,.txt,.bin,.f32,.raw"
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 py-2 px-3 text-xs font-medium rounded border border-slate-700 bg-[#07090E] text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload JSON, CSV, or Binary (.bin)</span>
              </button>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => downloadSample('json')}
                  className="flex items-center justify-center gap-1 py-1.5 px-2 text-[11px] font-medium rounded border border-slate-800 bg-[#07090E] text-slate-400 hover:text-slate-200 hover:border-slate-700 transition-colors cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Sample JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadSample('csv')}
                  className="flex items-center justify-center gap-1 py-1.5 px-2 text-[11px] font-medium rounded border border-slate-800 bg-[#07090E] text-slate-400 hover:text-slate-200 hover:border-slate-700 transition-colors cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Sample CSV</span>
                </button>
              </div>

              {uploadError && (
                <p className="text-[11px] text-rose-400 bg-rose-950/40 border border-rose-800/60 rounded px-2.5 py-1.5">
                  {uploadError}
                </p>
              )}
            </section>
          </div>
        </aside>
      )}

      {/* BOTTOM-LEFT RASTER CELL & BILINEAR VECTOR INSPECTOR HUD */}
      <section
        data-tour-id="tour-inspector"
        className="absolute bottom-5 left-5 z-20 w-[336px] max-w-[calc(100vw-2.5rem)] bg-[#0B101B]/95 backdrop-blur-sm border border-slate-800 rounded-md p-3.5"
      >
        <div className="flex items-center justify-between gap-2 pb-2 mb-2.5 border-b border-slate-800/90">
          <div className="flex items-center gap-2 min-w-0">
            <Crosshair
              className={`w-3.5 h-3.5 shrink-0 ${
                pinnedPoint ? 'text-amber-400' : 'text-cyan-400'
              }`}
            />
            <span className="text-xs font-semibold text-slate-200 truncate">
              {pinnedPoint
                ? 'Pinned Raster Probe'
                : isInspectingLive
                ? 'Live Cursor Probe'
                : 'Hover or Click Map to Probe'}
            </span>
          </div>
          {pinnedPoint && (
            <button
              type="button"
              onClick={() => setPinnedPoint(null)}
              className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border border-amber-500/40 text-amber-300 hover:bg-amber-500/15 transition-colors cursor-pointer"
            >
              <MapPinOff className="w-3 h-3" />
              <span>Unpin</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* Mini Directional Vector Compass */}
          <div className="w-14 h-14 shrink-0 rounded bg-[#07090E] border border-slate-800 flex items-center justify-center">
            <svg viewBox="0 0 48 48" className="w-12 h-12" aria-label="Flow direction vector">
              <circle cx="24" cy="24" r="19" fill="none" stroke="#1E293B" strokeWidth="1" />
              <text x="24" y="10" textAnchor="middle" fill="#64748B" fontSize="6" fontFamily="monospace">
                N
              </text>
              <g transform={`rotate(${inspection.bearingDeg} 24 24)`}>
                <line
                  x1="24"
                  y1="35"
                  x2="24"
                  y2="13"
                  stroke={inspection.speedInterp > 0.02 ? '#22D3EE' : '#475569'}
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <polygon
                  points="24,9 20,16 28,16"
                  fill={inspection.speedInterp > 0.02 ? '#22D3EE' : '#475569'}
                />
              </g>
            </svg>
          </div>

          {/* Tabular Telemetry Readout */}
          <div className="flex-1 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <div>
              <div className="text-[10px] text-slate-500">Coordinates</div>
              <div className="font-mono tabular-nums text-slate-200 truncate">
                {formatCoord(inspection.lat, 'N', 'S')}, {formatCoord(inspection.lon, 'E', 'W')}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Raster Cell [col, row]</div>
              <div className="font-mono tabular-nums text-slate-200">
                [{inspection.col}, {inspection.row}]{' '}
                <span className="text-slate-500">
                  · {inspection.isLand ? 'Land' : 'Ocean'}
                </span>
              </div>
            </div>

            <div>
              <div className="text-[10px] text-slate-500">Bilinear Speed / Dir</div>
              <div className="font-mono tabular-nums text-cyan-300 font-medium">
                {inspection.speedInterp.toFixed(2)} {activeField.unit}{' '}
                <span className="text-slate-400 font-normal">
                  · {Math.round(inspection.bearingDeg)}° {formatBearingOctant(inspection.bearingDeg)}
                </span>
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Interpolated (U, V)</div>
              <div className="font-mono tabular-nums text-slate-200">
                {inspection.uInterp.toFixed(2)}, {inspection.vInterp.toFixed(2)}
              </div>
            </div>

            <div className="col-span-2 pt-0.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 border-t border-slate-800/70">
              <span>Raw Cell (U, V):</span>
              <span>
                {inspection.uCell.toFixed(2)}, {inspection.vCell.toFixed(2)} {activeField.unit}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* BINARY FLOAT32 DIMENSIONS MODAL */}
      {binaryModal && (
        <div className="fixed inset-0 z-40 bg-black/65 flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[#0B101B] border border-slate-700 rounded-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Configure Binary Float32 Raster
              </h2>
              <button
                type="button"
                onClick={() => setBinaryModal(null)}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              File <span className="font-mono text-slate-200">{binaryModal.file.name}</span> (
              {binaryModal.buffer.byteLength.toLocaleString()} bytes)
            </p>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-xs">
                <span className="text-slate-400">Grid Width</span>
                <input
                  type="number"
                  min={2}
                  value={binaryModal.width}
                  onChange={(e) =>
                    setBinaryModal((b) => (b ? { ...b, width: Number(e.target.value) || 2 } : null))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#07090E] border border-slate-700 rounded font-mono text-slate-100"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-slate-400">Grid Height</span>
                <input
                  type="number"
                  min={2}
                  value={binaryModal.height}
                  onChange={(e) =>
                    setBinaryModal((b) => (b ? { ...b, height: Number(e.target.value) || 2 } : null))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#07090E] border border-slate-700 rounded font-mono text-slate-100"
                />
              </label>
            </div>
            <div className="space-y-1 text-xs">
              <span className="text-slate-400">Buffer Layout</span>
              <div className="grid grid-cols-2 gap-2">
                {(['planar', 'interleaved'] as const).map((layout) => (
                  <button
                    key={layout}
                    type="button"
                    onClick={() => setBinaryModal((b) => (b ? { ...b, layout } : null))}
                    className={`py-1.5 px-2 rounded border font-medium capitalize cursor-pointer ${
                      binaryModal.layout === layout
                        ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                        : 'bg-[#07090E] text-slate-400 border-slate-800'
                    }`}
                  >
                    {layout === 'planar' ? 'Planar (U…, V…)' : 'Interleaved (U,V…)'}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBinaryModal(null)}
                className="px-3 py-1.5 text-xs font-medium rounded border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmBinaryImport}
                className="px-3.5 py-1.5 text-xs font-medium rounded bg-cyan-500 text-slate-950 hover:bg-cyan-400 cursor-pointer"
              >
                Load Raster
              </button>
            </div>
          </div>
        </div>
      )}

      {/* GUIDED INTERACTIVE PRODUCT TOUR OVERLAY */}
      {tourActive && currentTourStep && (
        <div className="fixed inset-0 z-30 pointer-events-none">
          {/* Spotlight Cutout Ring on Targeted Control */}
          {spotlightRect && currentTourStep.targetId !== 'viewport-stage' && (
            <div
              className="fixed rounded-md border-2 border-cyan-400 transition-all duration-200 pointer-events-none"
              style={{
                left: spotlightRect.left - 5,
                top: spotlightRect.top - 5,
                width: spotlightRect.width + 10,
                height: spotlightRect.height + 10,
                boxShadow: '0 0 0 9999px rgba(7, 9, 14, 0.58)',
              }}
            />
          )}

          {/* Anchored Tour Callout Card */}
          <div
            role="dialog"
            aria-label="Product Tour"
            style={tourCardStyle}
            onMouseEnter={() => setTourHoverPaused(true)}
            onMouseLeave={() => setTourHoverPaused(false)}
            className="fixed pointer-events-auto bg-[#0D1320]/98 border border-cyan-500/50 rounded-md overflow-hidden shadow-2xl"
          >
            {/* Auto-advance countdown progress track */}
            <div className="h-1 w-full bg-slate-800/90">
              <div
                className="h-full bg-cyan-400 transition-[width] duration-75 ease-linear"
                style={{ width: `${Math.min(100, tourProgress * 100)}%` }}
              />
            </div>

            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono tabular-nums text-cyan-400">
                  Product Tour · Step {tourStepIdx + 1} of {TOUR_STEPS.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTourAutoPlay((a) => !a)}
                    className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono rounded border border-slate-700 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300 transition-colors cursor-pointer"
                  >
                    {tourAutoPlay ? (
                      <>
                        <Pause className="w-2.5 h-2.5" />
                        <span>
                          {tourHoverPaused
                            ? 'Paused'
                            : `${Math.max(
                                1,
                                Math.ceil(
                                  ((1 - tourProgress) * currentTourStep.durationMs) / 1000
                                )
                              )}s`}
                        </span>
                      </>
                    ) : (
                      <>
                        <Play className="w-2.5 h-2.5" />
                        <span>Auto</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={finishTour}
                    className="text-xs text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                  >
                    Skip
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <h2 className="text-sm font-semibold text-slate-100 leading-snug">
                  {currentTourStep.title}
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {currentTourStep.description}
                </p>
                <ul className="space-y-1 pt-1 text-[11px] text-slate-300/95">
                  {currentTourStep.details.map((item) => (
                    <li key={item} className="flex items-start gap-1.5 leading-snug">
                      <span className="text-cyan-400 font-mono mt-[1px]" aria-hidden="true">
                        ›
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-cyan-300/90 pt-1">{currentTourStep.hint}</p>
              </div>

              {/* Step Progress & Navigation */}
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <div className="flex items-center gap-1">
                  {TOUR_STEPS.map((st, idx) => (
                    <button
                      key={st.id}
                      type="button"
                      aria-label={`Go to step ${idx + 1}`}
                      onClick={() => setTourStepIdx(idx)}
                      className={`h-1.5 rounded-sm transition-all cursor-pointer ${
                        idx === tourStepIdx ? 'w-4 bg-cyan-400' : 'w-1.5 bg-slate-700 hover:bg-slate-600'
                      }`}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  {tourStepIdx > 0 && (
                    <button
                      type="button"
                      onClick={() => setTourStepIdx((i) => Math.max(0, i - 1))}
                      className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Back</span>
                    </button>
                  )}
                  {tourStepIdx < TOUR_STEPS.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setTourStepIdx((i) => i + 1)}
                      className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-colors cursor-pointer"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={finishTour}
                      className="px-3.5 py-1.5 text-xs font-semibold rounded bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-colors cursor-pointer"
                    >
                      Finish
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
