import { readErrorDetail } from './analysis';
import type { Adjustments } from './adjust';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000';

export interface LayerSettings {
  isSeparated: boolean;
  foregroundSrc: string | null;
  showForeground: boolean;
  foregroundBrightness: number; // 50 to 150
  showBackground: boolean;
  backgroundBlur: number; // 0 to 24
  backgroundBrightness: number; // 20 to 150
  backgroundSaturation: number; // 0 to 200
  backgroundColor: string; // hex
}

export const DEFAULT_LAYER_SETTINGS: LayerSettings = {
  isSeparated: false,
  foregroundSrc: null,
  showForeground: true,
  foregroundBrightness: 100,
  showBackground: true,
  backgroundBlur: 0,
  backgroundBrightness: 100,
  backgroundSaturation: 100,
  backgroundColor: '#0f0f0f',
};

export interface PresetConfig {
  id: string;
  name: string;
  description: string;
  foregroundBrightness: number;
  backgroundBrightness: number;
  backgroundBlur: number;
  backgroundSaturation: number;
}

export const BUILTIN_PRESETS: PresetConfig[] = [
  {
    id: 'subject_pop',
    name: 'Subject Pop',
    description: 'Brighten person (118%) & dim background (72%) for instant focus.',
    foregroundBrightness: 118,
    backgroundBrightness: 72,
    backgroundBlur: 0,
    backgroundSaturation: 100,
  },
  {
    id: 'bokeh_pop',
    name: 'Bokeh & Brighten',
    description: 'Brighten person (115%), dim background (75%) with soft 4px blur.',
    foregroundBrightness: 115,
    backgroundBrightness: 75,
    backgroundBlur: 4,
    backgroundSaturation: 100,
  },
  {
    id: 'bw_contrast',
    name: 'B&W Contrast',
    description: 'Bright person (115%) against black & white dimmed background (70%).',
    foregroundBrightness: 115,
    backgroundBrightness: 70,
    backgroundBlur: 0,
    backgroundSaturation: 0,
  },
];

const USER_PRESET_STORAGE_KEY = 'tubepolish_user_preset';

export function loadUserPreset(): PresetConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(USER_PRESET_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveUserPreset(preset: PresetConfig): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(USER_PRESET_STORAGE_KEY, JSON.stringify(preset));
  } catch {
    // Ignore storage errors
  }
}

export async function separateBackground(image: string): Promise<string> {
  const response = await fetch(`${API_URL}/separate-background`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(readErrorDetail(data, `Background separation failed with status ${response.status}`));
  }

  if (!data?.foreground) {
    throw new Error('No foreground cutout returned by the server');
  }

  return data.foreground as string;
}

const MAX_WIDTH = 1920;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image for composite'));
    img.src = src;
  });
}

/**
 * Bakes the multi-layer composite (background + foreground + adjustments)
 * into a single data URL.
 *
 * `displayWidth` is the width in CSS pixels of the editor canvas. The background blur uses
 * screen pixels, so the bake scales it by the ratio between the output image and the preview.
 */
export async function bakeComposite(
  backgroundSrc: string,
  layerSettings: LayerSettings,
  adjustments: Adjustments,
  displayWidth = 0
): Promise<string> {
  const bgImg = await loadImage(backgroundSrc);

  const scale = Math.min(1, MAX_WIDTH / bgImg.naturalWidth);
  const width = Math.round(bgImg.naturalWidth * scale);
  const height = Math.round(bgImg.naturalHeight * scale);
  const pixelScale = displayWidth > 0 ? width / displayWidth : Math.min(2, width / 1280);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is not available');

  // 1. Draw Background
  if (layerSettings.isSeparated && !layerSettings.showBackground) {
    ctx.fillStyle = layerSettings.backgroundColor || '#0f0f0f';
    ctx.fillRect(0, 0, width, height);
  } else {
    // If separated, apply background-specific blur and tone
    if (layerSettings.isSeparated) {
      const blurPx = Math.round(layerSettings.backgroundBlur * pixelScale);
      const bgFilter = `blur(${blurPx}px) brightness(${layerSettings.backgroundBrightness}%) saturate(${layerSettings.backgroundSaturation}%)`;
      ctx.save();
      ctx.filter = bgFilter;
      ctx.drawImage(bgImg, 0, 0, width, height);
      ctx.restore();
    } else {
      ctx.drawImage(bgImg, 0, 0, width, height);
    }
  }

  // 2. Draw Foreground (Person / Cutout)
  if (layerSettings.isSeparated && layerSettings.foregroundSrc && layerSettings.showForeground) {
    const fgImg = await loadImage(layerSettings.foregroundSrc);
    const fgFilter = `brightness(${layerSettings.foregroundBrightness}%)`;

    // Draw main sharp foreground on top
    ctx.filter = fgFilter;
    ctx.drawImage(fgImg, 0, 0, width, height);
    ctx.filter = 'none';
  }

  // 3. Apply Global Tone Adjustments if non-neutral
  const bVal = adjustments.brightness / 100;
  const cVal = adjustments.contrast / 100;
  const sVal = adjustments.saturation / 100;

  if (bVal !== 1 || cVal !== 1 || sVal !== 1) {
    const frame = ctx.getImageData(0, 0, width, height);
    const data = frame.data;

    const curve = new Uint8ClampedArray(256);
    for (let channel = 0; channel < 256; channel += 1) {
      curve[channel] = (channel * bVal - 128) * cVal + 128;
    }

    for (let index = 0; index < data.length; index += 4) {
      const red = curve[data[index]];
      const green = curve[data[index + 1]];
      const blue = curve[data[index + 2]];
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

      data[index] = luma + (red - luma) * sVal;
      data[index + 1] = luma + (green - luma) * sVal;
      data[index + 2] = luma + (blue - luma) * sVal;
    }
    ctx.putImageData(frame, 0, 0);
  }

  return canvas.toDataURL('image/jpeg', 0.94);
}
