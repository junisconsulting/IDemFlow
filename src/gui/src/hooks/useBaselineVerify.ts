import { useCallback, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { verifyPosture } from "@/lib/baselines/verifyPosture";
import type {
  BaselineCategory,
  BaselinePosture,
  BaselineVerifyResult,
} from "@/types/baselines";

/**
 * Verify a posture against the active tenant — the React-state wrapper
 * around `verifyPosture` (src/lib/baselines/verifyPosture.ts), exposing
 * an `isVerifying` flag for UI spinners.
 */
export function useBaselineVerify() {
  const graphFetch = useGraphFetch();
  const [isVerifying, setIsVerifying] = useState(false);

  const verify = useCallback(
    async (
      category: BaselineCategory,
      posture: BaselinePosture,
    ): Promise<BaselineVerifyResult> => {
      setIsVerifying(true);
      try {
        return await verifyPosture(graphFetch, category, posture);
      } finally {
        setIsVerifying(false);
      }
    },
    [graphFetch],
  );

  return { verify, isVerifying };
}
