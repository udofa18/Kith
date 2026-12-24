import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const INTERACTIVE_SELECTOR = 'button, a, video, audio, input, textarea, select';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface Point {
  x: number;
  y: number;
}

interface Pan {
  x: number;
  y: number;
}

interface Gesture {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastT: number;
  velocity: number;
  axis: 'x' | 'y' | null;
  moved: boolean;
  pointerType: string;
  mode: 'swipe' | 'pan';
  index: number;
  count: number;
  width: number;
}

interface Pinch {
  dist: number;
  midX: number;
  midY: number;
  scale: number;
  pan: Pan;
}

export interface ImagePreviewGestureOptions {
  /** Number of images that can be swiped between at 1x zoom. */
  imageCount: number;
  /** Index of the image currently shown. */
  imageIndex: number;
  onNavigate: (nextIndex: number) => void;
  /** Changing this key (new image, or closing the viewer) resets zoom, pan and drag state. */
  resetKey: string | null;
}

/**
 * Gestures for the full-screen image preview.
 *
 * - At 1x: swipe or click-drag horizontally to move between the post's images.
 * - Pinch, mouse wheel, +/- buttons or double-click/double-tap to zoom (1x–4x).
 * - While zoomed: swipe, click-drag, two-finger trackpad pan or wheel pan moves around the image.
 *
 * Pointer Events cover touch, pen and mouse. The zoomed image is kept inside its bounds so it
 * can never be dragged completely out of view.
 */
export function useImagePreviewGestures({
  imageCount,
  imageIndex,
  onNavigate,
  resetKey,
}: ImagePreviewGestureOptions) {
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 });
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);

  const scaleRef = useRef(1);
  const panRef = useRef<Pan>({ x: 0, y: 0 });
  const elementRef = useRef<HTMLDivElement | null>(null);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const attachElement = useCallback((node: HTMLDivElement | null) => {
    elementRef.current = node;
    setElement(node);
  }, []);

  const pointersRef = useRef<Map<number, Point>>(new Map());
  const gestureRef = useRef<Gesture | null>(null);
  const pinchRef = useRef<Pinch | null>(null);
  const multiTouchRef = useRef(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const clickTimerRef = useRef<number | null>(null);

  const swallowClickSoon = useCallback(() => {
    suppressClickRef.current = true;
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    // The synthetic click fires right after pointerup; clear the flag if none arrives.
    clickTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      clickTimerRef.current = null;
    }, 0);
  }, []);

  useEffect(
    () => () => {
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    },
    [],
  );

  /** Keep the zoomed image covering the viewport instead of letting it disappear off-screen. */
  const clampPan = useCallback((next: Pan, nextScale: number): Pan => {
    if (nextScale <= 1.001) return { x: 0, y: 0 };
    const el = elementRef.current;
    const width = el?.offsetWidth ?? 0;
    const height = el?.offsetHeight ?? 0;
    if (!width || !height || typeof window === 'undefined') return next;
    const maxX = Math.max(0, (width * nextScale - window.innerWidth) / 2);
    const maxY = Math.max(0, (height * nextScale - window.innerHeight) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, next.x)),
      y: Math.max(-maxY, Math.min(maxY, next.y)),
    };
  }, []);

  const zoomTo = useCallback(
    (nextScale: number, focalX?: number, focalY?: number) => {
      const oldScale = scaleRef.current;
      const oldPan = panRef.current;
      let target = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
      if (target <= 1.001) target = 1;

      const ratio = target / oldScale;
      let nextPan: Pan;
      if (focalX !== undefined && focalY !== undefined && typeof window !== 'undefined') {
        // Keep the point under the cursor/finger anchored while the scale changes.
        const cx = focalX - window.innerWidth / 2;
        const cy = focalY - window.innerHeight / 2;
        nextPan = {
          x: cx - (cx - oldPan.x) * ratio,
          y: cy - (cy - oldPan.y) * ratio,
        };
      } else {
        nextPan = { x: oldPan.x * ratio, y: oldPan.y * ratio };
      }
      nextPan = clampPan(nextPan, target);

      scaleRef.current = target;
      panRef.current = nextPan;
      setScale(target);
      setPan(nextPan);
    },
    [clampPan],
  );

  const toggleZoom = useCallback(
    (focalX?: number, focalY?: number) => {
      if (scaleRef.current > 1.01) zoomTo(1);
      else zoomTo(2.5, focalX, focalY);
    },
    [zoomTo],
  );

  const zoomIn = useCallback(() => zoomTo(scaleRef.current * 1.5), [zoomTo]);
  const zoomOut = useCallback(() => zoomTo(scaleRef.current / 1.5), [zoomTo]);
  const resetZoom = useCallback(() => zoomTo(1), [zoomTo]);

  // A new image (or closing the preview) starts fresh at 1x with no drag offset.
  useIsomorphicLayoutEffect(() => {
    pointersRef.current.clear();
    gestureRef.current = null;
    pinchRef.current = null;
    multiTouchRef.current = false;
    lastTapRef.current = null;
    suppressClickRef.current = false;
    scaleRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    setScale(1);
    setPan({ x: 0, y: 0 });
    setDragging(false);
    setDragX(0);
  }, [resetKey]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.closest?.(INTERACTIVE_SELECTOR)) return;

      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      suppressClickRef.current = false;
      const currentTarget = event.currentTarget;
      try {
        currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers may not support capture; gestures inside the element still work.
      }

      if (pointersRef.current.size >= 2) {
        // A second finger cancels any swipe/pan in progress and starts a pinch.
        gestureRef.current = null;
        multiTouchRef.current = true;
        suppressClickRef.current = true;
        setDragX(0);
        setDragging(true);
        const [a, b] = Array.from(pointersRef.current.values());
        pinchRef.current = {
          dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
          midX: (a.x + b.x) / 2,
          midY: (a.y + b.y) / 2,
          scale: scaleRef.current,
          pan: panRef.current,
        };
        return;
      }

      gestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        lastT: performance.now(),
        velocity: 0,
        axis: null,
        moved: false,
        pointerType: event.pointerType,
        mode: scaleRef.current > 1.01 ? 'pan' : 'swipe',
        index: imageIndex,
        count: imageCount,
        width: currentTarget.getBoundingClientRect().width || window.innerWidth || 1,
      };
    },
    [imageCount, imageIndex],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (pointersRef.current.has(event.pointerId)) {
        pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }

      // Two-finger pinch zoom, with simultaneous two-finger panning.
      if (pointersRef.current.size >= 2 && pinchRef.current) {
        const [a, b] = Array.from(pointersRef.current.values());
        const pinch = pinchRef.current;
        const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        let nextScale = pinch.scale * (dist / pinch.dist);
        nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
        if (nextScale <= 1.001) nextScale = 1;

        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const ratio = nextScale / pinch.scale;
        const oldMid = { x: pinch.midX - vw / 2, y: pinch.midY - vh / 2 };
        const newMid = { x: midX - vw / 2, y: midY - vh / 2 };
        const candidate = {
          x: newMid.x - (oldMid.x - pinch.pan.x) * ratio,
          y: newMid.y - (oldMid.y - pinch.pan.y) * ratio,
        };
        const nextPan = clampPan(candidate, nextScale);

        scaleRef.current = nextScale;
        panRef.current = nextPan;
        setScale(nextScale);
        setPan(nextPan);
        pinchRef.current = { dist, midX, midY, scale: nextScale, pan: nextPan };
        return;
      }

      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      // Zoomed in: a single pointer drags the image around within its bounds.
      if (gesture.mode === 'pan' || scaleRef.current > 1.01) {
        const dx = event.clientX - gesture.lastX;
        const dy = event.clientY - gesture.lastY;
        if (dx === 0 && dy === 0) return;
        gesture.lastX = event.clientX;
        gesture.lastY = event.clientY;
        if (!gesture.moved && Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 3) {
          gesture.moved = true;
          setDragging(true);
        }
        const nextPan = clampPan(
          { x: panRef.current.x + dx, y: panRef.current.y + dy },
          scaleRef.current,
        );
        panRef.current = nextPan;
        setPan(nextPan);
        return;
      }

      // 1x: horizontal drag swipes to the previous/next image.
      if (gesture.count < 2) return;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (!gesture.axis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (Math.abs(dy) > Math.abs(dx)) {
          gesture.axis = 'y';
          return;
        }
        gesture.axis = 'x';
        gesture.moved = true;
        setDragging(true);
      }
      if (gesture.axis !== 'x') return;

      const now = performance.now();
      const dt = Math.max(1, now - gesture.lastT);
      gesture.velocity = (event.clientX - gesture.lastX) / dt;
      gesture.lastX = event.clientX;
      gesture.lastY = event.clientY;
      gesture.lastT = now;

      let offset = dx;
      const pastStart = gesture.index <= 0 && offset > 0;
      const pastEnd = gesture.index >= gesture.count - 1 && offset < 0;
      if (pastStart || pastEnd) offset *= 0.35;
      setDragX(offset);
    },
    [clampPan],
  );

  const finish = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      pointersRef.current.delete(event.pointerId);
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Capture may already be gone.
      }

      // Ignore leftover fingers after a pinch until every pointer has lifted.
      if (multiTouchRef.current) {
        if (pointersRef.current.size === 0) {
          multiTouchRef.current = false;
          pinchRef.current = null;
          gestureRef.current = null;
          setDragging(false);
          setDragX(0);
        }
        return;
      }

      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gestureRef.current = null;
      setDragging(false);
      setDragX(0);
      if (cancelled) return;

      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      const distance = Math.hypot(dx, dy);

      if (gesture.mode === 'swipe' && gesture.count >= 2) {
        const threshold = Math.min(140, Math.max(44, gesture.width * 0.16));
        const flung = Math.abs(gesture.velocity) >= 0.45 && Math.abs(dx) >= 24;
        let next = gesture.index;
        if ((dx <= -threshold || (flung && gesture.velocity < 0)) && gesture.index < gesture.count - 1) {
          next = gesture.index + 1;
        } else if ((dx >= threshold || (flung && gesture.velocity > 0)) && gesture.index > 0) {
          next = gesture.index - 1;
        }
        if (next !== gesture.index) onNavigate(next);
      }

      if (gesture.moved || distance > 8) {
        // A drag is not a click.
        swallowClickSoon();
        lastTapRef.current = null;
        return;
      }

      // Touch has no dblclick event on all browsers; detect a double-tap ourselves.
      if (gesture.pointerType === 'touch') {
        const now = performance.now();
        const last = lastTapRef.current;
        if (last && now - last.time <= 320 && Math.hypot(event.clientX - last.x, event.clientY - last.y) <= 32) {
          lastTapRef.current = null;
          swallowClickSoon();
          toggleZoom(event.clientX, event.clientY);
        } else {
          lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
        }
      }
    },
    [onNavigate, swallowClickSoon, toggleZoom],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => finish(event, false),
    [finish],
  );
  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => finish(event, true),
    [finish],
  );
  const onLostPointerCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.delete(event.pointerId);
    if (multiTouchRef.current) {
      if (pointersRef.current.size === 0) {
        multiTouchRef.current = false;
        pinchRef.current = null;
      }
      return;
    }
    if (gestureRef.current?.pointerId === event.pointerId) {
      gestureRef.current = null;
      setDragging(false);
      setDragX(0);
    }
  }, []);

  const onClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const onDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      toggleZoom(event.clientX, event.clientY);
    },
    [toggleZoom],
  );

  // Wheel zoom; at 1x a horizontal trackpad swipe still moves between images.
  useEffect(() => {
    if (!element) return;

    let accumulated = 0;
    let lastNavigated = 0;
    let resetTimer: number | null = null;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const absX = Math.abs(event.deltaX);
      const absY = Math.abs(event.deltaY);
      const zoomed = scaleRef.current > 1.01;

      if (!zoomed && absX >= 4 && absX > absY * 1.2) {
        if (imageCount < 2) return;
        const now = performance.now();
        if (now - lastNavigated < 320) return;
        accumulated += event.deltaX;
        if (resetTimer !== null) window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          accumulated = 0;
          resetTimer = null;
        }, 140);
        if (Math.abs(accumulated) < 40) return;

        const direction = accumulated > 0 ? 1 : -1;
        accumulated = 0;
        lastNavigated = now;
        const next = Math.max(0, Math.min(imageCount - 1, imageIndex + direction));
        if (next !== imageIndex) onNavigate(next);
        return;
      }

      if (zoomed && absX > absY && absX > 1) {
        // Two-finger horizontal trackpad pan while zoomed.
        const nextPan = clampPan(
          { x: panRef.current.x - event.deltaX, y: panRef.current.y },
          scaleRef.current,
        );
        panRef.current = nextPan;
        setPan(nextPan);
        return;
      }

      if (absY < 0.5) return;
      const factor = Math.exp(-event.deltaY * 0.0015);
      zoomTo(scaleRef.current * factor, event.clientX, event.clientY);
    };

    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      if (resetTimer !== null) window.clearTimeout(resetTimer);
    };
  }, [element, imageCount, imageIndex, onNavigate, clampPan, zoomTo]);

  return {
    scale,
    pan,
    dragX,
    dragging,
    zoomed: scale > 1.01,
    elementRef: attachElement,
    zoomIn,
    zoomOut,
    resetZoom,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
      onClickCapture,
      onDoubleClick,
    },
  };
}
