import type { UiTheme } from "../theme.ts";

export type TextSpeed = "slow" | "normal" | "fast" | "instant";
export type FontStyle = "wenkai" | "xiaowei" | "shippori" | "maru" | "sans";

export interface SettingsPanelProps {
  uiTheme: UiTheme;
  onChangeTheme: (next: UiTheme) => void;
  fontStyle: FontStyle;
  onChangeFontStyle: (next: FontStyle) => void;
  fontSize: number;
  onChangeFontSize: (next: number) => void;
  textSpeed: TextSpeed;
  onChangeTextSpeed: (next: TextSpeed) => void;
  boxOpacity: number;
  onChangeBoxOpacity: (next: number) => void;
  hudVisible: boolean;
  onToggleHudVisible: () => void;
  autoReply: boolean;
  onToggleAutoReply: () => void;
  showSubtitles: boolean;
  onToggleShowSubtitles: () => void;
  sceneReferences?: boolean;
  onToggleSceneReferences?: () => void;
  bgmList: { id: string; url: string }[];
  bgmMuted: boolean;
  bgmVolume: number;
  bgmTrackUrl: string | null;
  onToggleBgm: () => void;
  onChangeBgmVolume: (v: number) => void;
  onSelectBgmTrack: (url: string) => void;
}

const FONT_STYLE_OPTIONS: { label: string; value: FontStyle }[] = [
  { label: "小薇 · おつとめ", value: "xiaowei" },
  { label: "霞鹜文楷", value: "wenkai" },
  { label: "しっぽり明朝", value: "shippori" },
  { label: "柔和圆体", value: "maru" },
  { label: "清爽黑体", value: "sans" },
];

const FONT_SIZE_OPTIONS = [
  { label: "小", value: 18 },
  { label: "标准", value: 22 },
  { label: "大", value: 26 },
  { label: "特大", value: 30 },
] as const;

const SPEED_OPTIONS: { label: string; value: TextSpeed }[] = [
  { label: "舒缓", value: "slow" },
  { label: "标准", value: "normal" },
  { label: "轻快", value: "fast" },
  { label: "瞬间", value: "instant" },
];

export function SettingsPanel({
  uiTheme,
  onChangeTheme,
  fontStyle,
  onChangeFontStyle,
  fontSize,
  onChangeFontSize,
  textSpeed,
  onChangeTextSpeed,
  boxOpacity,
  onChangeBoxOpacity,
  hudVisible,
  onToggleHudVisible,
  autoReply,
  onToggleAutoReply,
  showSubtitles,
  onToggleShowSubtitles,
  sceneReferences,
  onToggleSceneReferences,
  bgmList,
  bgmMuted,
  bgmVolume,
  bgmTrackUrl,
  onToggleBgm,
  onChangeBgmVolume,
  onSelectBgmTrack,
}: SettingsPanelProps) {
  return (
    <div className="vn-settings-grid">
      <div className="vn-settings-group">
        <div className="vn-section-head">
          <span>主题风格</span>
        </div>
        <div className="vn-theme-grid">
          <button
            type="button"
            className={`vn-theme-card ${uiTheme === "cloud" ? "is-active" : ""}`}
            onClick={() => onChangeTheme("cloud")}
          >
            <div className="vn-theme-mini vn-theme-mini-cloud" aria-hidden="true">
              <span className="vn-mini-tab" />
              <span className="vn-mini-box" />
              <span className="vn-mini-line" />
            </div>
            <span className="vn-theme-name">夏日白云</span>
            <span className="vn-theme-desc">柔和折页纸卡</span>
          </button>

          <button
            type="button"
            className={`vn-theme-card ${uiTheme === "tea" ? "is-active" : ""}`}
            onClick={() => onChangeTheme("tea")}
          >
            <div className="vn-theme-mini vn-theme-mini-tea" aria-hidden="true">
              <span className="vn-mini-fade" />
              <span className="vn-mini-rule" />
              <span className="vn-mini-line" />
            </div>
            <span className="vn-theme-name">雪天红茶</span>
            <span className="vn-theme-desc">无框渐变透明</span>
          </button>
        </div>
      </div>

      <div className="vn-settings-group">
        <div className="vn-section-head">
          <span>文字与节奏</span>
        </div>
        <div className="vn-setting-stack">
          <div className="vn-setting-block">
            <span className="vn-setting-label">字体风格</span>
            <div className="vn-seg-row">
              {FONT_STYLE_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  className={`vn-seg-btn ${fontStyle === opt.value ? "is-active" : ""}`}
                  onClick={() => onChangeFontStyle(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="vn-font-preview">
              <div className="vn-font-preview-jp" lang="ja">
                放課後の奉仕部――紅茶の香りが、静かに広がっている。
              </div>
              <div className="vn-font-preview-zh">
                放学后的侍奉部——红茶的香气，静静地弥漫开来。
              </div>
            </div>
          </div>

          <div className="vn-setting-block">
            <span className="vn-setting-label">台词字号</span>
            <div className="vn-seg-row">
              {FONT_SIZE_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  className={`vn-seg-btn ${fontSize === opt.value ? "is-active" : ""}`}
                  onClick={() => onChangeFontSize(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="vn-setting-block">
            <span className="vn-setting-label">显示速度</span>
            <div className="vn-seg-row">
              {SPEED_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  className={`vn-seg-btn ${textSpeed === opt.value ? "is-active" : ""}`}
                  onClick={() => onChangeTextSpeed(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

            <div className="vn-setting-block">
              <div className="vn-setting-slider-head">
                <span className="vn-setting-label">字幕区不透明度</span>
                <span className="vn-setting-val">{Math.round(boxOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                className="vn-range"
                min={0.55}
                max={1}
                step={0.05}
                value={boxOpacity}
                onChange={e => onChangeBoxOpacity(Number(e.target.value))}
              />
            </div>
            <div className="vn-setting-row">
              <div className="vn-setting-title">显示双语副字幕</div>
              <button
                type="button"
                role="switch"
                aria-checked={showSubtitles}
                className={`vn-switch ${showSubtitles ? "is-on" : ""}`}
                onClick={onToggleShowSubtitles}
              />
            </div>
            {onToggleSceneReferences && (
              <div className="vn-setting-row">
                <div className="vn-setting-title">原著场景增强</div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(sceneReferences)}
                  className={`vn-switch ${sceneReferences ? "is-on" : ""}`}
                  onClick={onToggleSceneReferences}
                />
              </div>
            )}
          </div>
      </div>

      {bgmList.length > 0 && (
        <div className="vn-settings-group">
          <div className="vn-section-head">
            <span>声音</span>
          </div>
          <div className="vn-setting-stack">
            <div className="vn-setting-row">
              <div className="vn-setting-title">背景音乐</div>
              <button
                type="button"
                role="switch"
                aria-checked={!bgmMuted}
                className={`vn-switch ${!bgmMuted ? "is-on" : ""}`}
                onClick={onToggleBgm}
              />
            </div>

            <div className="vn-setting-block">
              <div className="vn-setting-slider-head">
                <span className="vn-setting-label">音乐音量</span>
                <span className="vn-setting-val">{Math.round(bgmVolume * 100)}%</span>
              </div>
              <input
                type="range"
                className="vn-range"
                min={0}
                max={1}
                step={0.05}
                value={bgmVolume}
                onChange={e => onChangeBgmVolume(Number(e.target.value))}
              />
            </div>

            <div className="vn-setting-block">
              <span className="vn-setting-label">曲目</span>
              <select
                className="vn-select"
                value={bgmTrackUrl ?? bgmList[0]?.url ?? ""}
                onChange={e => onSelectBgmTrack(e.target.value)}
              >
                {bgmList.map(track => (
                  <option key={track.id} value={track.url}>
                    {track.id}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      <div className="vn-settings-group">
        <div className="vn-section-head">
          <span>界面与交互</span>
        </div>
        <div className="vn-setting-stack">
          <div className="vn-setting-row">
            <div>
              <div className="vn-setting-title">隐藏角落界面</div>
              <div className="vn-setting-desc">仅保留舞台与字幕</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!hudVisible}
              className={`vn-switch ${!hudVisible ? "is-on" : ""}`}
              onClick={onToggleHudVisible}
            />
          </div>
          <div className="vn-setting-row">
            <div>
              <div className="vn-setting-title">说完后自动展开输入</div>
              <div className="vn-setting-desc">台词播完时浮现台词条</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoReply}
              className={`vn-switch ${autoReply ? "is-on" : ""}`}
              onClick={onToggleAutoReply}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
