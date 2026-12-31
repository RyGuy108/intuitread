"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useState } from "react";

import { cropObject, type Crop } from "@/lib/crops";
import type { PaperObject } from "@/lib/objects";
import { placePreview, type Anchor } from "@/lib/preview-place";

import { withoutLabel } from "./gallery-panel";
import { Close } from "./icons";

/** The picture of a figure, table or equation: undefined while it is being cut out, null without one. */
function useObjectCrop(doc: PDFDocumentProxy, object: PaperObject): Crop | null | undefined {
  const [state, setState] = useState<{ object: PaperObject; crop: Crop | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    cropObject(doc, object)
      .catch(() => null)
      .then((crop) => !cancelled && setState({ object, crop }));
    return () => {
      cancelled = true;
    };
  }, [doc, object]);
  return state?.object === object ? state.crop : undefined;
}

export interface ObjectActions {
  onExplain: (object: PaperObject, image: string) => void;
  onAsk: (object: PaperObject, image: string) => void;
  onGo: (object: PaperObject) => void;
  /** Put it in the notebook. */
  onNotebook: (object: PaperObject) => void;
}

/** What each part of a preview takes up besides the picture, for working out the room left. */
const HEAD_AND_ACTIONS = 92;
const CAPTION = 66;

/** A figure, table or equation shown beside the words that name it. */
export function ObjectPreview({
  doc,
  object,
  anchor,
  scale,
  onEnter,
  onLeave,
  onKeep,
  onExplain,
  onAsk,
  onGo,
  onNotebook,
}: ObjectActions & {
  doc: PDFDocumentProxy;
  object: PaperObject;
  anchor: Anchor;
  /** The reader's zoom: the picture is as large here as on its own page. */
  scale: number;
  onEnter: () => void;
  onLeave: () => void;
  /** Missing when it is already kept open. */
  onKeep?: (object: PaperObject) => void;
}) {
  const crop = useObjectCrop(doc, object);
  if (crop === undefined) return null; // cut out ahead of time, or in a moment
  const place = placePreview(
    anchor,
    crop && { width: crop.width * scale, height: crop.height * scale },
    HEAD_AND_ACTIONS + (object.caption ? CAPTION : 0),
    { width: window.innerWidth, height: window.innerHeight },
  );
  return (
    <div
      className="objectPreview"
      role="dialog"
      aria-label={object.label}
      style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="objectHead">
        <span className="objectLabel">{object.label}</span>
        <span className="objectPage">Page {object.page}</span>
      </div>
      {crop && place.image ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
        <img className="objectImage" src={crop.src} alt={object.label} width={place.image.width} height={place.image.height} />
      ) : (
        <p className="hint">Its picture couldn&rsquo;t be cut out of the PDF. Go to its page to see it.</p>
      )}
      {object.caption && (
        <p className="objectCaption" title={object.caption}>
          {withoutLabel(object.caption, object.label)}
        </p>
      )}
      <div className="objectActions">
        {crop && onKeep && (
          <button className="textButton keepButton" onClick={() => onKeep(object)} title="Show it in the side panel while you read">
            Keep open
          </button>
        )}
        <ObjectButtons object={object} image={crop?.src} onExplain={onExplain} onAsk={onAsk} onGo={onGo} onNotebook={onNotebook} />
      </div>
    </div>
  );
}

function ObjectButtons({ object, image, onExplain, onAsk, onGo, onNotebook }: ObjectActions & { object: PaperObject; image?: string }) {
  return (
    <>
      {image && (
        <>
          <button className="textButton" onClick={() => onExplain(object, image)}>
            Explain
          </button>
          <button className="textButton" onClick={() => onAsk(object, image)}>
            Ask about it
          </button>
          <button className="textButton" onClick={() => onNotebook(object)}>
            Add to notebook
          </button>
        </>
      )}
      <button className="textButton" onClick={() => onGo(object)}>
        Go to page {object.page}
      </button>
    </>
  );
}

/** One figure, table or equation kept in view at the top of the side panel. */
export function KeptObject({
  doc,
  object,
  onEnlarge,
  onClose,
  ...actions
}: ObjectActions & {
  doc: PDFDocumentProxy;
  object: PaperObject;
  onEnlarge: (object: PaperObject, anchor: Anchor) => void;
  onClose: () => void;
}) {
  const crop = useObjectCrop(doc, object);
  return (
    <section className="keptObject" aria-label={`${object.label}, kept open`}>
      <div className="objectHead">
        <span className="objectLabel">{object.label}</span>
        <span className="objectPage">Page {object.page}</span>
        <button className="iconButton small" onClick={onClose} aria-label={`Close ${object.label}`} title="Close">
          <Close />
        </button>
      </div>
      {crop && (
        <button
          className="keptImage"
          title="Show it larger"
          aria-label={`Show ${object.label} larger`}
          onClick={(event) => {
            const { left, right, top } = event.currentTarget.getBoundingClientRect();
            onEnlarge(object, { left, right, top, bottom: top });
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize */}
          <img src={crop.src} alt="" style={{ maxWidth: `${Math.round(crop.width * 1.6)}px` }} />
        </button>
      )}
      {crop === null && <p className="hint">Its picture couldn&rsquo;t be cut out of the PDF.</p>}
      {object.caption && (
        <p className="objectCaption" title={object.caption}>
          {withoutLabel(object.caption, object.label)}
        </p>
      )}
      <div className="objectActions">
        <ObjectButtons object={object} image={crop?.src} {...actions} />
      </div>
    </section>
  );
}
