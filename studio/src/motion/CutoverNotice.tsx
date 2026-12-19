import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import { Check, X } from '@phosphor-icons/react';
import type { CutoverPhase, CutoverStatusPayload } from '../../../shared/cutover-status';
import { useI18n } from '../i18n/I18n';
import { executeCutoverReload, navigateToCutoverTarget } from './useCutoverStatus';
import styles from './CutoverNotice.module.css';

function formatScheduledTime(
  iso: string | null,
  locale: string,
  t: (message: string, values?: Record<string, string | number>) => string,
): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  const now = new Date();
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();

  const timeStr = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(parsed);

  if (sameDay) {
    return t('Today {time}', { time: timeStr });
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(parsed);
}

export function CutoverTopBanner({
  status,
  dismissed,
  onDismiss,
}: {
  status: CutoverStatusPayload;
  dismissed: boolean;
  onDismiss: () => void;
}) {
  const { locale, t } = useI18n();
  if (status.phase !== 'announced' || dismissed) return null;

  const formattedTime = formatScheduledTime(status.scheduledStartAt, locale, t);
  const copy =
    status.message ??
    (formattedTime
      ? t(
          'OpenDesign Studio will upgrade at {time} (est. {minutes} min). Editing will pause briefly — please save your work ahead of time.',
          { time: formattedTime, minutes: status.estimatedDurationMinutes },
        )
      : t(
          'OpenDesign Studio will upgrade soon (est. {minutes} min). Editing will pause briefly — please save your work ahead of time.',
          { minutes: status.estimatedDurationMinutes },
        ));

  return (
    <aside
      className={styles.banner}
      role="status"
      aria-live="polite"
      data-cutover-banner="announced"
    >
      <div className={styles.bannerInner}>
        <p className={styles.bannerText}>
          <span className={styles.bannerLead}>
            <span className={styles.bannerDot} aria-hidden="true" />
            {t('Scheduled upgrade')}
          </span>
          <span className={styles.bannerSep} aria-hidden="true">·</span>
          {copy}
        </p>
      </div>
      <Button
        variant="plain"
        type="button"
        className={styles.bannerClose}
        aria-label={t('Dismiss upgrade notice')}
        onClick={onDismiss}
      >
        <X size={14} weight="bold" aria-hidden="true" />
      </Button>
    </aside>
  );
}

export function CutoverBlockingModal({
  status,
  checking,
  isPreview = false,
  onCheckNow,
}: {
  status: CutoverStatusPayload;
  checking: boolean;
  isPreview?: boolean;
  onCheckNow: () => void;
}) {
  const { t } = useI18n();
  const isMigrating = status.phase === 'migrating';
  const isCompleted = status.phase === 'completed';
  const open = isMigrating || isCompleted;

  const [totalCountdown, setTotalCountdown] = useState(5);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [previewSimulated, setPreviewSimulated] = useState(false);
  const reloadTriggeredRef = useRef(false);

  useEffect(() => {
    if (!isCompleted) {
      setSecondsLeft(null);
      setRefreshing(false);
      setPreviewSimulated(false);
      reloadTriggeredRef.current = false;
      return;
    }

    const jitter = isPreview
      ? 2
      : Math.floor(Math.random() * (Math.max(0, status.reloadJitterMaxSec) + 1));
    const initial = 3 + jitter;
    setTotalCountdown(initial);
    setSecondsLeft(initial);
    setPreviewSimulated(false);
    reloadTriggeredRef.current = false;

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(timer);
          if (!reloadTriggeredRef.current) {
            reloadTriggeredRef.current = true;
            if (isPreview) {
              setPreviewSimulated(true);
            } else {
              setRefreshing(true);
              const started = executeCutoverReload(status.targetUrl);
              if (!started) setRefreshing(false);
            }
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isCompleted, isPreview, status.reloadJitterMaxSec, status.targetUrl]);

  if (!open) return null;

  const handleEnterNow = () => {
    if (isPreview) {
      setSecondsLeft(0);
      setPreviewSimulated(true);
      return;
    }
    reloadTriggeredRef.current = true;
    setRefreshing(true);
    if (!navigateToCutoverTarget(status.targetUrl)) {
      setRefreshing(false);
    }
  };

  const progressPct =
    isCompleted && secondsLeft !== null && totalCountdown > 0
      ? Math.max(0, Math.min(100, ((totalCountdown - secondsLeft) / totalCountdown) * 100))
      : 0;

  return (
    <Dialog.Root
      open
      modal={!isPreview}
      disablePointerDismissal
      onOpenChange={() => {
        // Blocking upgrade modal cannot be dismissed while migration is active or completing.
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop forceRender className={styles.backdrop} />
        <Dialog.Popup
          role="alertdialog"
          data-cutover-modal={status.phase}
          className={styles.dialog}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
            }
            event.stopPropagation();
          }}
        >
          <div className={styles.topBar}>
            <span
              className={`${styles.statusLead} ${isCompleted ? styles.statusLeadCompleted : ''}`}
            >
              {isCompleted ? (
                <Check size={14} weight="bold" aria-hidden="true" />
              ) : (
                <span className={styles.liveDot} aria-hidden="true" />
              )}
              {isCompleted ? t('Upgrade complete') : t('Upgrade in progress')}
            </span>

            {!isCompleted && (
              <span className={styles.etaBadge}>
                {t('Est. {minutes} min', { minutes: status.estimatedDurationMinutes })}
              </span>
            )}
          </div>

          <div className={styles.headerBlock}>
            <Dialog.Title className={styles.title}>
              {isCompleted
                ? t('The new OpenDesign Studio is ready')
                : t('Upgrading OpenDesign Studio')}
            </Dialog.Title>

            <Dialog.Description className={styles.description}>
              {isCompleted
                ? secondsLeft !== null && secondsLeft > 0
                  ? t(
                      'Your projects and assets have been migrated. This page will refresh automatically in {seconds}s.',
                      { seconds: secondsLeft },
                    )
                  : t(
                      'Your projects and assets have been migrated. Refresh to enter the new OpenDesign Studio.',
                    )
                : status.message ??
                  t(
                    'Your projects, version history, and assets are safely preserved. Editing is temporarily paused while we finish migrating your data. This page will refresh automatically once ready.',
                  )}
            </Dialog.Description>
          </div>

          <div className={styles.progressRail} aria-hidden="true">
            {isCompleted ? (
              <div className={styles.progressFill} style={{ width: `${progressPct}%` }} />
            ) : (
              <div className={styles.progressIndeterminate} />
            )}
          </div>

          <ol className={styles.stepsCard}>
            <li className={`${styles.stepRow} ${styles.stepDone}`}>
              <span className={`${styles.stepIconWrap} ${styles.stepIconDone}`} aria-hidden="true">
                <Check size={11} weight="bold" />
              </span>
              <span>{t('Editing paused & existing work safely preserved')}</span>
            </li>

            <li className={`${styles.stepRow} ${isCompleted ? styles.stepDone : styles.stepActive}`}>
              <span
                className={`${styles.stepIconWrap} ${isCompleted ? styles.stepIconDone : styles.stepIconActive}`}
                aria-hidden="true"
              >
                {isCompleted ? (
                  <Check size={11} weight="bold" />
                ) : (
                  <span className={styles.stepActiveDot} />
                )}
              </span>
              <span>{t('Migrating data & switching to the new Studio')}</span>
            </li>

            <li className={`${styles.stepRow} ${isCompleted ? styles.stepDone : styles.stepPending}`}>
              <span
                className={`${styles.stepIconWrap} ${isCompleted ? styles.stepIconDone : styles.stepIconPending}`}
                aria-hidden="true"
              >
                {isCompleted ? <Check size={11} weight="bold" /> : null}
              </span>
              <span>{t('Refresh automatically to enter the new version')}</span>
            </li>
          </ol>

          {isCompleted ? (
            <div className={styles.completedActions}>
              <Button
                variant="plain"
                type="button"
                className={styles.primaryAction}
                disabled={refreshing}
                onClick={handleEnterNow}
              >
                {refreshing ? t('Refreshing…') : t('Enter new version now')}
              </Button>
              {previewSimulated && (
                <p className={styles.previewFeedback}>
                  {t('Preview mode: auto-refresh simulated (no actual page reload in preview).')}
                </p>
              )}
            </div>
          ) : (
            <div className={styles.footer}>
              <span className={styles.pollHint}>
                {checking ? t('Checking…') : t('Checking status automatically…')}
              </span>
              <Button
                variant="plain"
                type="button"
                className={styles.checkButton}
                disabled={checking}
                onClick={onCheckNow}
              >
                {checking ? t('Checking…') : t('Check now')}
              </Button>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const DEV_PREVIEW_OPTIONS: Array<{ phase: CutoverPhase; label: string }> = [
  { phase: 'normal', label: '正常' },
  { phase: 'announced', label: '早间预告' },
  { phase: 'migrating', label: '升级弹窗' },
  { phase: 'completed', label: '升级完成' },
];

/**
 * Local visual review toolbar rendered strictly in Vite DEV mode (`import.meta.env.DEV`),
 * completely eliminated from production bundles.
 */
export function CutoverDevPreviewBar({
  previewPhase,
  onSelectPhase,
}: {
  previewPhase: CutoverPhase | null;
  onSelectPhase: (phase: CutoverPhase | null) => void;
}) {
  if (!import.meta.env.DEV) return null;
  const active: CutoverPhase = previewPhase ?? 'normal';
  return (
    <div className={styles.devSwitcher} data-cutover-dev-preview="true">
      <span className={styles.devSwitcherLabel}>切服视觉预览</span>
      {DEV_PREVIEW_OPTIONS.map((item) => {
        const isSelected = active === item.phase;
        return (
          <Button
            key={item.phase}
            variant="plain"
            type="button"
            className={`${styles.devPill} ${isSelected ? styles.devPillActive : ''}`}
            onClick={() => onSelectPhase(item.phase === 'normal' ? null : item.phase)}
          >
            {item.label}
          </Button>
        );
      })}
    </div>
  );
}
