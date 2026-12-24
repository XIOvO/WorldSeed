import { useState } from "react";
import { AVATAR_URL } from "../worlds/current.ts";
export function Avatar({ name, isGroup = false }: { name: string; isGroup?: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = !isGroup ? AVATAR_URL[name] : undefined;
  if (src && !failed) {
    return (
      <span className="vn-phone-avatar">
        <img src={src} alt={name} onError={() => setFailed(true)} />
      </span>
    );
  }
  return <span className="vn-phone-avatar is-initial">{name.slice(0, 1)}</span>;
}

