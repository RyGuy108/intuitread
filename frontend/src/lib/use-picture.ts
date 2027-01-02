import { useEffect, useState } from "react";

import { notebookImage } from "./notebook-images";

/** An address for a picture of the reader's own, once it is wanted. Null when it can't be read. */
export function usePicture(id: string, wanted = true): string | null | undefined {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!wanted) return;
    let stopped = false;
    let url: string | null = null;
    notebookImage(id).then(
      (file) => !stopped && setSrc((url = URL.createObjectURL(file))),
      () => !stopped && setSrc(null),
    );
    return () => {
      stopped = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, wanted]);
  return src;
}
