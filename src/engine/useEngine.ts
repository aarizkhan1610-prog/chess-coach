import { useCallback, useEffect, useState } from 'react';
import { getEngine, type EngineStatus } from './uci';
import type { PositionAnalysis } from '../types';

export function useEngineStatus(): { status: EngineStatus; error: string | null; boot: () => void } {
  const engine = getEngine();
  const [status, setStatus] = useState<EngineStatus>(engine.status);
  const [error, setError] = useState<string | null>(engine.lastError);

  useEffect(() => {
    engine.onStatus = (s) => {
      setStatus(s);
      setError(engine.lastError);
    };
    return () => {
      engine.onStatus = null;
    };
  }, [engine]);

  const boot = useCallback(() => {
    engine.boot().catch(() => setError(engine.lastError));
  }, [engine]);

  return { status, error, boot };
}

/** One-off evaluation, used by the puzzle trainer to accept good alternatives. */
export function useQuickEval() {
  const engine = getEngine();
  return useCallback(
    async (fen: string, depth = 12): Promise<PositionAnalysis | null> => {
      try {
        return await engine.analyse(fen, { depth, multipv: 1 });
      } catch {
        return null;
      }
    },
    [engine],
  );
}
