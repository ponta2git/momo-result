import { useState } from "react";
import type { ComponentProps } from "react";

import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { Disclosure } from "@/shared/ui/data/Collapsible";

type Props = Omit<ComponentProps<typeof Disclosure>, "open" | "defaultOpen" | "onOpenChange"> & {
  detailId: string;
};

export function ReviewDisclosure({ detailId, ...props }: Props) {
  const navigation = useSeriesAnalysisNavigation();
  // The surrounding reading is keyed by player and publication. Restore its
  // saved value on mount, then let the disclosure own this visit's toggles.
  const [initiallyOpen] = useState(() => navigation?.isReviewExpanded(detailId) ?? false);

  return (
    <Disclosure
      {...props}
      defaultOpen={initiallyOpen}
      onOpenChange={(open) => navigation?.rememberReviewExpanded(detailId, open)}
    />
  );
}
