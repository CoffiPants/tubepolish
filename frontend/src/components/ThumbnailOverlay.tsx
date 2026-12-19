'use client';

import type { CriterionKey, PointOfInterest } from '@/lib/analysis';
import styles from './ThumbnailOverlay.module.css';

interface ThumbnailOverlayProps {
  imageSrc: string;
  points: PointOfInterest[];
  activeCriterion: CriterionKey | null;
  activePointId: string | null;
  onPointChange: (id: string | null) => void;
  imageFilter?: string;
}

const ThumbnailOverlay = ({
  imageSrc,
  points,
  activeCriterion,
  activePointId,
  onPointChange,
  imageFilter,
}: ThumbnailOverlayProps) => (
  <figure className={styles.map}>
    <div className={styles.frame}>
      <img
        src={imageSrc}
        alt="Uploaded thumbnail with evidence markers"
        className={styles.image}
        style={imageFilter ? { filter: imageFilter } : undefined}
      />
      {points.map((point) => {
        const dimmed = activeCriterion !== null && point.criterion !== activeCriterion;
        const active = activePointId === point.id;

        return (
          <button
            key={point.id}
            type="button"
            className={[
              styles.marker,
              point.sentiment === 'good' ? styles.good : styles.bad,
              dimmed ? styles.dimmed : '',
              active ? styles.active : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
            data-tip={`${point.label}: ${point.comment}`}
            aria-label={`${point.label}. ${point.comment}`}
            onMouseEnter={() => onPointChange(point.id)}
            onMouseLeave={() => onPointChange(null)}
            onFocus={() => onPointChange(point.id)}
            onBlur={() => onPointChange(null)}
          >
            <span className={styles.dot} />
          </button>
        );
      })}
    </div>
    <figcaption className={styles.caption}>
      <span>Evidence map</span>
      <span className={styles.legend}>
        <i className={styles.legendGood} /> supports
        <i className={styles.legendBad} /> weakens
      </span>
    </figcaption>
  </figure>
);

export default ThumbnailOverlay;
