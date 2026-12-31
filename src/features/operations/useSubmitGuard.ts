import { useCallback, useEffect, useRef, useState } from 'react';

/** Prevents a second activation while React is committing the first action. */
export function useSubmitGuard() {
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const run = useCallback((action: () => void) => {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    try {
      action();
    } finally {
      timer.current = window.setTimeout(() => {
        locked.current = false;
        setPending(false);
        timer.current = null;
      }, 400);
    }
  }, []);

  return { pending, run };
}
