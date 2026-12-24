import { BUILTIN_ALBUM } from "../worlds/current.ts";
import { useRef, useState } from "react";
import type { PhoneStateView, SocialAction } from "../types.ts";
import { Avatar } from "./Avatar.tsx";
export function Timeline({
  phone,
  busy,
  playerName,
  send,
}: {
  phone: PhoneStateView;
  busy: boolean;
  playerName: string;
  send: (action: SocialAction) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState("");
  const [scope, setScope] = useState("friends");
  const [people, setPeople] = useState<string[]>([]);
  const [reply, setReply] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);
  const name = (id: string | null) =>
    id === null
      ? playerName
      : (phone.contacts.find((c) => c.actor === id)?.name ?? id);
  const audience = scope === "friends" ? null : scope === "self" ? [] : people;
  const image = BUILTIN_ALBUM.find((i) => i.id === photo);
  const submit = async (action: SocialAction, done?: () => void) => {
    if (busy || lock.current) return;
    lock.current = true;
    setError("");
    try {
      if (await send(action)) done?.();
      else setError("操作未完成，请重新打开动态确认后再试。");
    } finally {
      lock.current = false;
    }
  };
  if (!phone.timeline)
    return <div className="vn-phone-empty">此存档未启用动态。</div>;
  return (
    <div className="vn-line-timeline ws-feed">
      <form
        className="vn-tl-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(
            {
              kind: "publish",
              text: text.trim(),
              audience,
              image: photo || null,
            },
            () => {
              setText("");
              setPhoto("");
            },
          );
        }}
      >
        <textarea
          rows={3}
          aria-label="动态正文"
          placeholder="分享今天的一件小事…"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
        />
        {image && (
          <img className="ws-photo" src={image.url} alt={image.label} />
        )}
        <div className="ws-tools">
          <select
            aria-label="添加照片"
            value={photo}
            onChange={(e) => setPhoto(e.target.value)}
          >
            <option value="">＋ 照片</option>
            {BUILTIN_ALBUM.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
          <select
            aria-label="可见范围"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="friends">当前好友 ({phone.contacts.length})</option>
            <option value="some">指定好友</option>
            <option value="self">仅自己</option>
          </select>
        </div>
        {scope === "some" && (
          <div className="ws-tools">
            {phone.contacts.map((c) => (
              <label key={c.actor}>
                <input
                  type="checkbox"
                  checked={people.includes(c.actor)}
                  onChange={(e) =>
                    setPeople(
                      e.target.checked
                        ? [...people, c.actor]
                        : people.filter((a) => a !== c.actor),
                    )
                  }
                />
                {c.name}
              </label>
            ))}
          </div>
        )}
        <div className="ws-tools">
          <small>
            {text.length}/500 ·{" "}
            {audience?.length === 0 || !phone.contacts.length
              ? "仅自己可见"
              : "按发布时好友可见"}
          </small>
          <button
            className="ws-primary"
            disabled={
              busy ||
              (!text.trim() && !photo) ||
              (scope === "some" && !people.length)
            }
          >
            发布
          </button>
        </div>
      </form>
      {error && <div role="alert">{error}</div>}
      {!phone.timeline.length && (
        <div className="vn-phone-empty">还没有动态。发一条试试吧。</div>
      )}
      {phone.timeline.map((post) => {
        const liked = post.likes.includes(null);
        const pic = BUILTIN_ALBUM.find((i) => i.id === post.image);
        return (
          <article className="vn-tl-card" key={post.id}>
            <div className="vn-tl-head">
              <Avatar name={name(post.actor)} />
              <div className="vn-tl-meta">
                <span className="vn-tl-author">{name(post.actor)}</span>
                <span className="vn-tl-time">
                  {post.date.slice(5)} · {post.time.slice(0, 5)}
                </span>
              </div>
            </div>
            {post.actor === null && (
              <small>
                {post.audience.length
                  ? "可见好友 · " + post.audience.map(name).join("、")
                  : "仅自己可见"}
              </small>
            )}
            {post.text && <p className="vn-tl-text">{post.text}</p>}
            {pic && <img className="ws-photo" src={pic.url} alt={pic.label} />}
            <div className="vn-tl-foot ws-tools">
              <button
                className={"vn-tl-like" + (liked ? " is-liked" : "")}
                aria-pressed={liked}
                disabled={busy}
                onClick={() =>
                  void submit({ kind: "like", post: post.id, liked: !liked })
                }
              >
                {liked ? "♥" : "♡"} 赞 {post.likes.length}
              </button>
              <button
                className="vn-tl-like"
                onClick={() => {
                  setReply(reply === post.id ? null : post.id);
                  setComment("");
                }}
              >
                评论 {post.comments.length}
              </button>
            </div>
            {!!post.likes.length && (
              <small>♥ {post.likes.map(name).join("、")}</small>
            )}
            {post.comments.map((c, i) => (
              <p key={i} className="ws-comment">
                <strong>{name(c.actor)}</strong>　{c.text}
              </p>
            ))}
            {reply === post.id && (
              <form
                className="ws-tools"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit(
                    { kind: "comment", post: post.id, text: comment.trim() },
                    () => {
                      setComment("");
                      setReply(null);
                    },
                  );
                }}
              >
                <input
                  aria-label="评论正文"
                  placeholder="写评论…"
                  value={comment}
                  disabled={busy}
                  onChange={(e) => setComment(e.target.value)}
                  maxLength={200}
                />
                <button
                  className="ws-primary"
                  disabled={busy || !comment.trim()}
                >
                  发送
                </button>
              </form>
            )}
          </article>
        );
      })}
    </div>
  );
}
