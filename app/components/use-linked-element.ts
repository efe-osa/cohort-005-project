import { useEffect } from "react";
import { useLocation } from "react-router";

/**
 * Scrolls to the element a link asked for, and briefly highlights it. Give the
 * element's id, or null if the link asked for nothing.
 */
export function useLinkedElement(elementId: string | null) {
  // Changes on every navigation, so following the same link again works too.
  const { key } = useLocation();

  useEffect(() => {
    if (elementId === null) return;

    const element = document.getElementById(elementId);
    if (!element) return;

    element.scrollIntoView({ block: "start" });
    const highlight = element.animate(
      [
        { backgroundColor: "var(--linked-element)" },
        { backgroundColor: "var(--linked-element)", offset: 0.6 },
        { backgroundColor: "transparent" },
      ],
      { duration: 2500 }
    );
    return () => highlight.cancel();
  }, [elementId, key]);
}
