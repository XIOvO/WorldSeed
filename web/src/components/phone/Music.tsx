interface MusicProps {
  bgmList: { id: string; url: string }[];
  bgmTrackUrl: string | null;
  bgmMuted: boolean;
  onToggleBgm(): void;
  onSelectBgmTrack(url: string): void;
  goHome(): void;
}

export function Music({ bgmList, bgmTrackUrl, bgmMuted, onToggleBgm, onSelectBgmTrack, goHome }: MusicProps) {
  const activeBgm = bgmList.find(b => b.url === bgmTrackUrl) ?? bgmList[0] ?? null;
  return (
      <>
        <header className="vn-phone-header">
          <button type="button" className="vn-phone-back" onClick={goHome} aria-label="返回桌面">
            ‹
          </button>
          <div className="vn-phone-title-group">
            <span className="vn-phone-app-title">音乐</span>
            <span className="vn-phone-app-sub">{bgmList.length} 首</span>
          </div>
          <button type="button" className="vn-phone-mini-btn" onClick={onToggleBgm}>
            {bgmMuted ? "播放" : "静音"}
          </button>
        </header>

        <div className="vn-phone-body">
          <div className="vn-music-now">
            <div className="vn-music-disc" aria-hidden="true">♪</div>
            <div className="vn-music-meta">
              <div className="vn-music-title">{activeBgm ? activeBgm.id : "暂无曲目"}</div>
              <div className="vn-music-state">{bgmMuted ? "已暂停" : "正在播放背景音乐"}</div>
            </div>
          </div>

          <div className="vn-phone-section">曲目列表</div>
          <div className="vn-phone-list">
            {bgmList.slice(0, 24).map(track => {
              const playing = !bgmMuted && activeBgm?.url === track.url;
              return (
                <button
                  key={track.id}
                  type="button"
                  className={`vn-phone-row ${playing ? "is-playing" : ""}`}
                  onClick={() => {
                    onSelectBgmTrack(track.url);
                    if (bgmMuted) onToggleBgm();
                  }}
                >
                  <span className="vn-music-index">{playing ? "▶" : "♪"}</span>
                  <span className="vn-phone-row-name">{track.id}</span>
                </button>
              );
            })}
          </div>
        </div>
      </>
  );
}
