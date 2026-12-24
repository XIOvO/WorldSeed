import { useEffect, useRef, useState } from "react";
import { IconMusic } from "./Icons.tsx";

interface TitleScreenProps {
  illustrations: string[];
  fallbackBackgroundUrl: string | null;
  logoUrl?: string | null;
  hasContinue: boolean;
  hasSaves: boolean;
  hasBgm: boolean;
  bgmMuted: boolean;
  busy: boolean;
  onContinue: () => void;
  onNewGame: () => void;
  onOpenSaves: () => void;
  onOpenSettings: () => void;
  onToggleBgm: () => void;
}

function pickInitialIndex(count: number): number {
  if (count <= 1) return 0;
  let last = -1;
  try {
    const raw = sessionStorage.getItem("ws.lastTitleIdx");
    if (raw !== null) last = Number(raw);
  } catch {
    // ignore storage errors
  }
  let next = Math.floor(Math.random() * count);
  if (next === last) next = (next + 1) % count;
  try {
    sessionStorage.setItem("ws.lastTitleIdx", String(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

/**
 * Face-safe Galgame title screen tailored to the curated illustration pack:
 * - Wide illustrations (ratio >= 1): unobstructed upper art showcase + bottom
 *   light-novel ribbon dock with the official logo & horizontal menu.
 * - Portrait illustration (ratio < 1): two-column split (left logo + vertical
 *   menu, right full-height crisp illustration) so no UI ever covers a face.
 */
export function TitleScreen({
  illustrations,
  fallbackBackgroundUrl,
  logoUrl = null,
  hasContinue,
  hasSaves,
  hasBgm,
  bgmMuted,
  busy,
  onContinue,
  onNewGame,
  onOpenSaves,
  onOpenSettings,
  onToggleBgm,
}: TitleScreenProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [logoFailed, setLogoFailed] = useState(false);
  const [idx, setIdx] = useState(() => pickInitialIndex(illustrations.length));
  const [imgRatio, setImgRatio] = useState<number | null>(null);
  const [stageRatio, setStageRatio] = useState(16 / 9);
  const [canSplit, setCanSplit] = useState(false);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setStageRatio(width / height);
          const vw = window.innerWidth;
          const vh = window.innerHeight || 1;
          setCanSplit(vw >= 900 && vw / vh >= 1.18);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (illustrations.length > 0) {
      setIdx(pickInitialIndex(illustrations.length));
    }
  }, [illustrations.length]);

  const activeBg = illustrations.length > 0
    ? illustrations[idx % illustrations.length]
    : fallbackBackgroundUrl;
  const showLogo = Boolean(logoUrl && !logoFailed);

  const isPortraitArt = imgRatio !== null && imgRatio < 0.98 && canSplit;
  const mismatch = imgRatio !== null ? imgRatio / stageRatio : 1;
  const needsContain = !isPortraitArt && (mismatch > 1.12 || mismatch < 0.88);

  function handleMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    const nx = e.clientX / window.innerWidth - 0.5;
    const ny = e.clientY / window.innerHeight - 0.5;
    setParallax({ x: -nx * 9, y: -ny * 5 });
  }

  function handleShuffle() {
    if (illustrations.length <= 1) return;
    setIdx(prev => {
      const next = (prev + 1) % illustrations.length;
      try {
        sessionStorage.setItem("ws.lastTitleIdx", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  function handleImgLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const { naturalWidth, naturalHeight } = e.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0) {
      setImgRatio(naturalWidth / naturalHeight);
    }
  }

  const menuItems = hasContinue
    ? [
        { zh: "继续故事", en: "Continue", onClick: onContinue },
        { zh: "新的开始", en: "New Game", onClick: onNewGame },
        ...(hasSaves ? [{ zh: "读取存档", en: "Load", onClick: onOpenSaves }] : []),
        { zh: "环境设定", en: "Config", onClick: onOpenSettings },
      ]
    : [
        { zh: "开始故事", en: "New Game", onClick: onContinue },
        ...(hasSaves ? [{ zh: "读取存档", en: "Load", onClick: onOpenSaves }] : []),
        { zh: "环境设定", en: "Config", onClick: onOpenSettings },
      ];

  return (
    <div
      className={`vn-title-screen ${isPortraitArt ? "is-split-cover" : "is-ribbon-cover"} ${needsContain ? "is-art-contain" : "is-art-cover"}`}
      onMouseMove={handleMouseMove}
    >
      {/* Top-right quiet utility buttons */}
      <div className="vn-title-tools">
        {illustrations.length > 1 && (
          <button
            className="vn-title-tool-btn"
            onClick={handleShuffle}
            aria-label="切换封面插图"
            title="切换封面插图"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <circle cx="8.5" cy="9.5" r="1.5" />
              <path d="M21 15l-4.5-4.5L9 18" />
            </svg>
          </button>
        )}
        {hasBgm && (
          <button
            className="vn-title-tool-btn"
            onClick={onToggleBgm}
            aria-label="背景音乐"
            title="背景音乐"
          >
            <IconMusic playing={!bgmMuted} size={15} />
          </button>
        )}
      </div>

      {/* PORTRAIT MODE: Soft ambient wash + 2-column split (Left UI, Right Full Portrait Art) */}
      {isPortraitArt ? (
        <>
          {activeBg && (
            <div className="vn-title-ambient-layer" aria-hidden="true">
              <img className="vn-title-ambient-img" src={activeBg} alt="" draggable={false} />
            </div>
          )}
          <div className="vn-title-split-veil" aria-hidden="true" />
          <div className="vn-title-grain" aria-hidden="true" />

          <div className="vn-title-split-grid">
            <div className="vn-title-split-aside">
              <div className="vn-title-split-brand">
                {showLogo && logoUrl ? (
                  <img
                    className="vn-title-logo"
                    src={logoUrl}
                    alt="我的青春恋爱物语果然有问题。"
                    draggable={false}
                    onError={() => setLogoFailed(true)}
                  />
                ) : (
                  <h1 className="vn-title-fallback">我的青春恋爱物语果然有问题。</h1>
                )}
                <div className="vn-title-brand-sub" lang="ja">千葉市立総武高校　奉仕部</div>
              </div>

              <nav className="vn-title-split-nav" aria-label="主菜单">
                {menuItems.map(item => (
                  <button
                    key={item.zh}
                    className="vn-title-gal-item"
                    disabled={busy}
                    onClick={item.onClick}
                  >
                    <span className="vn-title-gal-zh">{item.zh}</span>
                    <span className="vn-title-gal-en">{item.en}</span>
                  </button>
                ))}
              </nav>
            </div>

            <div className="vn-title-split-art" ref={stageRef}>
              {activeBg && (
                <div
                  className="vn-title-split-frame"
                  style={{ transform: `translate3d(${parallax.x * -0.45}px, ${parallax.y * -0.35}px, 0)` }}
                >
                  <img
                    key={activeBg}
                    className="vn-title-split-img"
                    src={activeBg}
                    alt=""
                    draggable={false}
                    onLoad={handleImgLoad}
                  />
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        /* WIDE MODE: Unobstructed upper artwork gallery + bottom light-novel ribbon dock */
        <div className="vn-title-ribbon-grid">
          <div className="vn-title-showcase" ref={stageRef}>
            {activeBg && (
              <div
                className="vn-title-showcase-bg"
                style={{ transform: `translate3d(${parallax.x * 0.45}px, ${parallax.y * 0.45}px, 0)` }}
              >
                <img
                  key={activeBg}
                  className="vn-title-showcase-img"
                  src={activeBg}
                  alt=""
                  draggable={false}
                  onLoad={handleImgLoad}
                />
              </div>
            )}

            {needsContain && activeBg && (
              <div
                className="vn-title-showcase-fg"
                aria-hidden="true"
                style={{ transform: `translate3d(${parallax.x * -0.3}px, ${parallax.y * -0.2}px, 0)` }}
              >
                <img
                  key={`fg-${activeBg}`}
                  className="vn-title-showcase-contain"
                  src={activeBg}
                  alt=""
                  draggable={false}
                />
              </div>
            )}

            <div className="vn-title-grain" aria-hidden="true" />
          </div>

          <footer className="vn-title-dock">
            <div className="vn-title-dock-rule" aria-hidden="true" />

            <div className="vn-title-dock-brand">
              {showLogo && logoUrl ? (
                <img
                  className="vn-title-dock-logo"
                  src={logoUrl}
                  alt="我的青春恋爱物语果然有问题。"
                  draggable={false}
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <h1 className="vn-title-fallback">我的青春恋爱物语果然有问题。</h1>
              )}
            </div>

            <nav className="vn-title-dock-nav" aria-label="主菜单">
              {menuItems.map((item, i) => (
                <div key={item.zh} className="vn-title-dock-slot">
                  {i > 0 && <span className="vn-title-dock-sep" aria-hidden="true" />}
                  <button
                    className="vn-title-gal-item vn-title-dock-item"
                    disabled={busy}
                    onClick={item.onClick}
                  >
                    <span className="vn-title-gal-zh">{item.zh}</span>
                    <span className="vn-title-gal-en">{item.en}</span>
                  </button>
                </div>
              ))}
            </nav>
          </footer>
        </div>
      )}
    </div>
  );
}
