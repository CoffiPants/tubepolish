'use client';

// Puter.js is a browser-only SDK. It has no API key and no backend call: the
// person using the app signs in with their own Puter account, and Puter bills
// that account for the images. This is the "user-pays" model from
// https://developer.puter.com/tutorials/free-unlimited-nano-banana-api/
//
// It is optional. Set NEXT_PUBLIC_PUTER_ENABLED=0 to hide the engine.

const SCRIPT_ID = 'puter-sdk';
const SCRIPT_URL = 'https://js.puter.com/v2/';
const MODEL = 'gemini-nano-banana-3';

interface PuterImage {
  src: string;
}

interface PuterApi {
  auth: {
    isSignedIn: () => boolean;
    signIn: () => Promise<unknown>;
  };
  ai: {
    txt2img: (prompt: string, options: Record<string, unknown>) => Promise<PuterImage>;
  };
}

declare global {
  interface Window {
    puter?: PuterApi;
  }
}

let pending: Promise<PuterApi> | null = null;

export function isPuterEnabled(): boolean {
  return process.env.NEXT_PUBLIC_PUTER_ENABLED !== '0';
}

export function loadPuter(): Promise<PuterApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Puter only runs in the browser.'));
  }
  if (window.puter) return Promise.resolve(window.puter);
  if (pending) return pending;

  pending = new Promise<PuterApi>((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    const script = existing ?? document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = SCRIPT_URL;
    script.async = true;

    const cleanup = () => {
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };
    const onLoad = () => {
      cleanup();
      if (window.puter) resolve(window.puter);
      else reject(new Error('The Puter SDK loaded but did not register.'));
    };
    const onError = () => {
      cleanup();
      pending = null;
      reject(new Error('Could not load the Puter SDK. Check your connection and try again.'));
    };

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    if (!existing) document.head.appendChild(script);
  });

  return pending;
}

async function ensureSignedIn(puter: PuterApi): Promise<void> {
  if (puter.auth.isSignedIn()) return;
  await puter.auth.signIn();
  if (!puter.auth.isSignedIn()) {
    throw new Error('Puter sign-in was cancelled. Pick another engine or sign in again.');
  }
}

async function srcToDataUrl(src: string): Promise<string> {
  if (src.startsWith('data:')) return src;

  try {
    const response = await fetch(src);
    if (!response.ok) throw new Error(`status ${response.status}`);
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read the generated image.'));
      reader.readAsDataURL(blob);
    });
  } catch {
    // Fallback for a hosted URL without CORS headers: draw it on a canvas.
    return await new Promise<string>((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('No canvas context.');
          context.drawImage(image, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          reject(new Error('Could not download the generated image from Puter.'));
        }
      };
      image.onerror = () => reject(new Error('Could not download the generated image from Puter.'));
      image.src = src;
    });
  }
}

export interface PuterGenerateOptions {
  prompt: string;
  variants: number;
  aspectRatio?: string;
  imageSize?: '1K' | '2K';
  referenceImage?: string | null;
}

async function generateOne(puter: PuterApi, options: PuterGenerateOptions): Promise<string> {
  const [w, h] = (options.aspectRatio ?? '16:9').split(':').map(Number);
  const request: Record<string, unknown> = {
    model: MODEL,
    ratio: { w, h },
    quality: options.imageSize ?? '1K',
  };
  if (options.referenceImage) {
    request.input_image = options.referenceImage;
  }

  const image = await puter.ai.txt2img(options.prompt, request);
  if (!image?.src) throw new Error('Puter returned no image.');
  return srcToDataUrl(image.src);
}

export async function generateWithPuter(options: PuterGenerateOptions): Promise<string[]> {
  const puter = await loadPuter();
  await ensureSignedIn(puter);

  const count = Math.max(1, Math.min(3, options.variants));
  const settled = await Promise.allSettled(
    Array.from({ length: count }, () => generateOne(puter, options))
  );

  const images = settled
    .filter((item): item is PromiseFulfilledResult<string> => item.status === 'fulfilled')
    .map((item) => item.value);

  if (images.length === 0) {
    const first = settled.find((item) => item.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    const reason = first?.reason;
    throw new Error(
      reason instanceof Error ? reason.message : 'Puter could not generate an image.'
    );
  }

  return images;
}
