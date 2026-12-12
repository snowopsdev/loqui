import { useState } from "react";

/** When the current recording began, held for as long as it stays active. */
export function useRecordingStartedAt(active: boolean): number | null {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  if (active && startedAt === null) setStartedAt(Date.now());
  if (!active && startedAt !== null) setStartedAt(null);
  return startedAt;
}
