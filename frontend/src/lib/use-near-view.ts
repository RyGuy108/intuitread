import { useEffect } from "react";

/** Calls back once the element is nearly in view: far down a long notebook, a picture can wait. */
export function useNearView(box: React.RefObject<HTMLElement | null>, onNear: () => void): void {
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        onNear();
      },
      { rootMargin: "600px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, onNear]);
}
