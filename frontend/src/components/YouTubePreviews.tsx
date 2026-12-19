'use client';

import React from 'react';
import styles from './YouTubePreviews.module.css';

interface YouTubePreviewsProps {
  imageSrc: string;
  title: string;
  isDarkMode: boolean;
  isBlurred: boolean;
  imageFilter?: string;
}

type PlacementSize = 'large' | 'small' | 'mobile' | 'sidebar';

const YouTubePreviews: React.FC<YouTubePreviewsProps> = ({
  imageSrc,
  title,
  isDarkMode,
  isBlurred,
  imageFilter,
}) => {
  const themeClass = isDarkMode ? styles.dark : styles.light;
  const displayTitle = title.trim() || 'Your video title';

  const card = (size: PlacementSize) => {
    const label =
      size === 'large' ? 'Large' : size === 'small' ? 'Small' : size === 'mobile' ? 'Full width' : 'Sidebar';
    const cardClass =
      size === 'large'
        ? styles.largeCard
        : size === 'small'
          ? styles.smallCard
          : size === 'mobile'
            ? styles.mobileCard
            : styles.sidebarCard;
    const thumbnail = (
      <div className={styles.thumbnailFrame}>
        <img
          src={imageSrc}
          alt="Video thumbnail"
          className={`${styles.thumbnail} ${isBlurred ? styles.blurred : ''}`}
          style={imageFilter ? { filter: imageFilter } : undefined}
        />
        <span className={styles.duration}>14:56</span>
      </div>
    );

    return (
      <article className={`${styles.videoCard} ${cardClass}`} aria-label={`${label} home feed preview`}>
        {size === 'sidebar' ? (
          <div className={styles.sidebarRow}>
            {thumbnail}
            <div className={styles.sidebarText}>
              <h4 title={displayTitle}>{displayTitle}</h4>
              <p>Your Channel</p>
              <p>123K views • 1 hour ago</p>
            </div>
          </div>
        ) : (
          <>
            {thumbnail}
            <div className={styles.videoInfo}>
              <span className={styles.avatar} aria-hidden="true">T</span>
              <div className={styles.videoText}>
                <h4 title={displayTitle}>{displayTitle}</h4>
                {size === 'mobile' ? (
                  <p>Your Channel • 123K views • 1 hour ago</p>
                ) : (
                  <>
                    <p>Your Channel</p>
                    <p>123K views • 1 hour ago</p>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </article>
    );
  };

  return (
    <section className={`${styles.previews} ${themeClass}`} aria-label="YouTube home feed previews">
      <section className={styles.previewGroup} aria-labelledby="desktop-home-heading">
        <h2 className={styles.sectionTitle} id="desktop-home-heading">Desktop home</h2>
        <div className={styles.homePlacements}>
          {card('large')}
          {card('small')}
        </div>
      </section>

      <section className={styles.previewGroup} aria-labelledby="sidebar-heading">
        <h2 className={styles.sectionTitle} id="sidebar-heading">Sidebar</h2>
        {card('sidebar')}
      </section>

      <section className={styles.previewGroup} aria-labelledby="mobile-home-heading">
        <h2 className={styles.sectionTitle} id="mobile-home-heading">Mobile home</h2>
        {card('mobile')}
      </section>
    </section>
  );
};

export default YouTubePreviews;
