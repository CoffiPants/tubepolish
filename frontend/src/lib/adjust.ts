export interface Adjustments {
  brightness: number;
  contrast: number;
  saturation: number;
}

export const NEUTRAL_ADJUSTMENTS: Adjustments = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
};

export const isNeutral = (value: Adjustments): boolean =>
  value.brightness === NEUTRAL_ADJUSTMENTS.brightness &&
  value.contrast === NEUTRAL_ADJUSTMENTS.contrast &&
  value.saturation === NEUTRAL_ADJUSTMENTS.saturation;

export const toFilter = (value: Adjustments): string =>
  `brightness(${value.brightness}%) contrast(${value.contrast}%) saturate(${value.saturation}%)`;

/**
 * Bakes the adjustments into a new JPEG. The CSS filter is only a preview:
 * the analysis endpoint receives the pixels, so the values have to be
 * written into the image before it is sent.
 */
/** Longest edge of the baked image. The analyzer downsizes anyway, and a phone
 * photo at full size makes the canvas slow and the data URL huge. */
const MAX_WIDTH = 1920;

export async function bakeAdjustments(src: string, value: Adjustments): Promise<string> {
  if (isNeutral(value)) return src;

  const image = new Image();
  image.src = src;
  await image.decode();

  const scale = Math.min(1, MAX_WIDTH / image.naturalWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available in this browser');

  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const frame = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = frame.data;

  const brightness = value.brightness / 100;
  const contrast = value.contrast / 100;
  const saturation = value.saturation / 100;

  // Brightness and contrast are per-channel curves, so precompute them once.
  const curve = new Uint8ClampedArray(256);
  for (let channel = 0; channel < 256; channel += 1) {
    curve[channel] = (channel * brightness - 128) * contrast + 128;
  }

  for (let index = 0; index < data.length; index += 4) {
    const red = curve[data[index]];
    const green = curve[data[index + 1]];
    const blue = curve[data[index + 2]];
    const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

    data[index] = luma + (red - luma) * saturation;
    data[index + 1] = luma + (green - luma) * saturation;
    data[index + 2] = luma + (blue - luma) * saturation;
  }

  context.putImageData(frame, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.92);
}
