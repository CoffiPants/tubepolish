'use client';

import type { Adjustments } from '@/lib/adjust';
import { isNeutral } from '@/lib/adjust';
import styles from './ImageAdjuster.module.css';

interface ImageAdjusterProps {
  value: Adjustments;
  isApplying: boolean;
  error: string | null;
  isDarkMode: boolean;
  onChange: (next: Adjustments) => void;
  onReset: () => void;
  onApply: () => void;
}

const SLIDERS = [
  { key: 'brightness', label: 'Brightness', min: 50, max: 150, step: 1 },
  { key: 'contrast', label: 'Contrast', min: 50, max: 150, step: 1 },
  { key: 'saturation', label: 'Saturation', min: 0, max: 200, step: 1 },
] as const;

const ImageAdjuster = ({
  value,
  isApplying,
  error,
  isDarkMode,
  onChange,
  onReset,
  onApply,
}: ImageAdjusterProps) => (
  <section
    className={`${styles.panel} ${isDarkMode ? styles.dark : ''}`}
    data-theme={isDarkMode ? 'dark' : 'light'}
    aria-label="Image adjustments"
  >
    <div className={styles.header}>
      <h2>Adjust image</h2>
      <p>The preview updates as you drag. Apply writes the changes into the thumbnail.</p>
    </div>

    <div className={styles.sliders}>
      {SLIDERS.map(({ key, label, min, max, step }) => (
        <label className={styles.slider} key={key}>
          <span className={styles.row}>
            <span>{label}</span>
            <output>{value[key]}%</output>
          </span>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value[key]}
            onChange={(event) => onChange({ ...value, [key]: Number(event.target.value) })}
          />
        </label>
      ))}
    </div>

    {error && <p className={styles.error}>{error}</p>}

    <div className={styles.actions}>
      <button className={styles.reset} type="button" onClick={onReset} disabled={isNeutral(value)}>
        Reset
      </button>
      <button
        className={styles.apply}
        type="button"
        onClick={onApply}
        disabled={isApplying || isNeutral(value)}
      >
        {isApplying ? 'Applying…' : 'Apply to thumbnail'}
      </button>
    </div>
  </section>
);

export default ImageAdjuster;
