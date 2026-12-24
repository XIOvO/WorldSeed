import { useState } from "react";
import type { InventoryItemView, InventoryView } from "../../types.ts";
import { ItemActions, type ItemHandler } from "../ItemActions.tsx";

export interface NotesAppProps {
  notesText: string;
  onChangeNotes: (text: string) => void;
  inventory: InventoryView | null;
  actors: string[];
  busy: boolean;
  actionError?: string | null;
  onItem: ItemHandler;
  goHome: () => void;
}

export function NotesApp({
  notesText,
  onChangeNotes,
  inventory,
  actors,
  busy,
  actionError,
  onItem,
  goHome,
}: NotesAppProps) {
  const [notesTab, setNotesTab] = useState<"memo" | "items">("memo");

  return (
    <>
      <header className="vn-phone-header">
        <button type="button" className="vn-phone-back" onClick={goHome} aria-label="返回桌面">
          ‹
        </button>
        <div className="vn-phone-title-group">
          <span className="vn-phone-app-title">备忘录</span>
          <span className="vn-phone-app-sub">
            {notesTab === "memo"
              ? "自动保存"
              : inventory
                ? `随身 ${inventory.carried.length} · 附近 ${inventory.nearby.length}`
                : "未启用物品系统"}
          </span>
        </div>
      </header>

      <div className="vn-notes-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={notesTab === "memo"}
          className={`vn-notes-tab ${notesTab === "memo" ? "is-active" : ""}`}
          onClick={() => setNotesTab("memo")}
        >
          随手记
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={notesTab === "items"}
          className={`vn-notes-tab ${notesTab === "items" ? "is-active" : ""}`}
          onClick={() => setNotesTab("items")}
        >
          物品清单
          {inventory && (
            <span className="vn-notes-tab-count">
              {inventory.carried.length + inventory.nearby.length + inventory.offers.length}
            </span>
          )}
        </button>
      </div>

      {notesTab === "memo" ? (
        <div className="vn-phone-body is-notes-body">
          <textarea
            className="vn-phone-notes-area"
            value={notesText}
            placeholder="记下角色喜好、委托线索或随笔…"
            onChange={e => onChangeNotes(e.target.value)}
          />
        </div>
      ) : (
        <div className="vn-phone-body vn-inv-body">
          {actionError && <p role="alert">{actionError}</p>}
          {!inventory ? (
            <div className="vn-phone-empty">当前世界未挂载物品栏模块。</div>
          ) : (
            (
              [
                { title: "随身携带", items: inventory.carried, empty: "身上暂未携带物品" },
                { title: `当前地点 · ${inventory.location}`, items: inventory.nearby, empty: "附近没有可见物品" },
                ...(inventory.offers.length > 0 ? [{ title: "待接收", items: inventory.offers, empty: "" }] : []),
                ...(inventory.lent.length > 0 ? [{ title: "已借出", items: inventory.lent, empty: "" }] : []),
              ] as { title: string; items: InventoryItemView[]; empty: string }[]
            ).map(group => (
              <section key={group.title} className="vn-inv-group">
                <div className="vn-inv-group-head">
                  <span>{group.title}</span>
                  <span className="vn-inv-group-num">{group.items.length}</span>
                </div>
                {group.items.length === 0 ? (
                  <div className="vn-inv-empty">{group.empty}</div>
                ) : (
                  <div className="vn-inv-list">
                    {group.items.map(item => {
                      const traitEntries = Object.entries(item.traits);
                      return (
                        <div key={item.id} className="vn-inv-card">
                          <div className="vn-inv-card-top">
                            <strong className="vn-inv-name">{item.name}</strong>
                            <div className="vn-inv-badges">
                              {item.quantity > 1 && <span className="vn-inv-qty">×{item.quantity}</span>}
                              {item.container && <span className="vn-inv-tag">容器</span>}
                              {item.consumable && <span className="vn-inv-tag">可消耗</span>}
                              {!item.portable && <span className="vn-inv-tag">固定</span>}
                            </div>
                          </div>
                          {traitEntries.length > 0 && (
                            <div className="vn-inv-traits">
                              {traitEntries.map(([k, v]) => (
                                <span key={k} className="vn-inv-trait">
                                  {k}：{String(v)}
                                </span>
                              ))}
                            </div>
                          )}
                          <ItemActions item={item} inventory={inventory} actors={actors} busy={busy} run={onItem} />
                          {item.owner && item.owner !== "玩家" && (
                            <div className="vn-inv-owner">归属：{item.owner}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            ))
          )}
        </div>
      )}
    </>
  );
}
