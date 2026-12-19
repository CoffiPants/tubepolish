'use client';

import { useEffect, useRef, useState } from 'react';
import { NEUTRAL_ADJUSTMENTS, isNeutral, toFilter } from '@/lib/adjust';
import type { Adjustments } from '@/lib/adjust';
import {
  BUILTIN_PRESETS,
  DEFAULT_LAYER_SETTINGS,
  bakeComposite,
  separateBackground,
} from '@/lib/editor';
import type { LayerSettings, PresetConfig } from '@/lib/editor';
import styles from './ThumbnailEditor.module.css';

interface ThumbnailEditorProps {
  imageSrc: string;
  originalSrc?: string | null;
  isDarkMode: boolean;
  onApply: (newImageSrc: string) => void;
  onClose?: () => void;
  onAiEdit?: () => void;
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onChange: (value: number) => void;
}

function Slider({ label, value, min, max, suffix = '', onChange }: SliderProps) {
  return (
    <label className={styles.slider}>
      <span className={styles.sliderHead}>
        <span>{label}</span>
        <output>
          {value}
          {suffix}
        </output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export default function ThumbnailEditor({
  imageSrc,
  originalSrc,
  isDarkMode,
  onApply,
  onAiEdit,
}: ThumbnailEditorProps) {
  const [layers, setLayers] = useState<LayerSettings>({ ...DEFAULT_LAYER_SETTINGS });
  const [adjustments, setAdjustments] = useState<Adjustments>(NEUTRAL_ADJUSTMENTS);
  const [isSeparating, setIsSeparating] = useState(false);
  const [separationError, setSeparationError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [stageWidth, setStageWidth] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);

  // The blur slider is in screen pixels. Track the rendered canvas width so the bake
  // can scale it to the full image resolution.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStageWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleSeparate = async () => {
    setIsSeparating(true);
    setSeparationError(null);
    try {
      const cutout = await separateBackground(imageSrc);
      setLayers((prev) => ({
        ...prev,
        isSeparated: true,
        foregroundSrc: cutout,
      }));
    } catch (err) {
      setSeparationError(err instanceof Error ? err.message : 'Failed to separate background');
    } finally {
      setIsSeparating(false);
    }
  };

  const applyPreset = async (preset: PresetConfig) => {
    setActivePresetId(preset.id);

    const values = {
      foregroundBrightness: preset.foregroundBrightness,
      backgroundBlur: preset.backgroundBlur,
      backgroundBrightness: preset.backgroundBrightness,
      backgroundSaturation: preset.backgroundSaturation,
    };
    setLayers((prev) => ({ ...prev, ...values }));

    if (layers.isSeparated) return;

    setIsSeparating(true);
    setSeparationError(null);
    try {
      const cutout = await separateBackground(imageSrc);
      setLayers((prev) => ({
        ...prev,
        ...values,
        isSeparated: true,
        foregroundSrc: cutout,
      }));
    } catch (err) {
      setSeparationError(err instanceof Error ? err.message : 'Failed to separate background');
    } finally {
      setIsSeparating(false);
    }
  };

  const handleRevertCutout = () => {
    setLayers({ ...DEFAULT_LAYER_SETTINGS });
    setActivePresetId(null);
  };

  const handleApply = async () => {
    setIsApplying(true);
    setApplyError(null);
    try {
      const baked = await bakeComposite(imageSrc, layers, adjustments, stageWidth);
      onApply(baked);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : 'Could not bake composite image');
    } finally {
      setIsApplying(false);
    }
  };

  const saveFile = (src: string, suffix: string) => {
    const link = document.createElement('a');
    link.href = src;
    link.download = `thumbnail-${suffix}.jpg`;
    link.click();
  };

  const handleDownload = async (cutout: boolean) => {
    if (cutout && layers.foregroundSrc) {
      saveFile(layers.foregroundSrc, 'cutout');
      return;
    }
    try {
      const baked = await bakeComposite(imageSrc, layers, adjustments, stageWidth);
      saveFile(baked, 'edited');
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : 'Could not render download');
    }
  };

  const getForegroundStyle = () => {
    return { filter: `brightness(${layers.foregroundBrightness}%)` };
  };

  const getBackgroundStyle = () => {
    const filters = [
      `brightness(${layers.backgroundBrightness}%)`,
      `saturate(${layers.backgroundSaturation}%)`,
    ];
    if (layers.backgroundBlur > 0) filters.push(`blur(${layers.backgroundBlur}px)`);
    return {
      filter: filters.join(' '),
      transform: layers.backgroundBlur > 0 ? 'scale(1.04)' : undefined,
    };
  };

  const globalFilter = toFilter(adjustments);
  const canApply = layers.isSeparated || !isNeutral(adjustments);
  const compareSrc = originalSrc ?? imageSrc;

  return (
    <div
      className={`${styles.editor} ${isDarkMode ? styles.dark : ''}`}
      data-theme={isDarkMode ? 'dark' : 'light'}
    >
      <section className={styles.stage} aria-label="Editor canvas">
        <div className={styles.stageHead}>
          <span className={styles.meta}>
            16:9
            {layers.isSeparated && <span className={styles.dot}>Subject separated</span>}
          </span>
          <button
            type="button"
            className={styles.ghost}
            onMouseDown={() => setIsComparing(true)}
            onMouseUp={() => setIsComparing(false)}
            onMouseLeave={() => setIsComparing(false)}
            onTouchStart={() => setIsComparing(true)}
            onTouchEnd={() => setIsComparing(false)}
          >
            Hold to compare
          </button>
        </div>

        <div className={styles.canvas} ref={stageRef}>
          {isComparing ? (
            <img src={compareSrc} alt="Original thumbnail" className={styles.fill} />
          ) : (
            <div className={styles.layers} style={{ filter: globalFilter }}>
              {layers.isSeparated ? (
                layers.showBackground ? (
                  <img
                    src={imageSrc}
                    alt="Background"
                    className={styles.fill}
                    style={getBackgroundStyle()}
                  />
                ) : (
                  <div
                    className={styles.fill}
                    style={{ background: layers.backgroundColor }}
                  />
                )
              ) : (
                <img src={imageSrc} alt="Thumbnail" className={styles.fill} />
              )}

              {layers.isSeparated && layers.foregroundSrc && layers.showForeground && (
                <img
                  src={layers.foregroundSrc}
                  alt="Separated subject"
                  className={`${styles.fill} ${styles.foreground}`}
                  style={getForegroundStyle()}
                />
              )}
            </div>
          )}
        </div>
      </section>

      <aside className={styles.panel} aria-label="Editor controls">
        <section className={styles.group}>
          <h2 className={styles.title}>Subject</h2>

          {!layers.isSeparated ? (
            <>
              <p className={styles.hint}>
                Cut the subject out of the background, then adjust brightness and the background.
              </p>
              <button
                type="button"
                className={styles.primary}
                onClick={handleSeparate}
                disabled={isSeparating}
              >
                {isSeparating ? 'Separating…' : 'Separate subject'}
              </button>
              {onAiEdit && (
                <button type="button" className={styles.secondary} onClick={onAiEdit}>
                  Edit with AI
                </button>
              )}
              {separationError && <p className={styles.error}>{separationError}</p>}
            </>
          ) : (
            <>
              <div className={styles.presets}>
                {BUILTIN_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`${styles.chip} ${
                      activePresetId === preset.id ? styles.chipActive : ''
                    }`}
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>

              <label className={styles.switch}>
                <span>Show subject</span>
                <input
                  type="checkbox"
                  checked={layers.showForeground}
                  onChange={(event) =>
                    setLayers((l) => ({ ...l, showForeground: event.target.checked }))
                  }
                />
              </label>

              {layers.showForeground && (
                <>
                  <Slider
                    label="Brightness"
                    value={layers.foregroundBrightness}
                    min={60}
                    max={150}
                    suffix="%"
                    onChange={(value) => {
                      setActivePresetId(null);
                      setLayers((l) => ({ ...l, foregroundBrightness: value }));
                    }}
                  />
                </>
              )}

              <div className={styles.rule} />

              <label className={styles.switch}>
                <span>Show background</span>
                <input
                  type="checkbox"
                  checked={layers.showBackground}
                  onChange={(event) =>
                    setLayers((l) => ({ ...l, showBackground: event.target.checked }))
                  }
                />
              </label>

              {layers.showBackground && (
                <>
                  <Slider
                    label="Dim"
                    value={layers.backgroundBrightness}
                    min={20}
                    max={130}
                    suffix="%"
                    onChange={(value) => {
                      setActivePresetId(null);
                      setLayers((l) => ({ ...l, backgroundBrightness: value }));
                    }}
                  />
                  <Slider
                    label="Blur"
                    value={layers.backgroundBlur}
                    min={0}
                    max={20}
                    suffix="px"
                    onChange={(value) => {
                      setActivePresetId(null);
                      setLayers((l) => ({ ...l, backgroundBlur: value }));
                    }}
                  />
                  <Slider
                    label="Background saturation"
                    value={layers.backgroundSaturation}
                    min={0}
                    max={200}
                    suffix="%"
                    onChange={(value) => {
                      setActivePresetId(null);
                      setLayers((l) => ({ ...l, backgroundSaturation: value }));
                    }}
                  />
                  <label className={styles.switch}>
                    <span>Monochrome</span>
                    <input
                      type="checkbox"
                      checked={layers.backgroundSaturation === 0}
                      onChange={(event) => {
                        setActivePresetId(null);
                        setLayers((l) => ({
                          ...l,
                          backgroundSaturation: event.target.checked ? 0 : 100,
                        }));
                      }}
                    />
                  </label>
                </>
              )}

              {!layers.showBackground && (
                <label className={styles.switch}>
                  <span>Background color</span>
                  <input
                    type="color"
                    value={layers.backgroundColor}
                    onChange={(event) =>
                      setLayers((l) => ({ ...l, backgroundColor: event.target.value }))
                    }
                  />
                </label>
              )}

              <button type="button" className={styles.link} onClick={handleRevertCutout}>
                Revert cutout
              </button>
            </>
          )}
        </section>

        <section className={styles.group}>
          <div className={styles.groupHead}>
            <h2 className={styles.title}>Tone</h2>
            <button
              type="button"
              className={styles.link}
              onClick={() => setAdjustments(NEUTRAL_ADJUSTMENTS)}
              disabled={isNeutral(adjustments)}
            >
              Reset
            </button>
          </div>
          <Slider
            label="Brightness"
            value={adjustments.brightness}
            min={50}
            max={150}
            suffix="%"
            onChange={(value) => setAdjustments((p) => ({ ...p, brightness: value }))}
          />
          <Slider
            label="Contrast"
            value={adjustments.contrast}
            min={50}
            max={150}
            suffix="%"
            onChange={(value) => setAdjustments((p) => ({ ...p, contrast: value }))}
          />
          <Slider
            label="Saturation"
            value={adjustments.saturation}
            min={0}
            max={200}
            suffix="%"
            onChange={(value) => setAdjustments((p) => ({ ...p, saturation: value }))}
          />
        </section>

        <section className={styles.group}>
          <button
            type="button"
            className={styles.primary}
            onClick={handleApply}
            disabled={isApplying || !canApply}
          >
            {isApplying ? 'Applying…' : 'Apply to thumbnail'}
          </button>
          <div className={styles.row}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => handleDownload(false)}
            >
              Download
            </button>
            {layers.foregroundSrc && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => handleDownload(true)}
              >
                Download cutout
              </button>
            )}
          </div>
          {!canApply && <p className={styles.hint}>Separate the subject or change the tone first.</p>}
          {applyError && <p className={styles.error}>{applyError}</p>}
        </section>
      </aside>
    </div>
  );
}
