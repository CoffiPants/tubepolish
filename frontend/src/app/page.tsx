'use client';

import { ChangeEvent, DragEvent, useMemo, useRef, useState } from 'react';
import AiCreator from '@/components/AiCreator';
import ThumbnailEditor from '@/components/ThumbnailEditor';
import ThumbnailOverlay from '@/components/ThumbnailOverlay';
import YouTubePreviews from '@/components/YouTubePreviews';
import { CRITERIA_WEIGHTS, analyzeThumbnail, initialCriteria } from '@/lib/analysis';
import type { Analysis, Criterion, CriterionKey } from '@/lib/analysis';
import styles from './page.module.css';

interface PriorityFix {
  text: string;
  criterion: Criterion;
  impact: number;
}

const buildFixPrompt = (fix: PriorityFix) =>
  `Rework the thumbnail to fix this issue: ${fix.text} Priority criterion: ${fix.criterion.name}. ` +
  'Keep one clear focal subject, strong contrast and a 16:9 composition that stays readable at small size.';

const MAX_UNDO = 10;

export default function Home() {
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [originalSrc, setOriginalSrc] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [activeTab, setActiveTab] = useState<'preview' | 'editor'>('preview');
  const [editorKey, setEditorKey] = useState(0);
  const [isDarkMode, setIsDarkMode] = useState(true);
  const [isBlurred, setIsBlurred] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [activeCriterion, setActiveCriterion] = useState<CriterionKey | null>(null);
  const [activePointId, setActivePointId] = useState<string | null>(null);
  const [isCreatorOpen, setIsCreatorOpen] = useState(false);
  const [creatorPrompt, setCreatorPrompt] = useState<string | null>(null);
  const [creatorProvider, setCreatorProvider] = useState<string | null>(null);
  const [creatorMode, setCreatorMode] = useState<'create' | 'edit'>('create');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const clearAnalysis = () => {
    setAnalysis(null);
    setActiveCriterion(null);
    setActivePointId(null);
    setAnalysisError(null);
  };

  const loadImage = (file?: File) => {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageSrc(reader.result);
        setOriginalSrc(reader.result);
        setUndoStack([]);
        setEditorKey((value) => value + 1);
        clearAnalysis();
      }
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    loadImage(event.currentTarget.files?.[0]);
    event.currentTarget.value = '';
  };

  const updateTitle = (value: string) => {
    setTitle(value);
    if (analysis) clearAnalysis();
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragging(false);
    loadImage(event.dataTransfer.files?.[0]);
  };

  const analyze = async () => {
    if (!title.trim() || !imageSrc || isAnalyzing) return;
    setIsAnalyzing(true);
    setAnalysisError(null);
    setActiveCriterion(null);
    setActivePointId(null);

    try {
      const result = await analyzeThumbnail(title, imageSrc);
      setAnalysis(result);
    } catch (caught) {
      setAnalysis(null);
      setAnalysisError(caught instanceof Error ? caught.message : 'Analysis failed');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const chooseImage = () => fileInputRef.current?.click();

  const openCreator = (promptText?: string, provider?: string, mode?: 'create' | 'edit') => {
    setCreatorPrompt(promptText ?? null);
    setCreatorProvider(provider ?? null);
    setCreatorMode(mode ?? (imageSrc ? 'edit' : 'create'));
    setIsCreatorOpen(true);
  };

  const closeCreator = () => {
    setIsCreatorOpen(false);
    setCreatorPrompt(null);
    setCreatorProvider(null);
  };

  // Clicking the logo returns to the empty home screen so the person can drop
  // a new image and type a new title. The light or dark choice is kept.
  const resetApp = () => {
    closeCreator();
    setImageSrc(null);
    setOriginalSrc(null);
    setUndoStack([]);
    setTitle('');
    setActiveTab('preview');
    setEditorKey((value) => value + 1);
    setIsBlurred(false);
    setIsDragging(false);
    clearAnalysis();
  };

  const commitImage = (nextImage: string) => {
    setUndoStack((stack) =>
      imageSrc ? [...stack, imageSrc].slice(-MAX_UNDO) : stack
    );
    setImageSrc(nextImage);
    setOriginalSrc((current) => current ?? nextImage);
    setEditorKey((value) => value + 1);
    clearAnalysis();
  };

  const undoImage = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack(undoStack.slice(0, -1));
    setImageSrc(previous);
    setEditorKey((value) => value + 1);
    clearAnalysis();
  };

  const useGeneratedImage = (dataUrl: string) => {
    commitImage(dataUrl);
    closeCreator();
  };

  const handleEditorApply = (newImage: string) => {
    commitImage(newImage);
    // The composite is now part of the thumbnail, so start the editor from
    // the baked image instead of re-applying the old cutout on top of it.
    setActiveTab('preview');
  };

  const downloadImage = () => {
    if (!imageSrc) return;
    const mime = imageSrc.slice(5, imageSrc.indexOf(';'));
    const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'thumbnail';
    const link = document.createElement('a');
    link.href = imageSrc;
    link.download = `${slug}.${extension}`;
    link.click();
  };

  const exportAnalysis = () => {
    if (!analysis) return;
    const report = {
      app: 'TubePolish',
      exportedAt: new Date().toISOString(),
      title: title.trim(),
      model: analysis.model,
      total: analysis.total,
      weights: CRITERIA_WEIGHTS,
      criteria: analysis.criteria,
      points: analysis.points,
      titleSegments: analysis.titleSegments,
      metrics: analysis.metrics,
      note: 'The total is an assessment of four design criteria, not a CTR prediction.',
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tubepolish-analysis.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  const criteria = analysis?.criteria ?? initialCriteria;

  const priorityFixes = useMemo<PriorityFix[]>(() => {
    if (!analysis) return [];
    const candidates = analysis.criteria.flatMap((criterion) => {
      const weight = CRITERIA_WEIGHTS[criterion.key];
      const gap = 100 - (criterion.score ?? 100);
      return criterion.cons.map((text, index) => ({
        text,
        criterion,
        impact: weight * gap * (index === 0 ? 1 : 0.6),
      }));
    });
    candidates.sort((left, right) => right.impact - left.impact);

    const used = new Set<CriterionKey>();
    return candidates
      .filter((fix) => {
        if (used.has(fix.criterion.key)) return false;
        used.add(fix.criterion.key);
        return true;
      })
      .slice(0, 3);
  }, [analysis]);

  /* Circular score ring helpers */
  const scoreRingProps = (() => {
    const r = 44;
    const circ = 2 * Math.PI * r;
    const pct = analysis ? Math.max(0, Math.min(100, analysis.total ?? 0)) / 100 : 0;
    const dash = pct * circ;
    return { r, circ, dash };
  })();

  const metricRows = analysis?.metrics
    ? [
        { label: 'Contrast (RMS)', value: analysis.metrics.contrast, hint: 'Spread of light and dark pixels.' },
        { label: 'Brightness', value: analysis.metrics.brightness, hint: 'Mean lightness from 0 to 1.' },
        { label: 'Saturation', value: analysis.metrics.saturation, hint: 'Mean colour intensity.' },
        { label: 'Edge density', value: analysis.metrics.edge_density, hint: 'Share of busy, high-detail pixels.' },
        {
          label: 'Contrast at feed size',
          value: analysis.metrics.contrast_at_feed_size,
          hint: 'Contrast after downscaling to 320 by 180 pixels.',
        },
      ]
    : [];

  return (
    <main
      className={`${styles.app} ${isDragging ? styles.dragging : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget as Node | null;
        if (!nextTarget || !event.currentTarget.contains(nextTarget)) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        className={styles.hiddenInput}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
      />

      {!imageSrc ? (
        <section
          className={`${styles.emptyScreen} ${isDarkMode ? styles.dark : ''}`}
          data-theme={isDarkMode ? 'dark' : 'light'}
        >
          <header className={styles.header}>
            <button
              className={styles.brand}
              type="button"
              onClick={resetApp}
              title="Start over"
              aria-label="TubePolish home, start over"
            >
              <span className={styles.brandIcon} aria-hidden="true">▶</span>
              Tube<span>Polish</span>
            </button>
            <div className={styles.headerTools}>
              <button
                className={styles.creatorHeaderButton}
                type="button"
                onClick={() => openCreator()}
              >
                AI creator
              </button>
              <div className={styles.modeGroup} role="group" aria-label="Preview theme">
                <button
                  className={`${styles.modeButton} ${!isDarkMode ? styles.modeButtonActive : ''}`}
                  type="button"
                  aria-pressed={!isDarkMode}
                  onClick={() => setIsDarkMode(false)}
                >
                  Light
                </button>
                <button
                  className={`${styles.modeButton} ${isDarkMode ? styles.modeButtonActive : ''}`}
                  type="button"
                  aria-pressed={isDarkMode}
                  onClick={() => setIsDarkMode(true)}
                >
                  Dark
                </button>
              </div>
            </div>
          </header>
          <div className={styles.uploadContent}>
            <span className={styles.eyebrow}>Thumbnail review</span>
            <h1 className={styles.heroHeading}>
              Make your thumbnail <span className={styles.heroAccent}>stand out</span>
            </h1>
            <p className={styles.heroSub}>
              Upload a thumbnail and a title. TubePolish scores them across four design criteria and
              shows how they look in the feed.
            </p>
            <button className={styles.dropZone} type="button" onClick={chooseImage}>
              <span className={styles.uploadIcon} aria-hidden="true">↑</span>
              <span className={styles.dropMainText}>Drop a thumbnail here</span>
              <span className={styles.dropSubText}>or click to choose an image</span>
              <span className={styles.formatBadges}>16:9 · PNG, JPG, WebP · up to 10 MB</span>
            </button>
            <input
              className={styles.uploadTitle}
              type="text"
              value={title}
              onChange={(event) => updateTitle(event.target.value)}
              placeholder="Video title"
              aria-label="Video title"
            />
            <div className={styles.creatorPrompt}>
              <button
                className={styles.creatorButton}
                type="button"
                onClick={() => openCreator()}
              >
                Create a thumbnail with AI
              </button>
            </div>
          </div>
        </section>
      ) : (
        <section
          className={`${styles.previewScreen} ${isDarkMode ? styles.dark : ''}`}
          data-theme={isDarkMode ? 'dark' : 'light'}
        >
          <header className={styles.header}>
            <button
              className={styles.brand}
              type="button"
              onClick={resetApp}
              title="Start over"
              aria-label="TubePolish home, start over"
            >
              <span className={styles.brandIcon} aria-hidden="true">▶</span>
              Tube<span>Polish</span>
            </button>
            <div className={styles.navTabs} role="tablist" aria-label="Workspace views">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'preview'}
                className={`${styles.navTab} ${activeTab === 'preview' ? styles.navTabActive : ''}`}
                onClick={() => setActiveTab('preview')}
              >
                <span>Previews &amp; Analysis</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'editor'}
                className={`${styles.navTab} ${activeTab === 'editor' ? styles.navTabActive : ''}`}
                onClick={() => setActiveTab('editor')}
              >
                <span>Editor</span>
              </button>
            </div>
            <div className={styles.headerTools}>
              <button
                className={styles.editAiButton}
                type="button"
                onClick={() => openCreator(undefined, undefined, 'edit')}
              >
                Edit with AI
              </button>
              <button
                className={styles.replaceButton}
                type="button"
                onClick={undoImage}
                disabled={undoStack.length === 0}
                title={
                  undoStack.length
                    ? 'Undo the last applied change'
                    : 'Nothing to undo'
                }
              >
                Undo
              </button>
              <button className={styles.replaceButton} type="button" onClick={chooseImage}>
                Replace image
              </button>
              <button className={styles.replaceButton} type="button" onClick={downloadImage}>
                Download image
              </button>
              <div className={styles.modeGroup} role="group" aria-label="Preview theme">
                <button
                  className={`${styles.modeButton} ${!isDarkMode ? styles.modeButtonActive : ''}`}
                  type="button"
                  aria-pressed={!isDarkMode}
                  onClick={() => setIsDarkMode(false)}
                >
                  Light
                </button>
                <button
                  className={`${styles.modeButton} ${isDarkMode ? styles.modeButtonActive : ''}`}
                  type="button"
                  aria-pressed={isDarkMode}
                  onClick={() => setIsDarkMode(true)}
                >
                  Dark
                </button>
              </div>
              {activeTab === 'preview' && (
                <button
                  className={`${styles.blurButton} ${isBlurred ? styles.blurButtonActive : ''}`}
                  type="button"
                  aria-pressed={isBlurred}
                  onClick={() => setIsBlurred((value) => !value)}
                >
                  Blur
                </button>
              )}
            </div>
          </header>

          {activeTab === 'editor' ? (
            <div className={styles.editorWorkspace}>
              <ThumbnailEditor
                key={editorKey}
                imageSrc={imageSrc}
                originalSrc={originalSrc}
                isDarkMode={isDarkMode}
                onApply={handleEditorApply}
                onAiEdit={() => openCreator(undefined, undefined, 'edit')}
              />
            </div>
          ) : (
            <div className={styles.workspace}>
              <section className={styles.previewColumn} aria-label="Preview placements">
                <label className={styles.titleField}>
                  <span>Video title</span>
                  <input
                    className={styles.previewTitleInput}
                    type="text"
                    value={title}
                    onChange={(event) => updateTitle(event.target.value)}
                    placeholder="Type the title you plan to publish"
                  />
                </label>

                {analysis && (
                  <ThumbnailOverlay
                    imageSrc={imageSrc}
                    points={analysis.points}
                    activeCriterion={activeCriterion}
                    activePointId={activePointId}
                    onPointChange={setActivePointId}
                  />
                )}

                <YouTubePreviews
                  imageSrc={imageSrc}
                  title={title}
                  isDarkMode={isDarkMode}
                  isBlurred={isBlurred}
                />
              </section>

            <aside className={styles.analysisPanel} aria-label="Thumbnail analysis">
              <div className={styles.scoreCard}>
                <div className={styles.scoreEyebrow}>
                  <span>Thumbnail score</span>
                </div>
                <div className={styles.scoreRingWrapper} aria-live="polite">
                  <svg className={styles.scoreRing} viewBox="0 0 100 100" aria-hidden="true">
                    <defs>
                      <linearGradient id="scoreGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                        <stop offset="0%" stopColor="#f56300" />
                        <stop offset="100%" stopColor="#ff8a3d" />
                      </linearGradient>
                    </defs>
                    <circle cx="50" cy="50" r={scoreRingProps.r} className={styles.scoreRingTrack} />
                    <circle
                      cx="50"
                      cy="50"
                      r={scoreRingProps.r}
                      className={styles.scoreRingFill}
                      strokeDasharray={`${scoreRingProps.dash} ${scoreRingProps.circ}`}
                      strokeDashoffset={scoreRingProps.circ * 0.25}
                      style={{ transition: 'stroke-dasharray 500ms cubic-bezier(0.4,0,0.2,1)' }}
                    />
                  </svg>
                  <div className={styles.scoreRingCenter}>
                    <span className={styles.scoreRingNumber}>{analysis?.total ?? '—'}</span>
                    {analysis && <span className={styles.scoreRingDenom}>/100</span>}
                  </div>
                </div>
                <button
                  className={styles.analyzeButton}
                  type="button"
                  onClick={analyze}
                  disabled={!title.trim() || isAnalyzing}
                >
                  {isAnalyzing ? 'Analyzing…' : analysis ? 'Analyze again' : 'Analyze thumbnail'}
                  <span aria-hidden="true">↗</span>
                </button>
                {analysisError && <p className={styles.analysisError}>{analysisError}</p>}
                {analysis && (
                  <div className={styles.scoreActions}>
                    <button type="button" className={styles.scoreAction} onClick={downloadImage}>
                      Download image
                    </button>
                    <button type="button" className={styles.scoreAction} onClick={exportAnalysis}>
                      Export run
                    </button>
                  </div>
                )}
              </div>

              {analysis && priorityFixes.length > 0 && (
                <div className={styles.fixCard}>
                  <h2>Priority fixes</h2>
                  <p className={styles.fixIntro}>
                    Ordered by criterion weight and the distance from a full score. The weakest
                    high-weight criterion comes first.
                  </p>
                  <ol className={styles.fixList}>
                    {priorityFixes.map((fix) => (
                      <li key={`${fix.criterion.key}-${fix.text}`} className={styles.fixItem}>
                        <span className={styles.fixCriterion}>
                          {fix.criterion.name} · {fix.criterion.score}/100
                        </span>
                        <p>{fix.text}</p>
                        <button
                          type="button"
                          className={styles.fixButton}
                          onClick={() => openCreator(buildFixPrompt(fix), undefined, 'edit')}
                        >
                          Fix with AI
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <details className={styles.criteriaPanel}>
                <summary>
                  <span>Score breakdown</span>
                  <span className={styles.summaryIcon} aria-hidden="true" />
                </summary>
                <div className={styles.criteriaList}>
                  {criteria.map((criterion) => (
                    <div
                      className={`${styles.criterion} ${
                        activeCriterion === criterion.key ? styles.criterionActive : ''
                      }`}
                      key={criterion.key}
                      onMouseEnter={() => setActiveCriterion(criterion.key)}
                      onMouseLeave={() => setActiveCriterion(null)}
                    >
                      <div className={styles.criterionTopline}>
                        <div className={styles.criterionName}>
                          <span>{criterion.name}</span>
                          <span
                            className={styles.help}
                            tabIndex={0}
                            aria-label={criterion.description}
                            data-tip={criterion.description}
                          >
                            ?
                          </span>
                        </div>
                        <strong>
                          {criterion.score === null ? '—' : criterion.score}
                          <small>{criterion.score === null ? '' : '/100'}</small>
                        </strong>
                      </div>
                      <div className={styles.scoreTrack} aria-hidden="true">
                        <span style={{ width: `${criterion.score ?? 0}%` }} />
                      </div>
                      {criterion.score !== null && (
                        <ul className={styles.findings}>
                          {criterion.pros.map((pro) => (
                            <li className={styles.findingGood} key={pro}>
                              <span aria-hidden="true">+</span>
                              {pro}
                            </li>
                          ))}
                          {criterion.cons.map((con) => (
                            <li className={styles.findingBad} key={con}>
                              <span aria-hidden="true">−</span>
                              {con}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </details>

              {analysis?.metrics && (
                <details className={styles.metricsPanel}>
                  <summary>
                    <span>Measured image properties</span>
                    <span className={styles.summaryIcon} aria-hidden="true" />
                  </summary>
                  <div className={styles.metricsList}>
                    {metricRows.map((metric) => (
                      <div className={styles.metricRow} key={metric.label}>
                        <div className={styles.metricTopline}>
                          <span className={styles.metricName} title={metric.hint}>
                            {metric.label}
                          </span>
                          <strong>{metric.value.toFixed(3)}</strong>
                        </div>
                        <div className={styles.metricTrack} aria-hidden="true">
                          <span style={{ width: `${Math.min(100, Math.max(0, metric.value * 100))}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className={styles.metricsNote}>
                    {analysis.metrics.width} × {analysis.metrics.height} px, aspect ratio{' '}
                    {analysis.metrics.aspect_ratio}. Pillow and NumPy compute these values; the vision model
                    uses them as evidence, not as fixed score rules.
                  </p>
                </details>
              )}

              {analysis && analysis.titleSegments.length > 0 && (
                <div className={styles.titleCard}>
                  <h2>Title breakdown</h2>
                  <p className={styles.titleText}>
                    {analysis.titleSegments.map((segment, index) => (
                      <span key={`${segment.text}-${segment.sentiment ?? 'neutral'}`}>
                        {index > 0 && ' '}
                        <span
                          className={`${styles.segment} ${
                            segment.sentiment === 'good'
                              ? styles.segmentGood
                              : segment.sentiment === 'bad'
                                ? styles.segmentBad
                                : ''
                          }`}
                          {...(segment.sentiment
                            ? {
                                tabIndex: 0,
                                'data-tip': `${segment.label}: ${segment.comment}`,
                              }
                            : {})}
                        >
                          {segment.text}
                        </span>
                      </span>
                    ))}
                  </p>
                </div>
              )}
            </aside>
          </div>
          )}
        </section>
      )}

      {isCreatorOpen && (
        <AiCreator
          onClose={closeCreator}
          referenceImage={imageSrc}
          isDarkMode={isDarkMode}
          onUse={useGeneratedImage}
          initialPrompt={creatorPrompt}
          initialProvider={creatorProvider}
          initialMode={creatorMode}
        />
      )}
    </main>
  );
}
