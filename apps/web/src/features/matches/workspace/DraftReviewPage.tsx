import { useParams } from "react-router";

import { MatchWorkspacePage } from "@/features/matches/workspace/MatchWorkspacePage";

export function DraftReviewPage() {
  const { matchSessionId = "" } = useParams<{ matchSessionId: string }>();

  return (
    <MatchWorkspacePage
      matchDraftId={matchSessionId}
      matchSessionId={matchSessionId}
      mode="review"
    />
  );
}
