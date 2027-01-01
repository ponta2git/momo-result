import { createContext, use, useMemo, useState } from "react";
import type { ReactNode } from "react";

type ChartInspection = Readonly<{
  h: number | null;
  keyboardH: number | null;
  set: (h: number | null) => void;
  setKeyboardH: (h: number | null) => void;
}>;
const ChartInspectionContext = createContext<ChartInspection | null>(null);

function usePosition(range: number): ChartInspection {
  const [h, set] = useState<number | null>(null);
  // Tab passes other controls between the charts. Hide the readout but keep the selected game.
  const [keyboardH, setKeyboardH] = useState<number | null>(null);
  return useMemo(
    () => ({
      h: h === null ? null : Math.min(h, range),
      keyboardH: keyboardH === null ? null : Math.min(keyboardH, range),
      set,
      setKeyboardH,
    }),
    [h, keyboardH, range],
  );
}

/**
 * One read-out position shared by graphs on the same horizontal axis. It lives apart from the
 * assumptions: reading a graph never changes them, and moving the pointer re-renders only the
 * graphs. A shorter range clamps the position.
 */
export function ChartInspectionProvider({
  range,
  children,
}: {
  range: number;
  children: ReactNode;
}) {
  const value = usePosition(range);
  return <ChartInspectionContext value={value}>{children}</ChartInspectionContext>;
}

/** The shared position, or a local one for a graph rendered on its own. */
export function useChartInspection(): ChartInspection {
  const shared = use(ChartInspectionContext);
  const local = usePosition(Infinity);
  return shared ?? local;
}
