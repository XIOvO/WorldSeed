import { brandLogo } from "./worlds/current.ts";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "./api.ts";
import { useGameAudio } from "./hooks/useGameAudio.ts";
import { usePhoneNotifications } from "./hooks/usePhoneNotifications.ts";
import { formatErrorMessage, useSpeakFlow } from "./hooks/useSpeakFlow.ts";
import { useStageSession } from "./hooks/useStageSession.ts";
import { ActionConfirmModal } from "./components/ActionConfirmModal.tsx";
import { DialogueBox } from "./components/DialogueBox.tsx";
import { ActionComposer } from "./components/ActionComposer.tsx";
import { LocationHud } from "./components/LocationHud.tsx";
import {
  IconLog,
  IconMenu,
  IconMusic,
  IconPhone,
  IconSpark,
  IconSettings,
} from "./components/Icons.tsx";
import { OpeningReview } from "./components/OpeningReview.tsx";
import { PhonePanel } from "./components/PhonePanel.tsx";
import { SceneTransition } from "./components/SceneTransition.tsx";
import type { SettingsPanelProps } from "./components/SettingsPanel.tsx";
import { StudioDrawer } from "./components/StudioDrawer.tsx";
import { SystemMenu, type SystemTab } from "./components/SystemMenu.tsx";
import { TitleScreen } from "./components/TitleScreen.tsx";
import { usePlaybackQueue } from "./hooks/usePlaybackQueue.ts";
import { usePreferences } from "./hooks/usePreferences.ts";
import { formatShortDate, getSpeakerMeta, splitClockTime, TIME_ZH, WEEKDAY_ZH } from "./theme.ts";
import type {
  AssetsIndex,
  PlayerStateProjection,
  RuntimeInfo,
  SavesOverview,
} from "./types.ts";

import { NarrativeReview } from "./components/NarrativeReview.tsx";
import { ReplyTargets } from "./components/ReplyTargets.tsx";

export function App() {
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const shouldAutoOpenRef = useRef<boolean>(false);
  const sceneRequest = useRef<AbortController | null>(null);
  const lastSceneLine = useRef("");
  const maintToastTimerRef = useRef<number | null>(null);

  const prefs = usePreferences();
  const playback = usePlaybackQueue(prefs.textSpeed);

  const [screen, setScreen] = useState<"title" | "play">("title");
  const [state, setState] = useState<PlayerStateProjection | null>(null);
  const [assetsIndex, setAssetsIndex] = useState<AssetsIndex | null>(null);
  const [savesOverview, setSavesOverview] = useState<SavesOverview | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null);
  const [previousOpening, setPreviousOpening] = useState<Record<string, string> | null>(null);
  const [openingAnswers, setOpeningAnswers] = useState<Record<string, string>>({});
  const [openingPreview, setOpeningPreview] = useState<{ location: string; date?: string; time?: string } | null>(null);
  const [maintToast, setMaintToast] = useState<string | null>(null);
  const { muted, handleToggleBgm, handleChangeBgmVolume, handleSelectBgmTrack } = useGameAudio(
    prefs,
    assetsIndex?.bgm?.[0]?.url ?? null,
  );

  // Overlays & drawers
  const [moveOpen, setMoveOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sysTab, setSysTab] = useState<SystemTab | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioActor, setStudioActor] = useState<string>("");
  const [lipTestActor, setLipTestActor] = useState<string | null>(null);

  const setComposerOpenRef = useRef<(open: boolean) => void>(() => {});
  const closePhoneOverlays = useCallback(() => {
    setMenuOpen(false);
    setMoveOpen(false);
    setStudioOpen(false);
    setComposerOpenRef.current(false);
  }, []);

  const {
    phoneState,
    phoneOpen,
    setPhoneOpen,
    phoneThreadId,
    phoneToast,
    applyPhoneState,
    togglePhone,
    runPhoneAction,
  } = usePhoneNotifications({
    setBusy,
    setError,
    setState,
    closeOtherOverlays: closePhoneOverlays,
  });

  const { stageHostRef, transition, triggerTransition, studioSide } = useStageSession({
    screen,
    state,
    studioOpen,
    studioActor,
    phoneOpen,
    lipTestActor,
    isTyping: playback.isTyping,
    activeLine: playback.activeLine,
  });

  useEffect(() => {
    return () => {
      if (maintToastTimerRef.current !== null) window.clearTimeout(maintToastTimerRef.current);
    };
  }, []);

  const applyNewState = useCallback(
    (next: PlayerStateProjection, mode: "initial" | "reset" | "update" = "update") => {
      setState(prev => {
        if (
          mode === "update" &&
          prev &&
          !prev.opening.required &&
          !next.opening.required &&
          (prev.location !== next.location || prev.timeOfDay !== next.timeOfDay)
        ) {
          triggerTransition(next);
        }
        return next;
      });

      if (next.opening.required && next.opening.form) {
        setOpeningAnswers(prev => {
          const merged = mode === "reset" ? {} : { ...prev };
          for (const f of next.opening.form!.fields) {
            if (merged[f.id] === undefined) {
              if (f.kind === "choice" && f.options?.[0]) {
                merged[f.id] = f.options[0].id;
              } else if (f.id === "start-date") {
                merged[f.id] = "2016-05-16";
              }
            }
          }
          return merged;
        });
      }

      const hasNpcReply = playback.syncTranscript(next.transcript, mode);
      const moment=next.story?.moments.at(-1);
      const key=moment?JSON.stringify([next.save?.number,next.location,moment]):"";
      if(moment && (key!==lastSceneLine.current || mode!=="update"))
        playback.showSceneLine(moment.actor,moment.text,next.location,hasNpcReply);
      lastSceneLine.current=key;
      if (mode === "initial" || mode === "reset") {
        setComposerOpenRef.current(false);
        shouldAutoOpenRef.current = false;
      } else if (hasNpcReply) {
        shouldAutoOpenRef.current = true;
        setComposerOpenRef.current(false);
      }

      if (next.actors.length > 0) {
        setStudioActor(prev => (prev && next.actors.includes(prev) ? prev : next.actors[0]));
      }

      const m = next.maintenance;
      if (mode === "update" && m && (m.memoryRecorded > 0 || m.cognitionRevised > 0)) {
        const parts: string[] = [];
        if (m.memoryRecorded > 0) parts.push(`整理 ${m.memoryRecorded} 条记忆`);
        if (m.cognitionRevised > 0) parts.push(`更新 ${m.cognitionRevised} 项认知`);
        if (maintToastTimerRef.current !== null) window.clearTimeout(maintToastTimerRef.current);
        setMaintToast(`已完成当日维护：${parts.join("，")}`);
        maintToastTimerRef.current = window.setTimeout(() => {
          setMaintToast(null);
          maintToastTimerRef.current = null;
        }, 3800);
      }
    },
    [playback.syncTranscript, playback.showSceneLine, triggerTransition],
  );

  const setDraftRef = useRef<(v: string) => void>(() => {});

  const runAction = useCallback(
    async (fn: () => Promise<PlayerStateProjection>, mode: "update" | "reset" = "update", recoverDraft?: string) => {
      setBusy(true);
      setError(null);
      try {
        const next = await fn();
        applyNewState(next, mode);
        void api.getPhone().then(p => applyPhoneState(p, mode === "update")).catch(() => {});
      } catch (err) {
        const msg = err instanceof Error ? err.message : "操作未能完成";
        if (recoverDraft) {
          setDraftRef.current(recoverDraft);
          setComposerOpenRef.current(true);
        }
        setError(formatErrorMessage(msg));
      } finally {
        setBusy(false);
      }
    },
    [applyNewState, applyPhoneState],
  );

  const {
    turnAbortRef,
    turnProgress,
    pendingAction,
    setPendingAction,
    draft,
    setDraft,
    reviewing,
    setReviewing,
    choosing,
    setChoosing,
    unsent,
    setUnsent,
    composerOpen,
    setComposerOpen,
    sendSpokenText,
    handleSpeak,
    handleConfirmPendingAction,
    handleCancelPendingAction,
  } = useSpeakFlow({
    state,
    busy,
    setBusy,
    setError,
    applyNewState,
    runAction,
    showPlayerEcho: playback.showPlayerEcho,
    syncTranscript: playback.syncTranscript,
    shouldAutoOpenRef,
  });

  setComposerOpenRef.current = setComposerOpen;
  setDraftRef.current = setDraft;

  useEffect(() => {
    return () => {
      turnAbortRef.current?.abort();
    };
  }, [turnAbortRef]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.getState(),
      api.getAssetsIndex(),
      api.getSaves().catch(() => null),
      api.getPhone().catch(() => null),
      api.getRuntimeInfo().catch(() => null),
    ])
      .then(([s, idx, saves, phone, runtime]) => {
        if (cancelled) return;
        setAssetsIndex(idx);
        setSavesOverview(saves);
        setRuntimeInfo(runtime);
        applyPhoneState(phone, false);
        applyNewState(s, "initial");
      })
      .catch(err => {
        if (!cancelled) setError(err instanceof Error ? err.message : "无法连接到本地服务");
      });
    return () => {
      cancelled = true;
    };
  }, [applyNewState, applyPhoneState]);

  useEffect(() => {
    if (sysTab !== null) {
      void api.getSaves().then(setSavesOverview).catch(() => {});
    }
  }, [sysTab]);

  useEffect(() => {
    const form = state?.opening.form;
    if (screen !== "play" || !state?.opening.required || !form) {
      setOpeningPreview(null);
      return;
    }
    const optionalFields = new Set(["appearance", "personality", "background", "past-experience", "extra-settings", "custom-bio"]);
    const allFilled = form.fields.every(f => {
      if (optionalFields.has(f.id)) return true;
      if (f.visibleWhen && !Object.entries(f.visibleWhen).every(([k, v]) => openingAnswers[k] === v)) {
        return true;
      }
      return Boolean((openingAnswers[f.id] ?? "").trim());
    });
    if (!allFilled) {
      setOpeningPreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .previewOpening(openingAnswers)
        .then(res => {
          if (!cancelled) setOpeningPreview(res.preview);
        })
        .catch(() => {
          if (!cancelled) setOpeningPreview(null);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [screen, state?.opening.required, state?.opening.form, openingAnswers]);

  useEffect(() => {
    if (screen !== "play" || !prefs.autoReply || !shouldAutoOpenRef.current) return;
    if (!state || state.opening.required || state.story?.step?.cursor || state.actors.length === 0) return;
    if (busy || playback.isTyping || playback.queue.length > 0 || composerOpen || sysTab !== null) return;
    const timer = window.setTimeout(() => {
      shouldAutoOpenRef.current = false;
      setComposerOpen(true);
    }, 340);
    return () => window.clearTimeout(timer);
  }, [screen, prefs.autoReply, state, busy, playback.isTyping, playback.queue.length, composerOpen, sysTab]);

  useEffect(() => {
    if (!composerOpen) return;
    const timer = window.setTimeout(() => composerInputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [composerOpen]);

  const openSystemTab = useCallback((tab: SystemTab) => {
    setMenuOpen(false);
    setMoveOpen(false);
    setStudioOpen(false);
    setPhoneOpen(false);
    setComposerOpen(false);
    setSysTab(tab);
  }, [setComposerOpen, setPhoneOpen]);

  const openComposer = useCallback(() => {
    sceneRequest.current?.abort();
    if (screen !== "play" || !state || state.opening.required || (busy && !sceneRequest.current)) return;
    shouldAutoOpenRef.current = false;
    setStudioOpen(false);
    setMoveOpen(false);
    setMenuOpen(false);
    setSysTab(null);
    setComposerOpen(true);
  }, [screen, state, busy, setComposerOpen]);

  const sceneCursor=state?.story?.step?.cursor;
  const paused=screen!=="play" || !!(sysTab || phoneOpen || menuOpen || moveOpen || studioOpen ||
    composerOpen || pendingAction || reviewing || choosing || transition);
  const readScene=useCallback(async()=>{
    if(!sceneCursor || busy || paused || sceneRequest.current)return;
    const controller=new AbortController();
    sceneRequest.current=controller;
    setBusy(true);
    setError(null);
    try{
      const next=await api.continueScene(sceneCursor,controller.signal);
      if(next.story?.step?.cursor===sceneCursor){
        setError("现场暂时没有变化，可以插话或自由行动。");
      }
      applyNewState(next,"update");
    }catch(err){
      const fresh=await api.getState().catch(()=>null);
      if(fresh)applyNewState(fresh,"update");
      if(!controller.signal.aborted)setError("行程未完成，请核对当前位置。");
    }finally{
      sceneRequest.current=null;
      setBusy(false);
    }
  },[sceneCursor,busy,paused,applyNewState]);
  const leaveRoomForReply=async()=>{
    if((paused && !composerOpen) || busy || sceneRequest.current || playback.isTyping || playback.queue.length)return;
    if(composerOpen)setComposerOpen(false);
    const controller=new AbortController();
    sceneRequest.current=controller;
    shouldAutoOpenRef.current=false;
    try{await runAction(()=>api.wait(5,""));}
    finally{sceneRequest.current=null;}
  };

  const advanceDialogue = useCallback(() => {
    if (screen !== "play" || sysTab !== null) return;
    if (phoneOpen) {
      setPhoneOpen(false);
      return;
    }
    if (menuOpen || moveOpen) {
      setMenuOpen(false);
      setMoveOpen(false);
      return;
    }
    if (playback.advanceStep()) return;
    if (!composerOpen) openComposer();
  }, [screen, sysTab, phoneOpen, menuOpen, moveOpen, playback, composerOpen, openComposer]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if(e.isComposing || e.keyCode===229)return;
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        if (sysTab !== null) {
          e.preventDefault();
          setSysTab(null);
          return;
        }
        if (screen !== "play" || !state || state.opening.required) return;
        e.preventDefault();
        if (composerOpen) {
          setComposerOpen(false);
          (document.activeElement as HTMLElement | null)?.blur?.();
        } else if (phoneOpen) {
          setPhoneOpen(false);
        } else if (studioOpen || menuOpen || moveOpen) {
          setStudioOpen(false);
          setMenuOpen(false);
          setMoveOpen(false);
        } else {
          setSysTab("overview");
        }
        return;
      }

      if (screen !== "play" || !state || state.opening.required || sysTab !== null) return;
      if (phoneOpen && e.key.toLowerCase() !== "p") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if(e.repeat && (e.key===" " || e.key==="Enter"))return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        advanceDialogue();
      } else if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        togglePhone();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        openComposer();
      } else if (e.key === "h" || e.key === "H") {
        e.preventDefault();
        prefs.toggleHudVisible();
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        openSystemTab("backlog");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, state, advanceDialogue, composerOpen, studioOpen, menuOpen, moveOpen, sysTab, openComposer, openSystemTab, phoneOpen, togglePhone, prefs]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (screen !== "play" || !state || state.opening.required || sysTab !== null || composerOpen || studioOpen || phoneOpen) return;
      if (e.deltaY < -30) openSystemTab("backlog");
    },
    [screen, state, sysTab, composerOpen, studioOpen, phoneOpen, openSystemTab],
  );

  function refreshSaves() {
    void api.getSaves().then(setSavesOverview).catch(() => {});
  }


  const openAnswersCurrent = state?.opening.current?.answers;
  const playerName =
    `${openAnswersCurrent?.["family-name"] ?? ""}${openAnswersCurrent?.["given-name"] ?? ""}`.trim() ||
    openAnswersCurrent?.name ||
    "我";
  const speakerName = playback.activeLine
    ? playback.activeLine.speaker === null
      ? playerName
      : playback.activeLine.speaker
    : null;
  const speakerMeta = playback.activeLine ? getSpeakerMeta(playback.activeLine.speaker, playerName) : null;

  const rootStyle: CSSProperties = {
    "--dialogue-font-size": `${prefs.fontSize}px`,
    "--box-opacity": String(prefs.boxOpacity),
  } as CSSProperties;

  const hhmm = state?.clock ? splitClockTime(state.clock.time) : "";
  const dateLabel = state?.clock
    ? `${formatShortDate(state.clock.date)} 周${WEEKDAY_ZH[state.clock.weekday] ?? ""}`
    : "";
  const showHud = prefs.hudVisible || menuOpen || moveOpen;
  const isWaitingReply =
    !playback.isTyping && playback.queue.length === 0 && !composerOpen && !busy && Boolean(state && !state.opening.required);
  const hasContinue = Boolean(state && !state.opening.required);
  const hasExtracted = Boolean(assetsIndex?.hasExtracted);
  const illustrations = assetsIndex?.illustrations ?? [];
  const fallbackTitleBg = hasExtracted
    ? "/extracted/game3/bg/ev05a.webp"
    : assetsIndex?.available
      ? "/pack/bg/bg02/day.png"
      : null;
  const brandLogoUrl = hasExtracted ? brandLogo : null;

  const settingsProps: SettingsPanelProps = {
    uiTheme: prefs.uiTheme,
    onChangeTheme: prefs.setUiTheme,
    fontStyle: prefs.fontStyle,
    onChangeFontStyle: prefs.setFontStyle,
    fontSize: prefs.fontSize,
    onChangeFontSize: prefs.setFontSize,
    textSpeed: prefs.textSpeed,
    onChangeTextSpeed: prefs.setTextSpeed,
    boxOpacity: prefs.boxOpacity,
    onChangeBoxOpacity: prefs.setBoxOpacity,
    hudVisible: prefs.hudVisible,
    onToggleHudVisible: prefs.toggleHudVisible,
    autoReply: prefs.autoReply,
    onToggleAutoReply: prefs.toggleAutoReply,
    showSubtitles: prefs.showSubtitles,
    onToggleShowSubtitles: prefs.toggleShowSubtitles,
    sceneReferences: runtimeInfo?.sceneReferences,
    onToggleSceneReferences: runtimeInfo
      ? async () => {
          try {
            const result = await api.setReferences(!runtimeInfo.sceneReferences);
            setRuntimeInfo({ ...runtimeInfo, sceneReferences: result.enabled });
          } catch {
            setError("原著参考设置未保存");
          }
        }
      : undefined,
    bgmList: assetsIndex?.bgm ?? [],
    bgmMuted: muted,
    bgmVolume: prefs.bgmVolume,
    bgmTrackUrl: prefs.bgmTrackUrl,
    onToggleBgm: handleToggleBgm,
    onChangeBgmVolume: handleChangeBgmVolume,
    onSelectBgmTrack: handleSelectBgmTrack,
  };

  const inPlay = screen === "play" && state !== null && !state.opening.required;

  return (
    <div
      className="vn-root"
      data-theme={prefs.uiTheme}
      data-font={prefs.fontStyle}
      style={rootStyle}
      onWheel={handleWheel}
    >
      <div className="vn-stage" ref={stageHostRef} onClick={inPlay ? advanceDialogue : undefined} />

      {screen === "title" && (
        <TitleScreen
          hasContinue={hasContinue}
          hasSaves={Boolean(savesOverview && savesOverview.worldlines.length > 0)}
          illustrations={illustrations}
          fallbackBackgroundUrl={fallbackTitleBg}
          logoUrl={brandLogoUrl}
          bgmMuted={muted}
          hasBgm={(assetsIndex?.bgm?.length ?? 0) > 0}
          busy={busy}
          onContinue={() => setScreen("play")}
          onNewGame={() =>
            void runAction(async () => {
              const next = await api.newGame();
              const old = state?.opening.current?.answers;
              if (old) setPreviousOpening(Object.fromEntries((next.opening.form?.fields ?? [])
                .filter(f => old[f.id] && old[f.id] !== "未填写").map(f => [f.id,old[f.id]])));
              refreshSaves();
              setScreen("play");
              return next;
            }, "reset")
          }
          onOpenSaves={() => {
            refreshSaves();
            setSysTab("saves");
          }}
          onOpenSettings={() => setSysTab("settings")}
          onToggleBgm={handleToggleBgm}
        />
      )}

      {/* TOP-LEFT HUD */}
      {inPlay && state && (
        <LocationHud
          showHud={showHud}
          dateLabel={dateLabel}
          hhmm={hhmm}
          state={state}
          moveOpen={moveOpen}
          busy={busy}
          onToggleMove={() => {
            setMoveOpen(v => !v);
            setMenuOpen(false);
          }}
          onMove={dest => {
            setMoveOpen(false);
            void runAction(() => api.move(dest));
          }}
          onWait={seconds => {
            setMoveOpen(false);
            void runAction(() => api.wait(seconds));
          }}
        />
      )}

      {/* TOP-RIGHT HUD */}
      {inPlay && state && (
        <nav className={`vn-hud-right ${!showHud ? "is-hidden" : ""}`} aria-label="菜单">
          {phoneState?.available && (
            <button
              className={`vn-menu-btn vn-phone-btn ${phoneOpen ? "is-open" : ""}`}
              onClick={() => togglePhone()}
              aria-label="手机"
            >
              <IconPhone size={16} />
              {phoneState.unreadTotal > 0 && <span className="vn-phone-dot" aria-hidden="true" />}
            </button>
          )}
          <button
            className={`vn-menu-btn ${menuOpen || studioOpen ? "is-open" : ""}`}
            onClick={() => {
              if (studioOpen) {
                setStudioOpen(false);
              } else {
                setPhoneOpen(false);
                setMenuOpen(v => !v);
                setMoveOpen(false);
              }
            }}
            aria-label={studioOpen ? "关闭" : "菜单"}
          >
            <IconMenu open={menuOpen || studioOpen} />
          </button>

          {menuOpen && (
            <div className="vn-popover vn-paper-tex">
              <button className="vn-popover-item" onClick={() => openSystemTab("overview")}>
                <span className="vn-popover-item-left"><IconLog /><span>档案与世界</span></span>
              </button>
              <button className="vn-popover-item" onClick={() => openSystemTab("backlog")}>
                <span className="vn-popover-item-left"><IconLog /><span>对话记录</span></span>
                <span className="vn-popover-meta">{state.transcript.length}</span>
              </button>
              <button
                className="vn-popover-item"
                onClick={() => {
                  setMenuOpen(false);
                  setStudioOpen(true);
                }}
              >
                <span className="vn-popover-item-left"><IconSpark /><span>立绘与表情</span></span>
              </button>
              {assetsIndex && assetsIndex.bgm.length > 0 && (
                <button className={`vn-popover-item ${!muted ? "is-active" : ""}`} onClick={handleToggleBgm}>
                  <span className="vn-popover-item-left"><IconMusic playing={!muted} /><span>背景音乐</span></span>
                  <span className="vn-popover-meta">{muted ? "关" : "开"}</span>
                </button>
              )}
              <div className="vn-popover-sep" />
              <button className="vn-popover-item" onClick={() => openSystemTab("settings")}>
                <span className="vn-popover-item-left"><IconSettings /><span>界面设置</span></span>
              </button>
              <button className="vn-popover-item" onClick={() => openSystemTab("models")}>
                <span className="vn-popover-item-left"><IconSpark /><span>模型接入</span></span>
              </button>
              {runtimeInfo && <button className="vn-popover-item" onClick={async()=>{
                try{const result=await api.setReferences(!runtimeInfo.sceneReferences);
                  setRuntimeInfo({...runtimeInfo,sceneReferences:result.enabled});}
                catch{setError("原著参考设置未保存")}
              }}>原著场景增强 · {runtimeInfo.sceneReferences?"开":"关"}</button>}
              {runtimeInfo?.capabilities.debugPanel && (
                <button className="vn-popover-item" onClick={() => openSystemTab("debug")}>
                  <span className="vn-popover-item-left"><IconLog /><span>开发者面板</span></span>
                </button>
              )}
              {runtimeInfo && (
                <div className="vn-runtime-pill">
                  <span>
                    {runtimeInfo.mode === "model"
                      ? `模型 · ${runtimeInfo.characterModel?.model ?? runtimeInfo.protocol}`
                      : runtimeInfo.mode === "offline-hybrid"
                        ? "离线混合演出"
                        : "离线规则"}
                  </span>
                </div>
              )}
            </div>
          )}
        </nav>
      )}

      {/* SCENE STORY CHOICES & CONTINUE */}
      {inPlay && !paused && state && (state.story?.step?.choice || (sceneCursor && state.story?.step)) && (
        <div style={{position:"absolute",top:"12%",left:"50%",transform:"translateX(-50%)",zIndex:15,display:"flex",flexWrap:"wrap",
          justifyContent:"center",gap:8,padding:"8px 12px",borderRadius:14,background:"rgba(249,252,255,.92)",boxShadow:"0 4px 18px rgba(20,38,60,.12)",maxWidth:"88vw",pointerEvents:"auto"}}>
          {state.story?.step?.choice && <>
            <button type="button" className="vn-models-mini-btn" disabled={busy || playback.isTyping || !!playback.queue.length}
              onClick={()=>void runAction(()=>api.respondScene(state.story!.step!.choice!.token,"accept"))}>{state.story.step.choice.label}</button>
            <button type="button" className="vn-models-mini-btn" disabled={busy || playback.isTyping || !!playback.queue.length}
              onClick={()=>void runAction(()=>api.respondScene(state.story!.step!.choice!.token,"decline"))}>仅参观</button>
          </>}
          {sceneCursor && state.story?.step && <button type="button" className="vn-models-mini-btn"
            disabled={busy || playback.isTyping || !!playback.queue.length} onClick={()=>void readScene()}>
            {state.story.step.wait?"等到约定时间":state.story.step.stage==="join"?"跟随"+state.story.step.lead+"前往"+state.story.step.place:state.story.step.label+" · 赴约"}
          </button>}
        </div>
      )}
      {inPlay && maintToast && <div className="vn-maint-toast" role="status">{maintToast}</div>}
      {inPlay && state?.story && !sysTab && !composerOpen &&
        (state.story.moments.length>0 || state.story.resolved.length>0 || state.story.step?.stage==="joined") && (
        <details key={state.story.moments.length} open={false} style={{position:"absolute",top:"5rem",right:"1rem",zIndex:12,maxWidth:"min(24rem,90vw)",
          maxHeight:"45vh",overflowY:"auto",padding:"0.65rem 1rem",background:"var(--panel,#fff)",color:"#33475b",
          borderRadius:"1rem",boxShadow:"0 3px 16px #22334422",pointerEvents:"auto"}}>
          <summary style={{cursor:"pointer"}}>{state.story.moments.length?"现场动静":"剧情回顾"}</summary>
          {state.story.step?.stage==="joined" && <p>{state.story.step.label}</p>}
          {state.story.moments.map(m=><p key={m.actor+m.text}><strong>{m.actor}</strong>　{m.text}</p>)}
          {state.story.resolved.map(r=><p key={r.at+r.title}><strong>{r.title}</strong><br/>{r.summary}</p>)}
        </details>
      )}
      {inPlay && state?.maintenance && (state.maintenance.pending || state.maintenance.errors.length > 0) && (
        <div className="vn-maint-bar" role="status">
          <span>
            {state.maintenance.errors.length > 0
              ? `后台维护出现异常（已保留当前世界进度）：${state.maintenance.errors[0]}`
              : "尚有待整理的当日记录，可随时补全。"}
          </span>
          <button
            type="button"
            className="vn-maint-btn"
            disabled={busy}
            onClick={() => void runAction(() => api.catchUp(), "update")}
          >
            重新整理
          </button>
        </div>
      )}

      {/* LOCK-SCREEN NOTIFICATION BANNER */}
      {inPlay && phoneToast && !phoneOpen && (
        <button type="button" className="vn-phone-toast" onClick={() => togglePhone(phoneToast.threadId)}>
          <span className="vn-phone-toast-icon" aria-hidden="true"><IconPhone size={14} /></span>
          <span className="vn-phone-toast-body">
            <span className="vn-phone-toast-title">{phoneToast.title}</span>
            <span className="vn-phone-toast-text">{phoneToast.text}</span>
          </span>
        </button>
      )}

      {/* SMARTPHONE PANEL */}
      {inPlay && state && phoneOpen && (
        <PhonePanel
          phone={phoneState}
          bonds={state.bonds}
          inventory={state.inventory ?? null}
          actors={state.actors}
          actionError={error}
          onItem={(action,id,target)=>void runAction(()=>api.inventoryAction(state.save?.number,action,id,target))}
          onDismissReminder={id=>runPhoneAction(()=>api.dismissReminder(id))}
          playerName={playerName}
          clockTime={hhmm}
          clockDate={state.clock?.date ?? "2016-05-16"}
          currentPlace={state.location ?? "侍奉部部室"}
          exits={state.exits ?? []}
          onMove={async dest => {
            await runAction(() => api.move(dest));
          }}
          initialThreadId={phoneThreadId}
          illustrations={illustrations}
          bgmList={assetsIndex?.bgm ?? []}
          bgmMuted={muted}
          bgmTrackUrl={prefs.bgmTrackUrl}
          busy={busy}
          onClose={() => setPhoneOpen(false)}
          onToggleBgm={handleToggleBgm}
          onSelectBgmTrack={handleSelectBgmTrack}
          onAddContact={actor => runPhoneAction(() => api.addPhoneContact(actor))}
          onCreateGroup={(title, members) => runPhoneAction(() => api.createPhoneGroup(title, members))}
          onSocial={async action => {
            setBusy(true);
            try {
              applyPhoneState(await api.social(action), false);
              return true;
            } catch {
              return false;
            } finally {
              setBusy(false);
            }
          }}
          onSendMessage={(threadId, text) => runPhoneAction(() => api.sendPhoneMessage(threadId, text))}
          onReadThread={threadId => runPhoneAction(() => api.readPhoneThread(threadId))}
          onAddPlan={(date, time, title) => runPhoneAction(() => api.addPhonePlan(date, time, title))}
          onCancelPlan={id => runPhoneAction(() => api.cancelPhonePlan(id))}
        />
      )}

      {/* STUDIO DRAWER */}
      {inPlay && state && studioOpen && (
        <StudioDrawer
          side={studioSide}
          actors={state.actors}
          stageActors={state.stage.actors}
          assetsIndex={assetsIndex}
          selectedActor={studioActor}
          lipTestActor={lipTestActor}
          onSelectActor={setStudioActor}
          onToggleLipTest={actorId => setLipTestActor(prev => (prev === actorId ? null : actorId))}
          onSetCue={cue => void runAction(() => api.setCue(cue))}
          onClose={() => setStudioOpen(false)}
        />
      )}

      {/* SYSTEM MENU */}
      {sysTab !== null && state && (
        <SystemMenu
          openingAnswers={openAnswersCurrent}
          initialTab={sysTab}
          titleMode={screen === "title"}
          logoUrl={brandLogoUrl}
          location={state.location}
          dateLabel={dateLabel}
          periodLabel={TIME_ZH[state.timeOfDay]}
          hhmm={hhmm}
          exits={state.exits}
          timeOfDay={state.timeOfDay}
          transcript={state.transcript}
          playerName={playerName}
          saves={savesOverview}
          canSaveCurrent={inPlay}
          sceneDebug={state.story && <section>
            <strong>剧情调试 · 已变更 {state.story.changedFlags} 个标记</strong>
            {state.story.choices.map(c=><button type="button" key={c.value} disabled={busy}
              onClick={()=>{if(window.confirm("强制写入剧情结果？\n"+c.label))
              void runAction(()=>api.chooseStory(state.save?.number,c.value))}}>强制结算 · {c.label}</button>)}
          </section>}
          debugAvailable={Boolean(runtimeInfo?.capabilities.debugPanel)}
          busy={busy}
          settings={settingsProps}
          onClose={() => setSysTab(null)}
          onMove={dest => {
            setSysTab(null);
            void runAction(() => api.move(dest));
          }}
          onWait={() => {
            setSysTab(null);
            void runAction(() => api.wait(1800));
          }}
          onSaveCheckpoint={async label => {
            setBusy(true);
            setError(null);
            try {
              const res = await api.saveCheckpoint(label);
              setSavesOverview(res.saves);
            } catch (err) {
              setError(err instanceof Error ? err.message : "保存书签失败");
            } finally {
              setBusy(false);
            }
          }}
          onLoadCheckpoint={number =>
            void runAction(async () => {
              const res = await api.loadCheckpoint(number);
              setSavesOverview(res.saves);
              setSysTab(null);
              setScreen("play");
              return res.state;
            }, "reset")
          }
          onResumeBranch={number => {
            if (screen === "play" && state?.save?.number === number) {
              setSysTab(null);
              return;
            }
            void runAction(async () => {
              const res = await api.resumeBranch(number);
              setSavesOverview(res.saves);
              setSysTab(null);
              setScreen("play");
              return res.state;
            }, "reset");
          }}
          onDeleteSave={async number => {
            await runAction(async () => {
              const res = await api.deleteSave(number);
              setSavesOverview(res.saves);
              return res.state;
            }, "reset");
          }}
          onOpenStudio={() => {
            setSysTab(null);
            setStudioOpen(true);
          }}
          onReturnTitle={() => {
            setSysTab(null);
            setStudioOpen(false);
            setComposerOpen(false);
            refreshSaves();
            setScreen("title");
          }}
        />
      )}

      {/* ACTION CONFIRMATION MODAL */}
      {inPlay && pendingAction && (
        <ActionConfirmModal
          preview={pendingAction}
          canSpeakInstead={Boolean(state && state.actors.length > 0)}
          busy={busy}
          onConfirm={handleConfirmPendingAction}
          onSpeakInstead={() => void handleCancelPendingAction(true)}
          onCancel={() => void handleCancelPendingAction(false)}
        />
      )}

      {inPlay && state && reviewing && <NarrativeReview {...reviewing} actors={state.actors} exits={state.exits}
        cancel={()=>{setDraft(reviewing.text);setComposerOpen(true);setReviewing(null)}}
        speak={(words,actor)=>{setReviewing(null);sendSpokenText(words,[actor],undefined,reviewing.text)}}
        move={destination=>{const r=reviewing.review;setReviewing(null);void runAction(()=>r.knock && destination===r.destination?api.travel(r.goal||destination,undefined,true):api.move(destination),"update",reviewing.text)}}
        wait={seconds=>{const r=reviewing.review;setReviewing(null);void runAction(()=>api.wait(seconds,r.knock?r.action:undefined),"update",reviewing.text)}}/>}
      {inPlay && state && choosing && <ReplyTargets actors={state.actors} text={choosing.text}
        onCancel={()=>{
          setChoosing(null);
          if(choosing.action) setPendingAction(choosing.action);
          else {setDraft(choosing.text);setComposerOpen(true);}
        }}
        onSend={ids=>{
          setChoosing(null);
          const action=choosing.action;
          if(action) void runAction(async ()=>(await api.confirmAction(action.id,ids)).state);
          else sendSpokenText(choosing.text,ids);
        }}/>}

      {/* FLOATING QUOTE-LINE INPUT (always ready when idle in-play) */}
      {inPlay && state && (composerOpen || (!paused && !playback.isTyping && playback.queue.length === 0 && !phoneOpen && !studioOpen)) && (
        <ActionComposer
          inputRef={composerInputRef}
          draft={draft}
          unsent={unsent}
          hasActors={state.actors.length > 0}
          busy={busy}
          canWaitObserve={!playback.isTyping && playback.queue.length === 0}
          onChangeDraft={setDraft}
          onSubmit={e => void handleSpeak(e, false)}
          onSendRawDialogue={() => {
            setUnsent(null);
            setDraft("");
            setComposerOpen(false);
            sendSpokenText(draft);
          }}
          onObserve={() => void leaveRoomForReply()}
        />
      )}

      {/* DIALOGUE BOX (THEME A & B) */}
      {inPlay && state && (
        <DialogueBox
          uiTheme={prefs.uiTheme}
          error={error}
          turnProgress={turnProgress}
          speakerName={speakerName}
          speakerMeta={speakerMeta}
          activeLine={playback.activeLine}
          displayedText={playback.displayedText}
          showSubtitles={prefs.showSubtitles}
          isTyping={playback.isTyping}
          queueLength={playback.queue.length}
          isWaitingReply={isWaitingReply}
          location={state.location}
          openingScene={!state.transcript.length && state.location === state.opening.current?.location &&
            state.clock?.day === 1 && state.clock.time === state.opening.current?.time
            ? openAnswersCurrent?.["opening-scene"] : undefined}
          hasActors={state.actors.length > 0}
          onDismissError={() => setError(null)}
          onCancelTurn={() => turnAbortRef.current?.abort()}
          onAdvance={advanceDialogue}
        />
      )}

      {/* OPENING SCREEN */}
      {screen === "play" && state && state.opening.required && state.opening.form && (
        <OpeningReview
          key={state.save?.number}
          reuse={previousOpening || savesOverview?.worldlines.length ? async () => {
            if(Object.keys(openingAnswers).some(k=>k!=="start-date" && openingAnswers[k]?.trim()) &&
               !window.confirm("用上次的设定替换当前表单吗？"))return;
            setBusy(true);
            setError(null);
            try { setOpeningAnswers(previousOpening ?? (await api.previousOpening()).answers); }
            catch { setError("未找到可沿用的人物档案，原表单未改变。"); }
            finally { setBusy(false); }
          } : undefined}
          form={state.opening.form}
          dateNodes={state.opening.dateNodes ?? []}
          answers={openingAnswers}
          preview={openingPreview}
          brandLogoUrl={brandLogoUrl}
          dateLabel={dateLabel}
          error={error}
          busy={busy}
          onChangeAnswer={(fieldId, value) => setOpeningAnswers(prev => ({ ...prev, [fieldId]: value }))}
          onBackToTitle={() => {
            refreshSaves();
            setScreen("title");
          }}
          onConfirm={review => void runAction(() => api.confirmOpening(openingAnswers, review))}
        />
      )}

      {/* SCENE TRANSITION */}
      <SceneTransition
        key={transition?.key ?? 0}
        visible={transition !== null}
        logoUrl={brandLogoUrl}
        dateLabel={transition?.dateLabel ?? ""}
        location={transition?.location ?? ""}
        periodLabel={transition?.periodLabel ?? ""}
      />

      {/* BOOT ERROR */}
      {!state && error && (
        <div className="vn-modal-backdrop">
          <div className="vn-open-card vn-paper-tex">
            <div className="vn-open-aside">
              <div><h1 className="vn-open-title">未能连接</h1></div>
            </div>
            <div className="vn-open-body">
              <div className="vn-error">{error}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
