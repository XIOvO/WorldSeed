import { useMemo } from "react";
import type { ActorCue, AssetsIndex, StageActorView } from "../types.ts";
import { IconClose } from "./Icons.tsx";

interface StudioDrawerProps {
  side: "left" | "right";
  actors: string[];
  stageActors: StageActorView[];
  assetsIndex: AssetsIndex | null;
  selectedActor: string;
  lipTestActor: string | null;
  onSelectActor: (actorId: string) => void;
  onToggleLipTest: (actorId: string) => void;
  onSetCue: (cue: ActorCue) => void;
  onClose: () => void;
}

export function StudioDrawer({
  side,
  actors,
  stageActors,
  assetsIndex,
  selectedActor,
  lipTestActor,
  onSelectActor,
  onToggleLipTest,
  onSetCue,
  onClose,
}: StudioDrawerProps) {
  const stageActor = stageActors.find(a => a.actorId === selectedActor) ?? null;
  const charMeta = useMemo(() => {
    if (!assetsIndex || !stageActor?.sprite) return null;
    return assetsIndex.characters[stageActor.sprite.charId] ?? null;
  }, [assetsIndex, stageActor]);

  const currentOutfit = stageActor?.sprite?.outfit ?? "A";
  const currentPose = stageActor?.sprite?.pose ?? "C";
  const currentExpr = stageActor?.sprite?.exprId ?? "01";
  const availableExprs = charMeta?.outfits[currentOutfit]?.poses[currentPose] ?? [];
  const lipSet = useMemo(() => new Set(charMeta?.lipSyncKeys ?? []), [charMeta]);

  return (
    <div className={`vn-drawer-wrap ${side === "left" ? "is-left" : "is-right"}`}>
      <aside className="vn-drawer vn-paper-tex">
        <div className="vn-drawer-head">
          <span className="vn-drawer-title">立绘与表情</span>
          <button className="vn-icon-close" onClick={onClose} aria-label="关闭">
            <IconClose />
          </button>
        </div>
        <div className="vn-drawer-body">
          {actors.length === 0 ? (
            <div className="vn-box-hint">此处暂无在场角色。</div>
          ) : (
            <>
              <div>
                <div className="vn-section-head"><span>角色</span></div>
                <div className="vn-seg-row">
                  {actors.map(name => (
                    <button
                      key={name}
                      className={`vn-seg-btn ${selectedActor === name ? "is-active" : ""}`}
                      onClick={() => onSelectActor(name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>

              {charMeta ? (
                <>
                  <div>
                    <div className="vn-section-head"><span>口型动画</span></div>
                    <button
                      className={`vn-lip-btn ${lipTestActor === selectedActor ? "is-live" : ""}`}
                      onClick={() => onToggleLipTest(selectedActor)}
                    >
                      {lipTestActor === selectedActor ? "停止预览" : "预览开口"}
                    </button>
                  </div>

                  <div>
                    <div className="vn-section-head"><span>服装</span></div>
                    <div className="vn-seg-row">
                      {Object.entries(charMeta.outfits).map(([oid, o]) => (
                        <button
                          key={oid}
                          className={`vn-seg-btn ${currentOutfit === oid ? "is-active" : ""}`}
                          onClick={() => onSetCue({ actorId: selectedActor, outfit: oid })}
                        >
                          {o.label_zh}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="vn-section-head"><span>姿势</span></div>
                    <div className="vn-seg-row">
                      {Object.keys(charMeta.outfits[currentOutfit]?.poses ?? {}).map(pid => (
                        <button
                          key={pid}
                          className={`vn-seg-btn ${currentPose === pid ? "is-active" : ""}`}
                          onClick={() => onSetCue({ actorId: selectedActor, pose: pid })}
                        >
                          {charMeta.poseLabels[pid] ?? pid}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="vn-section-head"><span>表情</span></div>
                    <div className="vn-expr-grid">
                      {availableExprs.map(eid => {
                        const meta = charMeta.expressions[eid];
                        const hasLip = lipSet.has(`${charMeta.id}/${currentOutfit}/${currentPose}/${eid}`);
                        return (
                          <button
                            key={eid}
                            className={`vn-expr-btn ${currentExpr === eid ? "is-active" : ""}`}
                            title={meta?.visual_cue}
                            onClick={() => onSetCue({ actorId: selectedActor, exprId: eid, emotion: meta?.emotion })}
                          >
                            <span>{meta?.label_zh ?? eid}</span>
                            {hasLip && <span className="vn-lip-dot" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="vn-box-hint">该角色暂无立绘。</div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
