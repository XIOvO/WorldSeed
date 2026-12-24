import { useEffect, useRef, useState } from "react";
import type { NarrativePreview } from "../types.ts";

type Props = {
  text: string;
  review: NarrativePreview;
  actors: string[];
  exits: string[];
  cancel: () => void;
  speak: (words: string, actor: string) => void;
  move: (destination: string) => void;
  wait: (seconds: number) => void;
};

export function NarrativeReview({ text, review, actors, exits, cancel, speak, move, wait }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [words, setWords] = useState(review.speech);
  const [actor, setActor] = useState(review.actor || (actors.length === 1 ? actors[0] : ""));
  const [destination, setDestination] = useState(review.destination);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const field = {
    padding: 10,
    border: "1px solid #b4c9d9",
    borderRadius: 10,
    color: "#25394c",
    background: "white",
    minWidth: 0,
  };
  const button = { ...field, background: "#386589", color: "white", cursor: "pointer" };
  return (
    <dialog
      ref={ref}
      onCancel={cancel}
      aria-label="叙事确认"
      style={{
        margin: "auto",
        width: "min(520px,90vw)",
        maxHeight: "86vh",
        overflow: "auto",
        border: 0,
        borderRadius: 18,
        background: "#f6faff",
        color: "#24394c",
        padding: 24,
        boxShadow: "0 18px 70px #102b4955",
      }}
    >
      <div style={{ display: "grid", gap: 12, overflowWrap: "anywhere" }}>
        <strong style={{ fontSize: 20 }}>叙事确认</strong>
        <details>
          <summary>查看原文</summary>
          {text}
        </details>
        {review.action && <div>尝试行动 · {review.action}</div>}
        {review.thought && <div>内心活动 · {review.thought}</div>}
        <div style={{ background: "#e5eff7", borderRadius: 10, padding: 12 }}>GM · {review.assessment}</div>
        <small>尚未改变世界。每次只执行选中的一项，内心活动不会自动说出口。</small>
        {review.destination && (
          <div style={{ display: "grid", gap: 8 }}>
            <strong>建议下一站 · {review.destination}</strong>
            <small>{review.routeReason}</small>
            <button type="button" style={button} onClick={() => move(review.destination)}>
              确认前往{review.destination}
            </button>
            <small>本次只移动你。其他角色按剧情和各自的行动安排移动。</small>
          </div>
        )}
        {exits.length > 0 && (!review.destination || exits.length > 1) && (
          <details>
            <summary style={{ cursor: "pointer" }}>
              {review.destination ? "更改目的地" : "手动选择地点"}
            </summary>
            <div style={{ display: "flex", gap: 8 }}>
              <select
                style={{ ...field, flex: 1 }}
                aria-label="相邻地点"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
              >
                <option value="">选择相邻地点</option>
                {exits.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <button style={button} disabled={!destination} onClick={() => move(destination)}>
                确认移动
              </button>
            </div>
          </details>
        )}
        {review.seconds > 0 && (
          <button style={button} onClick={() => wait(review.seconds)}>
            等待 {review.seconds} 秒
          </button>
        )}
        {actors.length > 0 && (
          <>
            <label htmlFor="spoken-excerpt">公开对白 · 只有下框内容会说出口</label>
            <textarea
              style={field}
              id="spoken-excerpt"
              rows={2}
              placeholder="没有识别到对白，可手动填写"
              value={words}
              onChange={(e) => setWords(e.target.value)}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <select
                aria-label="回应者"
                style={{ ...field, flex: 1 }}
                value={actor}
                onChange={(e) => setActor(e.target.value)}
              >
                <option value="">选择回应者</option>
                {actors.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <button
                style={{ ...button, opacity: actor ? 1 : 0.5 }}
                disabled={!actor}
                onClick={() => speak(words.trim() || "……", actor)}
              >
                {words.trim() ? "仅发送对白" : "保持沉默并继续"}
              </button>
            </div>
          </>
        )}
        <button style={field} onClick={cancel}>
          返回修改原文
        </button>
      </div>
    </dialog>
  );
}
