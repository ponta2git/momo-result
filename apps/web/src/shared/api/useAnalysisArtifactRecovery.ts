import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { isAnalysisArtifactExpired } from "@/shared/api/problemDetails";

/** Rechecks publication and retries once. Reports recovery from the first expired render. */
export function useAnalysisArtifactRecovery({
  artifactId,
  error,
  resourceId,
  refreshResource,
  refreshPublication,
}: {
  artifactId: string | undefined;
  error: unknown;
  /** Full resource key, including the publication and selection. */
  resourceId: string;
  refreshResource: () => Promise<void>;
  refreshPublication: () => Promise<string | undefined>;
}) {
  const handledResources = useRef(new Set<string>());
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const recovering = Boolean(
    artifactId && error && !settled.has(resourceId) && isAnalysisArtifactExpired(error),
  );
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A refresh may settle after the selection changes. Consult the committed resource
  // before retrying, so an old publication read cannot restart another scope or an unmounted owner.
  const retryCurrentResource = useEffectEvent(
    (
      requestedResourceId: string,
      requestedArtifactId: string,
      publishedArtifactId: string | undefined,
    ) => {
      if (
        mounted.current &&
        requestedResourceId === resourceId &&
        publishedArtifactId === requestedArtifactId
      ) {
        return refreshResource();
      }
      return undefined;
    },
  );

  useEffect(() => {
    if (!artifactId || !recovering || handledResources.current.has(resourceId)) return;
    handledResources.current.add(resourceId);
    // The read adapter shares an in-flight publication check across expired resources.
    void refreshPublication()
      .then((publishedArtifactId) =>
        retryCurrentResource(resourceId, artifactId, publishedArtifactId),
      )
      .catch(() => {
        // The read adapter retains the error for the consumer's explicit retry.
      })
      .finally(() => {
        // Hidden trees retain state but disconnect layout effects. Only the retry needs a live owner.
        setSettled((previous) => new Set(previous).add(resourceId));
      });
  }, [artifactId, recovering, refreshPublication, resourceId]);
  return recovering;
}
