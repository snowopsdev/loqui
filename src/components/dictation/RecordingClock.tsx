import { useEffect, useState } from "react";
import { formatMmSs } from "../../utils/formatDuration";

/** Elapsed recording time. Owns its tick so only this leaf re-renders. */
export function RecordingClock({
  startedAt,
  className,
}: {
  startedAt: number | null;
  className?: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      // Land on each whole second of the recording, not of the wall clock.
      timer = setTimeout(tick, 1000 - ((current - startedAt) % 1000));
    };
    tick();
    return () => clearTimeout(timer);
  }, [startedAt]);
  if (startedAt === null) return null;
  return (
    <span className={className} role="timer" dir="ltr">
      {formatMmSs(Math.floor((now - startedAt) / 1000))}
    </span>
  );
}
