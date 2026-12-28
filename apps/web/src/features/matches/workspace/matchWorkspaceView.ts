import { confirmedDraftDestination } from "@/features/matches/confirmedDraftNavigation";
import type { MatchFormValues, WorkspaceMode } from "@/features/matches/workspace/matchFormTypes";
import { toMatchWorkspaceOperationErrorView } from "@/features/matches/workspace/matchWorkspaceOperationError";
import type { MatchWorkspaceOperationError } from "@/features/matches/workspace/matchWorkspaceOperationError";
import type { MatchWorkspaceSubmitView } from "@/features/matches/workspace/matchWorkspacePanelViews";
import { toSourceImageDescriptor } from "@/features/matches/workspace/sourceImages/sourceImageTypes";
import type { HeldEventResponse } from "@/shared/api/heldEvents";
import type {
  GameTitleResponse,
  MapMasterResponse,
  SeasonMasterResponse,
} from "@/shared/api/masters";
import type {
  MatchDraftDetailResponse,
  MatchDraftSourceImageResponse,
} from "@/shared/api/matchDrafts";
import type { MatchDetailResponse } from "@/shared/api/matches";
import { isCancelableDraftStatus } from "@/shared/domain/draftStatus";
import { parseLayoutFamily } from "@/shared/domain/ocr";
import { recordExitHref } from "@/shared/navigation/matchLinks";
import { matchDetailHref } from "@/shared/navigation/publicIdentifiers";

const noGameTitles: GameTitleResponse[] = [];
const noHeldEvents: HeldEventResponse[] = [];
const noMaps: MapMasterResponse[] = [];
const noSeasons: SeasonMasterResponse[] = [];

export function buildMatchWorkspaceView({
  draftDetail,
  gameTitleItems,
  heldEventItems,
  mapItems,
  matchDetail,
  matchId,
  mode,
  reviewStatus,
  seasonItems,
  sourceImages,
  useSampleDrafts,
  values,
}: {
  draftDetail: MatchDraftDetailResponse | undefined;
  gameTitleItems: GameTitleResponse[] | undefined;
  heldEventItems: HeldEventResponse[] | undefined;
  mapItems: MapMasterResponse[] | undefined;
  matchDetail?: MatchDetailResponse | undefined;
  matchId: string | undefined;
  mode: WorkspaceMode;
  reviewStatus: string | undefined;
  seasonItems: SeasonMasterResponse[] | undefined;
  sourceImages: MatchDraftSourceImageResponse[] | undefined;
  useSampleDrafts: boolean;
  values: Pick<
    MatchFormValues,
    "gameTitleId" | "heldEventId" | "mapMasterId" | "seasonMasterId" | "matchDraftId"
  >;
}) {
  const heldEvents = heldEventItems ?? noHeldEvents;
  const gameTitles = gameTitleItems ?? noGameTitles;
  const maps = mapItems ?? noMaps;
  const seasons = seasonItems ?? noSeasons;
  const matchDraftIdForImages = values.matchDraftId;
  const confirmedDraftLoaded =
    mode !== "edit" && !useSampleDrafts && Boolean(confirmedDraftDestination(draftDetail));
  const selectedHeldEvent = heldEvents.find((event) => event.id === values.heldEventId);
  const selectedGameTitle = gameTitles.find((item) => item.id === values.gameTitleId);
  const { gameTitleId, mapMasterId, seasonMasterId } = values;
  // Any player who can confirm the matching OCR draft can reserve. Manual entry,
  // samples, and a changed title must never offer the paid operation.
  const insightScope =
    mode === "review" &&
    !useSampleDrafts &&
    !confirmedDraftLoaded &&
    draftDetail &&
    draftDetail.matchDraftId === values.matchDraftId &&
    draftDetail.gameTitleId === gameTitleId &&
    parseLayoutFamily(selectedGameTitle?.layoutFamily) === "momotetsu_2" &&
    (draftDetail.layoutFamily === undefined ||
      parseLayoutFamily(draftDetail.layoutFamily) === "momotetsu_2") &&
    (draftDetail.totalAssetsDraftId ||
      draftDetail.revenueDraftId ||
      draftDetail.incidentLogDraftId) &&
    gameTitleId &&
    mapMasterId &&
    seasonMasterId
      ? { gameTitleId, mapMasterId, seasonMasterId }
      : undefined;

  return {
    exitHref:
      mode === "edit" && matchId
        ? matchDetailHref(matchId, matchDetail?.publicId)
        : recordExitHref(values.heldEventId, selectedHeldEvent?.publicId),
    canCancelDraft:
      mode !== "edit" &&
      !useSampleDrafts &&
      Boolean(draftDetail) &&
      Boolean(values.matchDraftId) &&
      isCancelableDraftStatus(reviewStatus),
    confirmedDraftLoaded,
    gameTitleItems: gameTitles,
    hasSourceImagePanel: mode !== "edit" && Boolean(matchDraftIdForImages),
    heldEvents,
    mapItems: maps,
    matchDraftIdForImages,
    matchPublicId: matchDetail?.publicId,
    seasonItems: seasons,
    sourceImages: matchDraftIdForImages
      ? (sourceImages ?? []).flatMap((item) => {
          const descriptor = toSourceImageDescriptor(matchDraftIdForImages, item);
          return descriptor ? [descriptor] : [];
        })
      : [],
    insightScope,
    selectedGameTitle,
    selectedHeldEvent,
    selectedMap: maps.find((item) => item.id === values.mapMasterId),
    selectedSeason: seasons.find((item) => item.id === values.seasonMasterId),
  };
}

export function isMatchWorkspaceLoading(input: {
  confirmedDraftLoaded: boolean;
  waitingForData: boolean;
  reviewBlocked: boolean;
  initializationFailed: boolean;
}) {
  return (
    input.confirmedDraftLoaded ||
    (input.waitingForData && !input.reviewBlocked && !input.initializationFailed)
  );
}

export function buildMatchWorkspaceSubmitView(input: {
  mode: WorkspaceMode;
  busy: boolean;
  createEventPending: boolean;
  workspaceLoading: boolean;
  confirmOpen: boolean;
  cancelDraftConfirmOpen: boolean;
  operationError: MatchWorkspaceOperationError | null;
  validationMessage: string;
}): Omit<MatchWorkspaceSubmitView, "action"> & {
  label: MatchWorkspaceSubmitView["action"]["label"];
} {
  const validationError = input.validationMessage
    ? {
        detail: input.validationMessage,
        nextStep:
          "入力内容は保存・確定されていません。表示された項目を修正して、もう一度実行してください。",
        title: "入力内容を確認してください",
      }
    : null;
  const operationError = input.operationError
    ? toMatchWorkspaceOperationErrorView(input.operationError)
    : null;
  return {
    label: input.mode === "edit" ? "保存" : "確定前の確認へ進む",
    availability: {
      disabled: input.workspaceLoading || input.busy || input.createEventPending,
      pending: input.busy && !input.confirmOpen && !input.cancelDraftConfirmOpen,
    },
    feedback: {
      error:
        input.operationError?.kind === "cancelDraft"
          ? validationError
          : (operationError ?? validationError),
      // A standing prompt for the next input would repeat the error shown after an attempt.
      message: input.createEventPending
        ? "開催の作成が完了すると、入力内容を保存・確定できます。"
        : undefined,
    },
  };
}
