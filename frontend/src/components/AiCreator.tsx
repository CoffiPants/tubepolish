'use client';

import { useEffect, useState } from 'react';
import { readErrorDetail } from '@/lib/analysis';
import { generateWithPuter, isPuterEnabled, loadPuter } from '@/lib/puter';
import styles from './AiCreator.module.css';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000';

const CREATE_EXAMPLES = [
  { label: 'Creator portrait', prompt: 'A creator with a surprised expression, warm rim light, and a clean dark background.' },
  { label: 'Before and after', prompt: 'A clear before-and-after scene with bold colors and a simple split layout.' },
  { label: 'Tech product', prompt: 'A close-up tech product with dramatic lighting and a blurred background.' },
];

const EDIT_EXAMPLES = [
  { label: 'Warm lighting', prompt: 'Add warm rim lighting to the subject and darken the background.' },
  { label: 'More contrast', prompt: 'Increase contrast and sharpen the main subject.' },
  { label: 'Clean background', prompt: 'Remove background distractions and emphasize the subject.' },
];

interface AiCreatorProps {
  onClose: () => void;
  referenceImage: string | null;
  isDarkMode: boolean;
  onUse: (dataUrl: string) => void;
  initialPrompt?: string | null;
  initialProvider?: string | null;
  initialMode?: 'create' | 'edit';
}

interface ProviderOption {
  id: string;
  label: string;
  image_model: string;
  supports_editing: boolean;
  estimated_cost_usd: number;
  ready: boolean;
}

interface GeneratorConfig {
  provider: string;
  image_model: string;
  supports_editing: boolean;
  max_variants: number;
  providers?: ProviderOption[];
}

const DEFAULT_CONFIG: GeneratorConfig = {
  provider: 'nanobanana',
  image_model: 'nanobanana',
  supports_editing: true,
  max_variants: 3,
};

// Client-side engine. It is not part of the backend catalog because Puter runs
// in the browser and needs no key from the server.
const PUTER_PROVIDER: ProviderOption = {
  id: 'puter',
  label: 'Puter (free)',
  image_model: 'gemini-nano-banana-3',
  supports_editing: true,
  estimated_cost_usd: 0,
  ready: true,
};

function formatCost(value: number): string {
  return value > 0 ? `≈ $${value.toFixed(3)}` : 'Free allowance';
}

const AiCreator = ({
  onClose,
  referenceImage,
  isDarkMode,
  onUse,
  initialPrompt,
  initialProvider,
  initialMode,
}: AiCreatorProps) => {
  const [mode, setMode] = useState<'create' | 'edit'>(
    initialMode ?? (referenceImage ? 'edit' : 'create')
  );
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [variants, setVariants] = useState(1);
  const [imageSize, setImageSize] = useState<'1K' | '2K'>('1K');
  const [useReference, setUseReference] = useState(Boolean(referenceImage && (initialMode === 'edit' || !initialMode)));
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const [lastCost, setLastCost] = useState<number | null>(null);
  const [lastProvider, setLastProvider] = useState<string | null>(null);
  const [config, setConfig] = useState<GeneratorConfig>(DEFAULT_CONFIG);
  const [selectedProviderId, setSelectedProviderId] = useState(
    initialProvider ?? DEFAULT_CONFIG.provider
  );

  const providers = config.providers
    ? [...config.providers, ...(isPuterEnabled() ? [PUTER_PROVIDER] : [])]
    : [];
  const activeProvider =
    providers.find((item) => item.id === selectedProviderId) ??
    providers.find((item) => item.id === config.provider);
  const isEditMode = mode === 'edit' && Boolean(referenceImage);
  const editProvider = providers.find((item) => item.supports_editing && item.ready);
  const engineOptions = providers.filter((item) => !isEditMode || item.supports_editing);
  const noEditProvider = isEditMode && providers.length > 0 && !editProvider;
  const unitCost = activeProvider?.estimated_cost_usd ?? 0;
  const estimatedCost = unitCost * variants;
  const canGenerate =
    prompt.trim().length >= 3 &&
    !isLoading &&
    !noEditProvider &&
    (isEditMode || (activeProvider?.ready ?? true));

  useEffect(() => {
    if (selectedProviderId === 'puter') void loadPuter().catch(() => undefined);
  }, [selectedProviderId]);


  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    fetch(`${API_URL}/config`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: GeneratorConfig | null) => {
        if (!active || !data) return;
        setConfig(data);
        const available = [
          ...(data.providers ?? []),
          ...(isPuterEnabled() ? [PUTER_PROVIDER] : []),
        ];

        if (mode === 'edit' && referenceImage) {
          // Editing needs a provider that accepts a reference image.
          const editable = available.find(
            (item) => item.supports_editing && item.ready
          );
          if (editable) {
            setSelectedProviderId(editable.id);
            setUseReference(true);
          }
        } else {
          const preferred =
            available.find((item) => item.id === initialProvider && item.ready) ??
            available.find((item) => item.id === data.provider && item.ready) ??
            available.find((item) => item.ready);
          if (preferred) {
            setSelectedProviderId(preferred.id);
            if (!preferred.supports_editing) setUseReference(false);
          }
        }

        setVariants((current) => Math.min(current, Math.max(1, data.max_variants)));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [initialProvider, referenceImage, mode]);

  const selectProvider = (provider: ProviderOption) => {
    setSelectedProviderId(provider.id);
    if (!provider.supports_editing) {
      setUseReference(false);
      if (mode === 'edit') setMode('create');
    }
  };

  const handleModeSwitch = (newMode: 'create' | 'edit') => {
    setMode(newMode);
    setError(null);
    if (newMode === 'edit') {
      const editable = providers.find(
        (item) => item.supports_editing && item.ready
      );
      if (editable) setSelectedProviderId(editable.id);
      setUseReference(true);
    } else {
      setUseReference(false);
    }
  };

  const generate = async () => {
    if (!canGenerate) return;
    setIsLoading(true);
    setError(null);
    setResults([]);
    setLastCost(null);
    setLastProvider(null);

    const isEditing = mode === 'edit' && Boolean(referenceImage) && useReference;

    try {
      if (selectedProviderId === 'puter') {
        const images = await generateWithPuter({
          prompt: prompt.trim(),
          variants,
          aspectRatio: '16:9',
          imageSize,
          referenceImage: isEditing ? referenceImage : null,
        });
        setResults(images);
        setLastCost(0);
        setLastProvider('puter');
        return;
      }

      const response = await fetch(`${API_URL}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          variants,
          aspect_ratio: '16:9',
          image_size: imageSize,
          provider: selectedProviderId,
          reference_image: isEditing ? referenceImage : null,
        }),
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(readErrorDetail(data, `Generation failed with status ${response.status}`));
      }
      setResults((data?.images ?? []).map((image: { data_url: string }) => image.data_url));
      setLastCost(typeof data?.estimated_cost_usd === 'number' ? data.estimated_cost_usd : null);
      setLastProvider(selectedProviderId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Generation failed');
    } finally {
      setIsLoading(false);
    }
  };

  const activeExamples = mode === 'edit' ? EDIT_EXAMPLES : CREATE_EXAMPLES;

  return (
    <div
      className={`${styles.backdrop} ${isDarkMode ? styles.dark : ''}`}
      data-theme={isDarkMode ? 'dark' : 'light'}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="ai-creator-title">
        <header className={styles.header}>
          <div>
            <h2 id="ai-creator-title">
              {mode === 'edit' ? 'Edit thumbnail' : 'Create thumbnail'}
            </h2>
          </div>
          <button className={styles.closeButton} type="button" onClick={onClose} aria-label="Close AI creator">
            ×
          </button>
        </header>

        {referenceImage && (
          <div className={styles.modeTabs} role="tablist" aria-label="AI Mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'edit'}
              className={`${styles.modeTab} ${mode === 'edit' ? styles.modeTabActive : ''}`}
              onClick={() => handleModeSwitch('edit')}
            >
              Edit
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'create'}
              className={`${styles.modeTab} ${mode === 'create' ? styles.modeTabActive : ''}`}
              onClick={() => handleModeSwitch('create')}
            >
              Create
            </button>
          </div>
        )}

        {mode === 'edit' && referenceImage && (
          <div className={styles.editTargetCard}>
            <div className={styles.editTargetThumb}>
              <img src={referenceImage} alt="Current thumbnail to edit" />
            </div>
            <div className={styles.editTargetInfo}>
              <strong>Current thumbnail</strong>
            </div>
          </div>
        )}

        {engineOptions.length > 1 && (
          <>
            <span className={styles.label}>Generation Engine</span>
            <div className={styles.engines} role="group" aria-label="Image generation engine">
              {engineOptions.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  className={`${styles.engineButton} ${
                    provider.id === selectedProviderId ? styles.engineActive : ''
                  }`}
                  aria-pressed={provider.id === selectedProviderId}
                  disabled={!provider.ready}
                  onClick={() => selectProvider(provider)}
                >
                  <strong>{provider.label}</strong>
                  <small>
                    {provider.id === 'puter'
                      ? 'Your Puter account'
                      : provider.ready
                        ? provider.id === 'nanobanana'
                          ? `Recommended · ${formatCost(provider.estimated_cost_usd)} per image`
                          : `${formatCost(provider.estimated_cost_usd)} per image`
                        : 'Not configured'}
                  </small>
                </button>
              ))}
            </div>
            {selectedProviderId === 'puter' && (
              <p className={styles.hint}>
                Puter runs in your browser and uses your own Puter account. A sign-in window may
                open the first time. TubePolish is not charged.
              </p>
            )}
          </>
        )}

        <label className={styles.label} htmlFor="ai-prompt">
          Prompt
        </label>
        <textarea
          id="ai-prompt"
          className={styles.prompt}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={
            mode === 'edit'
              ? 'Describe the change you want…'
              : 'Describe your thumbnail idea…'
          }
          rows={2}
          maxLength={2000}
          autoFocus
        />

        <div className={styles.examples}>
          {activeExamples.map((example) => (
            <button
              key={example.label}
              type="button"
              className={styles.example}
              title={example.prompt}
              onClick={() => setPrompt(example.prompt)}
            >
              {example.label}
            </button>
          ))}
        </div>

        <div className={styles.options}>
          <div className={styles.option}>
            <span className={styles.label}>Images</span>
            <div className={styles.segmented} role="group" aria-label="Number of images">
              {[1, 2, 3].map((count) => (
                <button
                  key={count}
                  type="button"
                  className={`${styles.segmentButton} ${variants === count ? styles.segmentActive : ''}`}
                  aria-pressed={variants === count}
                  disabled={count > config.max_variants}
                  onClick={() => setVariants(count)}
                >
                  {count}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.option}>
            <span className={styles.label}>Resolution</span>
            <div className={styles.segmented} role="group" aria-label="Output resolution">
              {(['1K', '2K'] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className={`${styles.segmentButton} ${imageSize === size ? styles.segmentActive : ''}`}
                  aria-pressed={imageSize === size}
                  disabled={selectedProviderId === 'cloudflare'}
                  onClick={() => setImageSize(size)}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>

          <span className={styles.costLine} aria-live="polite">
            {selectedProviderId === 'puter'
              ? 'Free with your Puter account'
              : unitCost > 0
                ? `${formatCost(estimatedCost)} ${variants === 1 ? 'per image' : 'total'}`
                : 'Free allowance'}
          </span>
        </div>

        <button
          className={styles.generateButton}
          type="button"
          onClick={generate}
          disabled={!canGenerate}
        >
          {isLoading
            ? 'Generating…'
            : results.length
              ? (mode === 'edit' ? 'Re-edit thumbnail' : 'Generate again')
              : (mode === 'edit' ? 'Generate edit' : 'Generate thumbnail')}
          <span aria-hidden="true">↗</span>
        </button>

        {noEditProvider && (
          <p className={styles.error}>
            No engine can edit an existing thumbnail. Add NANOBANANA_API_KEY on the backend or
            enable Puter. The free Cloudflare engine only creates new images.
          </p>
        )}

        {error && <p className={styles.error}>{error}</p>}

        {/* Results */}
        {results.length > 0 && (
          <div className={styles.resultsArea}>
            <h3 className={styles.resultsHeading}>
              {mode === 'edit' ? 'AI Edit Comparison' : 'Generated Thumbnails'}
            </h3>

            {mode === 'edit' && referenceImage ? (
              <div className={styles.comparisonGrid}>
                <figure className={styles.comparisonCard}>
                  <div className={styles.resultImageWrapper}>
                    <img src={referenceImage} alt="Original thumbnail" />
                  </div>
                  <figcaption className={styles.comparisonCaption}>Original</figcaption>
                </figure>

                <div className={styles.editsColumn}>
                  {results.map((dataUrl, index) => (
                    <figure className={styles.comparisonCard} key={`${index}-${dataUrl.slice(-24)}`}>
                      <div className={styles.resultImageWrapper}>
                        <img src={dataUrl} alt={`AI edit ${index + 1}`} />
                      </div>
                      <figcaption className={styles.comparisonCaption}>
                        <span>AI edit {index + 1}</span>
                        <button
                          type="button"
                          className={styles.useButton}
                          onClick={() => onUse(dataUrl)}
                        >
                          Apply this edit
                        </button>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            ) : (
              <div className={styles.results}>
                {results.map((dataUrl, index) => (
                  <figure className={styles.result} key={dataUrl.slice(-24) + index}>
                    <img src={dataUrl} alt={`Generated thumbnail ${index + 1}`} />
                    <button type="button" className={styles.useButton} onClick={() => onUse(dataUrl)}>
                      Use this
                    </button>
                  </figure>
                ))}
              </div>
            )}
          </div>
        )}

        {results.length > 0 && lastCost !== null && (
          <p className={styles.status}>
            {lastProvider === 'puter'
              ? `Generated ${results.length} ${results.length === 1 ? 'image' : 'images'} on your Puter account. TubePolish was not charged.`
              : lastCost > 0
                ? `Generated ${results.length} ${results.length === 1 ? 'image' : 'images'} for about $${lastCost.toFixed(3)}.`
                : `Generated ${results.length} ${results.length === 1 ? 'image' : 'images'} within the free allowance.`}
          </p>
        )}

      </div>
    </div>
  );
};

export default AiCreator;
