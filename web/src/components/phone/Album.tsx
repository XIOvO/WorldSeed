import { useRef } from "react";
import { BUILTIN_ALBUM } from "../../worlds/current.ts";

function compressImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read_failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("decode_failed"));
      img.onload = () => {
        const maxW = 720;
        const maxH = 1280;
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.84));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

interface AlbumProps {
  illustrations: string[];
  wallpaper: string | null;
  applyWallpaper(url: string | null): void;
  goHome(): void;
}
export function Album({illustrations, wallpaper, applyWallpaper, goHome}: AlbumProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  async function handleUploadWallpaper(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file);
      applyWallpaper(dataUrl);
    } catch {
      // ignore invalid files
    }
  }
  const albumItems = [
    ...illustrations.map((url, i) => ({ id: `ill-${i}`, label: `插图 ${i + 1}`, url })),
    ...BUILTIN_ALBUM,
  ];
  return (
    <>
      <header className="vn-phone-header">
        <button type="button" className="vn-phone-back" onClick={goHome} aria-label="返回桌面">
          ‹
        </button>
        <div className="vn-phone-title-group">
          <span className="vn-phone-app-title">相册与壁纸</span>
        </div>
        <button
          type="button"
          className="vn-phone-mini-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          上传壁纸
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="vn-sr-only"
          onChange={e => void handleUploadWallpaper(e)}
        />
      </header>

      <div className="vn-phone-body">
        <div className="vn-wp-custom-note" style={{ marginTop: 0, marginBottom: 12 }}>
          <span>点击任意照片即可设为手机桌面壁纸</span>
          {wallpaper && (
            <button
              type="button"
              className="vn-phone-mini-btn"
              onClick={() => applyWallpaper(null)}
            >
              默认
            </button>
          )}
        </div>

        <div className="vn-wallpaper-grid">
          {albumItems.map(item => {
            const active = wallpaper === item.url;
            return (
              <button
                key={item.id}
                type="button"
                className={`vn-wp-card ${active ? "is-active" : ""}`}
                onClick={() => applyWallpaper(item.url)}
              >
                <span
                  className="vn-wp-thumb"
                  style={{ backgroundImage: `url("${item.url}")` }}
                />
                <span className="vn-wp-label">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
