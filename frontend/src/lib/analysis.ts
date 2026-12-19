export type Sentiment = 'good' | 'bad';

export type CriterionKey = 'curiosity' | 'glance' | 'simplicity' | 'contrast';

export interface Criterion {
  key: CriterionKey;
  name: string;
  description: string;
  score: number | null;
  pros: string[];
  cons: string[];
}

export interface PointOfInterest {
  id: string;
  criterion: CriterionKey;
  x: number;
  y: number;
  label: string;
  comment: string;
  sentiment: Sentiment;
}

export interface TitleSegment {
  text: string;
  sentiment: Sentiment | null;
  label: string;
  comment: string;
}

export interface ImageMetrics {
  width: number;
  height: number;
  aspect_ratio: number;
  brightness: number;
  contrast: number;
  saturation: number;
  edge_density: number;
  colorfulness: number;
  contrast_at_feed_size: number;
}

export interface Analysis {
  criteria: Criterion[];
  points: PointOfInterest[];
  titleSegments: TitleSegment[];
  total: number | null;
  metrics: ImageMetrics | null;
  model: string | null;
}

export const CRITERIA_WEIGHTS: Record<CriterionKey, number> = {
  curiosity: 0.3,
  glance: 0.25,
  simplicity: 0.2,
  contrast: 0.25,
};

export const initialCriteria: Criterion[] = [
  {
    key: 'curiosity',
    name: 'Curiosity gap',
    description: 'How the title and thumbnail create interest while still matching the video.',
    score: null,
    pros: [],
    cons: [],
  },
  {
    key: 'glance',
    name: 'Glance test',
    description: 'Whether the main idea and any thumbnail text are clear at feed size.',
    score: null,
    pros: [],
    cons: [],
  },
  {
    key: 'simplicity',
    name: 'Simplicity & focus',
    description: 'How clearly the main subject stands apart from other visual details.',
    score: null,
    pros: [],
    cons: [],
  },
  {
    key: 'contrast',
    name: 'Standing out',
    description: 'Whether contrast and colour help the thumbnail catch the eye in a feed.',
    score: null,
    pros: [],
    cons: [],
  },
];

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000';

export function readErrorDetail(data: unknown, fallback: string): string {
  if (!data || typeof data !== 'object') return fallback;
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => (item && typeof item === 'object' ? (item as { msg?: string }).msg : null))
      .filter((item): item is string => Boolean(item));
    if (parts.length) return parts.join('; ');
  }
  return fallback;
}

export async function analyzeThumbnail(title: string, image: string): Promise<Analysis> {
  const response = await fetch(`${API_URL}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: title.trim(), image }),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(readErrorDetail(data, `Analysis failed with status ${response.status}`));
  }

  return {
    criteria: data.criteria ?? [],
    points: data.points ?? [],
    titleSegments: data.titleSegments ?? [],
    total: typeof data.total === 'number' ? data.total : null,
    metrics: data.metrics ?? null,
    model: typeof data.model === 'string' ? data.model : null,
  };
}
