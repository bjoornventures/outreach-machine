import { useRef } from "react";
import type { MouseEvent } from "react";

/**
 * Backdrop dismiss that ONLY closes on a deliberate click on the backdrop —
 * not when a text-selection drag starts inside the modal and releases outside.
 * Closing requires both mousedown AND click to land on the backdrop itself.
 *
 * Spread the returned props on the backdrop element; keep the inner panel's
 * onClick={e => e.stopPropagation()}.
 */
export function useBackdropDismiss(onClose: () => void) {
  const downOnBackdrop = useRef(false);
  return {
    onMouseDown: (e: MouseEvent) => { downOnBackdrop.current = e.target === e.currentTarget; },
    onClick: (e: MouseEvent) => { if (e.target === e.currentTarget && downOnBackdrop.current) onClose(); },
  };
}
