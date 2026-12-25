import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';

const VIEWPORT_MARGIN = 8;

interface Point {
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"], [data-no-drag]';

function clamp(value: number, min: number, max: number) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Makes a fixed-position floating window draggable with a mouse, pen or touch.
 * The window stays inside the viewport so it can never be dragged off-screen.
 * Starting a drag on an interactive control (button, link, etc.) is ignored so
 * the controls keep working.
 */
export function useDraggableWindow<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const dragRef = useRef<DragState | null>(null);
  const [position, setPosition] = useState<Point | null>(null);
  const [dragging, setDragging] = useState(false);

  const clampPosition = useCallback((x: number, y: number): Point => {
    const el = ref.current;
    if (!el) return { x, y };
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    return {
      x: clamp(x, VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
      y: clamp(y, VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN),
    };
  }, []);

  // Keep the window on-screen if the browser window shrinks or rotates.
  const positioned = position !== null;
  useEffect(() => {
    if (!positioned) return;
    const reclamp = () => setPosition(prev => (prev ? clampPosition(prev.x, prev.y) : prev));
    window.addEventListener('resize', reclamp);
    window.addEventListener('orientationchange', reclamp);
    return () => {
      window.removeEventListener('resize', reclamp);
      window.removeEventListener('orientationchange', reclamp);
    };
  }, [positioned, clampPosition]);

  const onPointerDown = useCallback((event: ReactPointerEvent<T>) => {
    const el = ref.current;
    if (!el) return;
    // Only primary button / touch contact.
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) return;

    const rect = el.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left,
      originY: rect.top,
    };
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail if the pointer is already gone; drag still works via bubbling.
    }
    setPosition({ x: rect.left, y: rect.top });
    setDragging(true);
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<T>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const next = clampPosition(
      drag.originX + (event.clientX - drag.startX),
      drag.originY + (event.clientY - drag.startY),
    );
    setPosition(next);
  }, [clampPosition]);

  const endDrag = useCallback((event: ReactPointerEvent<T>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      ref.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if capture was already released.
    }
  }, []);

  const style: CSSProperties = position
    ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto', touchAction: 'none' }
    : { touchAction: 'none' };

  return {
    ref,
    dragging,
    style,
    dragProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
    },
  };
}
