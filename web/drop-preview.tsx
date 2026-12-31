import { useState } from "react";
import { siteMark } from "./site-marks.js";
import { FileText, Image as ImageIcon } from "lucide-react";

export function DropPreview({
  sourceId,
  hasImage,
  host,
  enabled,
  size = "list",
}: {
  sourceId: string;
  hasImage: boolean;
  host: string;
  enabled: boolean;
  size?: "list" | "grid";
}) {
  const [failedSource, setFailedSource] = useState("");
  const mark = host && !hasImage ? siteMark(host) : null;
  const preview = enabled && hasImage && failedSource !== sourceId;
  return (
    <span className="drop-preview" aria-hidden="true">
      {preview ? (
        <img
          className="drop-thumbnail"
          src={`/api/sources/${encodeURIComponent(sourceId)}/thumbnail${size === "grid" ? "?size=grid" : ""}`}
          alt=""
          width={size === "grid" ? 320 : 72}
          height={size === "grid" ? 240 : 56}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSource(sourceId)}
        />
      ) : mark ? (
        <span className={`site-mark site-${mark.tone}`}>
          {mark.path ? (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              <path d={mark.path} />
            </svg>
          ) : (
            mark.letter
          )}
        </span>
      ) : (
        <span className="item-icon">
          {hasImage ? <ImageIcon size={21} /> : <FileText size={21} />}
        </span>
      )}
    </span>
  );
}
