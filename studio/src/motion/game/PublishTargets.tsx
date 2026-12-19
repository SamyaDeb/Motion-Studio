import { brand, designSystemAsset, platformIcons } from '../../../../packages/design-system/index.js';
import { Button } from 'open-design-ui/button';
import { useRef, useState } from 'react';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { useI18n } from '../../i18n/I18n';
import './publishTargets.css';

/** One mark in the tray: design-system artwork when bundled, otherwise a short text badge. */
interface Target { key: string; name: string; translate: boolean; icon?: keyof typeof platformIcons; badge: string }

/**
 * Where a finished game can be published, mirrored from OpenGame's Publish wizard
 * (`ENABLED_PUBLISH_PLATFORMS` and `PLAYABLE_NETWORKS` in OpenGame's gamePublish module).
 * Platforms sharing a mark (Douyin Mini Game and Douyin Interactive Space) show once.
 */
const platforms: Target[] = [
  { key: 'opendesign', name: 'OpenDesign', translate: false, badge: 'OD' },
  { key: 'wechat', name: 'WeChat Mini Game', translate: true, icon: 'wechat-minigame', badge: '微' },
  { key: 'douyin-minigame', name: 'Douyin Mini Game', translate: true, icon: 'douyin', badge: '抖' },
  { key: 'qq', name: 'QQ Mini Game', translate: true, icon: 'qq', badge: 'Q' },
  { key: 'taptap', name: 'TapTap', translate: true, badge: 'Tap' },
  { key: 'xiaohongshu', name: 'Xiaohongshu Mini Tool', translate: true, icon: 'xiaohongshu', badge: '书' },
  { key: 'itch', name: 'itch.io', translate: true, badge: 'it' },
  { key: 'telegram', name: 'Telegram Mini App', translate: true, icon: 'telegram', badge: 'TG' },
];

/** MRAID is a format several networks accept, not a network of its own, so it is left out. */
const networks: Target[] = [
  { key: 'applovin', name: 'AppLovin', translate: false, badge: 'AL' },
  { key: 'google', name: 'Google Ads', translate: false, icon: 'google-ads', badge: 'G' },
  { key: 'unity', name: 'Unity', translate: false, icon: 'unity', badge: 'U' },
  { key: 'meta', name: 'Meta', translate: false, icon: 'meta', badge: 'M' },
  { key: 'tiktok', name: 'TikTok / Pangle', translate: false, icon: 'tiktok', badge: 'TT' },
  { key: 'mintegral', name: 'Mintegral', translate: false, badge: 'MI' },
  { key: 'moloco', name: 'Moloco', translate: false, badge: 'MO' },
  { key: 'liftoff', name: 'Liftoff', translate: false, badge: 'LO' },
];

const featured = platforms.filter(target => ['wechat', 'douyin-minigame', 'qq', 'taptap', 'xiaohongshu'].includes(target.key));

function targetSource(target: Target): string | undefined {
  if (target.key === 'opendesign') return designSystemAsset(brand.loadingMark);
  return target.icon && designSystemAsset(platformIcons[target.icon]);
}

function TargetMark({ target }: { target: Target }) {
  const src = targetSource(target);
  return src
    ? <img className="om-game-target-icon" src={src} alt="" draggable={false} />
    : <span className="om-game-target-badge" aria-hidden="true">{target.badge}</span>;
}

export function PublishTargets() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const displayName = (target: Target) => target.translate ? t(target.name) : target.name;

  const changeOpen = (next: boolean, details?: { reason?: string }) => {
    if (details?.reason === 'trigger-press') {
      pinned.current = !pinned.current;
      setOpen(pinned.current);
      return;
    }
    if (!next && pinned.current && details?.reason === 'trigger-hover') return;
    if (!next) pinned.current = false;
    setOpen(next);
  };

  return (
    <div className="om-game-targets">
      <span>{t('Publish to')}</span>
      <ul className="om-game-targets-featured" aria-label={t('Platforms')}>
        {featured.map(target => (
          <li key={target.key}>
            <Tooltip label={displayName(target)} side="top" delay={0}>
              <span role="img" aria-label={displayName(target)}>
                <TargetMark target={target} />
              </span>
            </Tooltip>
          </li>
        ))}
      </ul>
      <Popover
        open={open}
        onOpenChange={changeOpen}
        openOnHover
        initialFocus={false}
        aria-label={t('Platforms')}
        trigger={<Button variant="plain" type="button" className="om-game-targets-all">{t('View all')}</Button>}
      >
        <div className="om-game-targets-directory">
          {[
            { title: t('Platforms'), entries: platforms },
            { title: t('Ad networks'), entries: networks },
          ].map(({ title, entries }) => (
            <section key={title}>
              <h3>{title}</h3>
              <ul aria-label={title}>
                {entries.map(target => (
                  <li key={target.key}>
                    <TargetMark target={target} />
                    <span>{displayName(target)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Popover>
    </div>
  );
}
