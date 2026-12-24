import { useState } from "react";

interface SceneTransitionProps {
  visible: boolean;
  logoUrl?: string | null;
  dateLabel: string;
  location: string;
  periodLabel: string;
}

/** Cinematic light-novel chapter card overlay for location & time-of-day shifts. */
export function SceneTransition({ visible, logoUrl = null, dateLabel, location, periodLabel }: SceneTransitionProps) {
  const [logoFailed, setLogoFailed] = useState(false);
  if (!visible) return null;
  return (
    <div className="vn-transition" aria-hidden="true">
      <div className="vn-transition-inner">
        {logoUrl && !logoFailed && (
          <img
            className="vn-transition-logo"
            src={logoUrl}
            alt=""
            draggable={false}
            onError={() => setLogoFailed(true)}
          />
        )}
        {dateLabel && <div className="vn-transition-date">{dateLabel}</div>}
        <div className="vn-transition-rule" />
        <div className="vn-transition-loc">{location}</div>
        {periodLabel && <div className="vn-transition-period">{periodLabel}</div>}
      </div>
    </div>
  );
}
