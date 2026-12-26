import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";

import type { OcrSubmissionPlan } from "@/features/ocrCapture/ocrSubmissionPlan";
import {
  createOcrSubmissionState,
  runOcrSubmissionWorkflow,
} from "@/features/ocrCapture/ocrSubmissionWorkflow";
import type {
  OcrSubmissionState,
  OcrSubmissionResult,
  OcrSubmissionWorkflowParams,
} from "@/features/ocrCapture/ocrSubmissionWorkflow";
import { invalidateAfterOcrSubmissionStarted } from "@/shared/api/cacheInvalidation";
import { createMatchDraft } from "@/shared/api/matchDrafts";
import { createOcrJob, getOcrJob, uploadImage } from "@/shared/api/ocrJobs";
import { putOcrSubmission } from "@/shared/api/ocrSubmissions";
import { principalRequestSignal } from "@/shared/api/principalRequestScope";
import { ocrJobKeys } from "@/shared/api/queryKeys";

export type OcrSubmitOptions = Pick<OcrSubmissionWorkflowParams, "onProgress" | "onSlotReceipt"> & {
  plan: OcrSubmissionPlan;
  restart?: boolean;
};

export type OcrSubmission = {
  isSubmitting: boolean;
  submit: (params: OcrSubmitOptions) => Promise<OcrSubmissionResult | undefined>;
};

/** One mutation owns the entire draft/upload/job workflow, including cache reconciliation. */
export function useOcrSubmission(): OcrSubmission {
  const queryClient = useQueryClient();
  const checkpoints = useRef(new WeakMap<OcrSubmissionPlan, OcrSubmissionState>());
  // Keep files and callbacks out of the longer-lived mutation cache.
  const inFlightRef = useRef<OcrSubmitOptions | undefined>(undefined);
  const submissionSignal = useRef<AbortSignal | undefined>(undefined);
  useLayoutEffect(() => {
    const controller = new AbortController();
    submissionSignal.current = AbortSignal.any([
      controller.signal,
      principalRequestSignal(queryClient),
    ]);
    return () => controller.abort();
  }, [queryClient]);
  const { isPending, mutateAsync } = useMutation({
    mutationFn: () => {
      if (!inFlightRef.current) throw new Error("Missing OCR submission");
      const { plan, restart, ...params } = inFlightRef.current;
      const signal = submissionSignal.current;
      let state = checkpoints.current.get(plan) ?? createOcrSubmissionState();
      if (restart && state.retryKinds?.length && state.draft) {
        state = {
          ...createOcrSubmissionState(),
          draftKey: state.draftKey,
          draft: state.draft,
          targetKinds: state.retryKinds,
        };
      }
      checkpoints.current.set(plan, state);
      return runOcrSubmissionWorkflow({
        ...plan,
        ...params,
        state,
        signal,
        createDraft: createMatchDraft,
        uploadImage,
        createJob: createOcrJob,
        getJob: async (id, screenType) => {
          const job = await getOcrJob(id, signal ? { signal } : {});
          signal?.throwIfAborted();
          if (job.jobId !== id || job.requestedScreenType !== screenType)
            throw new Error("Unexpected OCR job");
          queryClient.setQueryData(ocrJobKeys.detail(id), job);
          return job;
        },
        putSubmission: putOcrSubmission,
      });
    },
    onSuccess: async (result) => {
      if (
        result.status === "started" ||
        result.status === "partial_started" ||
        result.status === "submission_closed" ||
        result.status === "draft_create_failed" ||
        result.status === "submission_failed"
      ) {
        await invalidateAfterOcrSubmissionStarted(queryClient).catch(() => undefined);
      }
    },
  });

  const submit = useCallback(
    (params: OcrSubmitOptions) => {
      // Guard synchronous repeat clicks before the pending render commits.
      if (inFlightRef.current) return Promise.resolve(undefined);
      inFlightRef.current = params;
      return mutateAsync().finally(() => {
        inFlightRef.current = undefined;
      });
    },
    [mutateAsync],
  );
  return { isSubmitting: isPending, submit };
}
