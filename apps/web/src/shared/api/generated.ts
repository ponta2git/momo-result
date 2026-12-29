export interface paths {
    "/healthz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getHealthz"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/healthz/details": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getHealthzDetails"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/login": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Start Discord OAuth login. */
        get: operations["getApiAuthLogin"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Complete Discord OAuth login. */
        get: operations["getApiAuthCallback"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/logout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAuthLogout"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAuthMe"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/uploads/images": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiUploadsImages"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/ocr-jobs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiOcr-jobs"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/ocr-submissions/{submissionId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiOcr-submissionsSubmissionid"];
        put: operations["putApiOcr-submissionsSubmissionid"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/ocr-jobs/{jobId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiOcr-jobsJobid"];
        put?: never;
        post?: never;
        delete: operations["deleteApiOcr-jobsJobid"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/ocr-drafts/{draftId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiOcr-draftsDraftid"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/ocr-drafts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiOcr-drafts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/exports/matches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiExportsMatches"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/held-events/lookup/latest": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiHeld-eventsLookupLatest"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/held-events/{heldEventId}/record-context": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiHeld-eventsHeldeventidRecord-context"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/held-events": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiHeld-events"];
        put?: never;
        post: operations["postApiHeld-events"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/held-events/{heldEventId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiHeld-eventsHeldeventid"];
        put?: never;
        post?: never;
        delete: operations["deleteApiHeld-eventsHeldeventid"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/held-events/{heldEventId}/draft-statuses": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiHeld-eventsHeldeventidDraft-statuses"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/public/held-events/{publicId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiPublicHeld-eventsPublicid"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/held-events/{heldEventId}/summary": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiHeld-eventsHeldeventidSummary"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/match-drafts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiMatch-drafts"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/match-drafts/{draftId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatch-draftsDraftid"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["patchApiMatch-draftsDraftid"];
        trace?: never;
    };
    "/api/match-drafts/{draftId}/review": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatch-draftsDraftidReview"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/match-drafts/{draftId}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiMatch-draftsDraftidCancel"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/match-drafts/{draftId}/source-images": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatch-draftsDraftidSource-images"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/match-drafts/{draftId}/source-images.zip": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatch-draftsDraftidSource-images.zip"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/match-drafts/{draftId}/source-images/{kind}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatch-draftsDraftidSource-imagesKind"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/matches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatches"];
        put?: never;
        post: operations["postApiMatches"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/matches/summary": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatchesSummary"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/matches/{matchId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatchesMatchid"];
        put: operations["putApiMatchesMatchid"];
        post?: never;
        delete: operations["deleteApiMatchesMatchid"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/public/matches/{publicId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiPublicMatchesPublicid"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/matches/{matchId}/identity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMatchesMatchidIdentity"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/matches/{matchId}/note": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putApiMatchesMatchidNote"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements/catalog": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAchievementsCatalog"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements/catalog/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putApiAchievementsCatalogOrder"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements/items": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAchievementsItems"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements/items/{achievementId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putApiAchievementsItemsAchievementid"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements/items/{achievementId}/retire": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAchievementsItemsAchievementidRetire"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements/claims/{claimId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putApiAchievementsClaimsClaimid"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/matches/{matchId}/achievements": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiMatchesMatchidAchievements"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/achievements": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAchievements"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v2/options": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV2Options"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v2/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV2Status"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v2/scope-status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV2Scope-status"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v5/aggregate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV5Aggregate"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v3/review": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV3Review"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v2/drilldown": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV2Drilldown"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v3/match-context": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV3Match-context"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v1/outlook-summary": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV1Outlook-summary"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v1/outlook-window": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV1Outlook-window"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v1/outlook-examples": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV1Outlook-examples"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/analytics/series-comparison/v2/insight-reservation": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAnalyticsSeries-comparisonV2Insight-reservation"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/insights": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisInsights"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/insights/requests": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAdminSeries-analysisInsightsRequests"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/insights/controls": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAdminSeries-analysisInsightsControls"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/insights/settlements": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisInsightsSettlements"];
        put?: never;
        post: operations["postApiAdminSeries-analysisInsightsSettlements"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/overview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisOverview"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/recalculations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAdminSeries-analysisRecalculations"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/recalculations/all": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAdminSeries-analysisRecalculationsAll"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/radar": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisRadar"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/radar/revisions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisRadarRevisions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/radar/revisions/{revisionId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisRadarRevisionsRevisionid"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/radar/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisRadarPreview"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/radar/operation": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminSeries-analysisRadarOperation"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/series-analysis/radar/operations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["postApiAdminSeries-analysisRadarOperations"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/game-titles": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiGame-titles"];
        put?: never;
        post: operations["postApiGame-titles"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/game-titles/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["deleteApiGame-titlesId"];
        options?: never;
        head?: never;
        patch: operations["patchApiGame-titlesId"];
        trace?: never;
    };
    "/api/map-masters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMap-masters"];
        put?: never;
        post: operations["postApiMap-masters"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/map-masters/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["deleteApiMap-mastersId"];
        options?: never;
        head?: never;
        patch: operations["patchApiMap-mastersId"];
        trace?: never;
    };
    "/api/season-masters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiSeason-masters"];
        put?: never;
        post: operations["postApiSeason-masters"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/season-masters/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["deleteApiSeason-mastersId"];
        options?: never;
        head?: never;
        patch: operations["patchApiSeason-mastersId"];
        trace?: never;
    };
    "/api/incident-masters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiIncident-masters"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/member-aliases": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiMember-aliases"];
        put?: never;
        post: operations["postApiMember-aliases"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/member-aliases/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["deleteApiMember-aliasesId"];
        options?: never;
        head?: never;
        patch: operations["patchApiMember-aliasesId"];
        trace?: never;
    };
    "/api/admin/login-accounts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminLogin-accounts"];
        put?: never;
        post: operations["postApiAdminLogin-accounts"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/admin/login-accounts/{accountId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["patchApiAdminLogin-accountsAccountid"];
        trace?: never;
    };
    "/api/admin/notification-settings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getApiAdminNotification-settings"];
        put: operations["putApiAdminNotification-settings"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** AchievementCatalogResponse */
        AchievementCatalogResponse: {
            gameTitleId: string;
            orderRevision: string;
            items?: components["schemas"]["AchievementItemResponse"][];
            claims?: components["schemas"]["AchievementClaimResponse"][];
            members?: components["schemas"]["AchievementMemberResponse"][];
            maps?: components["schemas"]["AchievementMapResponse"][];
        };
        /** AchievementClaimResponse */
        AchievementClaimResponse: {
            claimId: string;
            achievementId: string;
            memberId: string;
            sourceKind: string;
            state: string;
            matchId: string | null;
            achievedAt: string | null;
            generationId: string;
            version: string;
            updatedByDisplayName: string;
            updatedAt: string;
        };
        /** AchievementItemResponse */
        AchievementItemResponse: {
            achievementId: string;
            gameTitleId: string;
            name: string;
            notes: string;
            common: boolean;
            mapMasterIds?: string[];
            ruleKind: string;
            threshold: string | null;
            /** Format: int32 */
            stars: number;
            /** Format: int32 */
            sortOrder: number;
            appliesFrom: string | null;
            retiredAt: string | null;
            version: string;
        };
        /** AchievementMapResponse */
        AchievementMapResponse: {
            mapMasterId: string;
            displayName: string;
        };
        /** AchievementMemberResponse */
        AchievementMemberResponse: {
            memberId: string;
            displayName: string;
        };
        /** AchievementSavedResponse */
        AchievementSavedResponse: {
            saved: boolean;
        };
        /** AddMatchAchievementRequest */
        AddMatchAchievementRequest: {
            achievementId: string;
            memberId: string;
            expectedItemVersion: string;
            expectedClaimVersion?: string | null;
        };
        /** AddMatchAchievementsRequest */
        AddMatchAchievementsRequest: {
            expectedMatchVersion: string;
            achievements?: components["schemas"]["AddMatchAchievementRequest"][];
        };
        /** AdjacentHeldEventResponse */
        AdjacentHeldEventResponse: {
            id: string;
            heldAt: string;
            publicId?: string;
        };
        /** AdjacentMatchResponse */
        AdjacentMatchResponse: {
            matchId: string;
            heldEventId: string;
            playedAt: string;
            heldAt: string;
            /** Format: int32 */
            matchNoInEvent: number;
            publicId?: string;
            heldEventPublicId?: string;
        };
        /** AuthMeResponse */
        AuthMeResponse: {
            accountId: string;
            displayName: string;
            /** @enum {string} */
            role: "user" | "operator" | "admin";
            memberId?: string;
            csrfToken?: string;
        };
        /** CancelMatchDraftResponse */
        CancelMatchDraftResponse: {
            matchDraftId: string;
            status: string;
        };
        /** CancelOcrJobResponse */
        CancelOcrJobResponse: {
            jobId: string;
            status: string;
        };
        /** ConfirmMatchDraftIds */
        ConfirmMatchDraftIds: {
            totalAssets?: string;
            revenue?: string;
            incidentLog?: string;
        };
        /** ConfirmMatchRequest */
        ConfirmMatchRequest: {
            matchDraftId?: string;
            heldEventId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            gameTitleId: string;
            seasonMasterId: string;
            ownerMemberId: string;
            mapMasterId: string;
            playedAt: string;
            draftIds: components["schemas"]["ConfirmMatchDraftIds"];
            players?: components["schemas"]["PlayerResultRequest"][];
            noteBody?: string;
            achievements?: components["schemas"]["AddMatchAchievementRequest"][];
            reserveInsight?: boolean;
        };
        /** ConfirmMatchResponse */
        ConfirmMatchResponse: {
            matchId: string;
            heldEventId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            createdAt: string;
            /** @enum {string} */
            insightReservation?: "reserved" | "included" | "unavailable";
        };
        /** CorrectAchievementClaimRequest */
        CorrectAchievementClaimRequest: {
            expectedVersion: string;
            expectedItemVersion: string;
            state: string;
            matchId?: string | null;
            achievedAt?: string | null;
            expectedMatchVersion?: string | null;
        };
        /** CreateAchievementRequest */
        CreateAchievementRequest: {
            gameTitleId: string;
            name: string;
            notes: string;
            common: boolean;
            mapMasterIds?: string[];
            ruleKind: string;
            threshold?: string | null;
            /** Format: int32 */
            stars: number;
        };
        /** CreateGameTitleRequest */
        CreateGameTitleRequest: {
            id: string;
            name: string;
            layoutFamily: string;
        };
        /** CreateHeldEventRequest */
        CreateHeldEventRequest: {
            heldAt: string;
        };
        /** CreateLoginAccountRequest */
        CreateLoginAccountRequest: {
            discordUserId: string;
            displayName: string;
            playerMemberId?: string;
            loginEnabled: boolean;
            /** @enum {string} */
            role: "user" | "operator" | "admin";
        };
        /** CreateMapMasterRequest */
        CreateMapMasterRequest: {
            id: string;
            gameTitleId: string;
            name: string;
        };
        /** CreateMatchDraftRequest */
        CreateMatchDraftRequest: {
            heldEventId?: string;
            /** Format: int32 */
            matchNoInEvent?: number;
            gameTitleId?: string;
            layoutFamily?: string;
            seasonMasterId?: string;
            ownerMemberId?: string;
            mapMasterId?: string;
            playedAt?: string;
            status?: string;
        };
        /** CreateMemberAliasRequest */
        CreateMemberAliasRequest: {
            memberId: string;
            alias: string;
        };
        /** CreateOcrJobRequest */
        CreateOcrJobRequest: {
            imageId: string;
            /** @description Must be total_assets, revenue, or incident_log. The legacy auto value is not accepted. */
            requestedScreenType: string;
            /** @description Previously accepted OCR submission UUID. Reload older clients before submitting. */
            submissionId: string;
        };
        /** CreateOcrJobResponse */
        CreateOcrJobResponse: {
            jobId: string;
            draftId: string;
            status: string;
        };
        /** CreateSeasonMasterRequest */
        CreateSeasonMasterRequest: {
            id: string;
            gameTitleId: string;
            name: string;
        };
        /** DeleteHeldEventResponse */
        DeleteHeldEventResponse: {
            heldEventId: string;
            deleted: boolean;
        };
        /** DeleteMasterResponse */
        DeleteMasterResponse: {
            id: string;
            deleted: boolean;
        };
        /** DeleteMatchResponse */
        DeleteMatchResponse: {
            matchId: string;
            deleted: boolean;
        };
        /** GameTitleListResponse */
        GameTitleListResponse: {
            items?: components["schemas"]["GameTitleResponse"][];
        };
        /** GameTitleResponse */
        GameTitleResponse: {
            id: string;
            name: string;
            layoutFamily: string;
            /** Format: int32 */
            displayOrder: number;
            createdAt: string;
        };
        /** HealthDetailsResponse */
        HealthDetailsResponse: {
            status: string;
            database: string;
            ocrAdmission: string;
        };
        /** HealthResponse */
        HealthResponse: {
            status: string;
        };
        /** HeldEventDetailResponse */
        HeldEventDetailResponse: {
            id: string;
            heldAt: string;
            /** Format: int32 */
            matchCount: number;
            /** Format: int32 */
            draftCount: number;
            /** Format: int32 */
            nextMatchNo: number;
            matches?: components["schemas"]["HeldEventMatchResponse"][];
            drafts?: components["schemas"]["HeldEventDraftResponse"][];
            navigation: components["schemas"]["HeldEventNavigationResponse"];
            publicId?: string;
        };
        /** HeldEventDraftResponse */
        HeldEventDraftResponse: {
            matchDraftId: string;
            status: string;
            /** Format: int32 */
            matchNoInEvent?: number;
            gameTitleId?: string;
            seasonMasterId?: string;
            mapMasterId?: string;
            playedAt?: string;
            updatedAt: string;
            gameTitleName?: string;
            seasonName?: string;
            mapName?: string;
        };
        /** HeldEventDraftStatusResponse */
        HeldEventDraftStatusResponse: {
            matchDraftId: string;
            status: string;
        };
        /** HeldEventListItemResponse */
        HeldEventListItemResponse: {
            id: string;
            heldAt: string;
            /** Format: int32 */
            matchCount: number;
            /** Format: int32 */
            draftCount: number;
            /** Format: int32 */
            nextMatchNo: number;
            scopes?: components["schemas"]["HeldEventScopeResponse"][];
            publicId?: string;
            playerResults?: components["schemas"]["HeldEventListPlayerResultResponse"][];
            noteMatch?: components["schemas"]["HeldEventNoteMatchResponse"];
        };
        /** HeldEventListPlayerResultResponse */
        HeldEventListPlayerResultResponse: {
            memberId: string;
            /** Format: double */
            averageRank: number;
            rankCounts?: number[];
        };
        /** HeldEventListResponse */
        HeldEventListResponse: {
            items?: components["schemas"]["HeldEventListItemResponse"][];
            pagination: components["schemas"]["PaginationResponse"];
            /** Format: int32 */
            totalMatchCount: number;
            latestHeldEventId?: string;
        };
        /** HeldEventMatchResponse */
        HeldEventMatchResponse: {
            matchId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            gameTitleId: string;
            seasonMasterId: string;
            ownerMemberId: string;
            mapMasterId: string;
            playedAt: string;
            players?: components["schemas"]["HeldEventPlayerResultResponse"][];
            noteBody?: string;
            gameTitleName?: string;
            seasonName?: string;
            mapName?: string;
            publicId?: string;
        };
        /** HeldEventMatchSetupResponse */
        HeldEventMatchSetupResponse: {
            gameTitleId: string;
            seasonMasterId: string;
            mapMasterId: string;
        };
        /** HeldEventNavigationResponse */
        HeldEventNavigationResponse: {
            previous?: components["schemas"]["AdjacentHeldEventResponse"];
            next?: components["schemas"]["AdjacentHeldEventResponse"];
        };
        /** HeldEventNoteMatchResponse */
        HeldEventNoteMatchResponse: {
            matchId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            noteBody: string;
            /** Format: int32 */
            otherMatchCount: number;
        };
        /** HeldEventPlayerResultResponse */
        HeldEventPlayerResultResponse: {
            memberId: string;
            /** Format: int32 */
            playOrder: number;
            /** Format: int32 */
            rank: number;
            /** Format: int32 */
            totalAssetsManYen: number;
            /** Format: int32 */
            revenueManYen: number;
        };
        /** HeldEventRecordContextResponse */
        HeldEventRecordContextResponse: {
            event: components["schemas"]["HeldEventSummaryResponse"];
            previousMatch?: components["schemas"]["HeldEventMatchSetupResponse"];
        };
        /** HeldEventResponse */
        HeldEventResponse: {
            id: string;
            heldAt: string;
            /** Format: int32 */
            matchCount: number;
            /** Format: int32 */
            draftCount: number;
            /** Format: int32 */
            nextMatchNo: number;
            scopes?: components["schemas"]["HeldEventScopeResponse"][];
            publicId?: string;
        };
        /** HeldEventScopeResponse */
        HeldEventScopeResponse: {
            gameTitleId?: string;
            gameTitleName?: string;
            seasonMasterId?: string;
            seasonName?: string;
        };
        /** HeldEventSummaryResponse */
        HeldEventSummaryResponse: {
            id: string;
            heldAt: string;
            /** Format: int32 */
            matchCount: number;
            /** Format: int32 */
            draftCount: number;
            /** Format: int32 */
            nextMatchNo: number;
            publicId?: string;
        };
        /** IncidentCountsRequest */
        IncidentCountsRequest: {
            /** Format: int32 */
            destination: number;
            /** Format: int32 */
            plusStation: number;
            /** Format: int32 */
            minusStation: number;
            /** Format: int32 */
            cardStation: number;
            /** Format: int32 */
            cardShop: number;
            /** Format: int32 */
            suriNoGinji: number;
        };
        /** IncidentCountsResponse */
        IncidentCountsResponse: {
            /** Format: int32 */
            destination: number;
            /** Format: int32 */
            plusStation: number;
            /** Format: int32 */
            minusStation: number;
            /** Format: int32 */
            cardStation: number;
            /** Format: int32 */
            cardShop: number;
            /** Format: int32 */
            suriNoGinji: number;
        };
        /** IncidentMasterListResponse */
        IncidentMasterListResponse: {
            items?: components["schemas"]["IncidentMasterResponse"][];
        };
        /** IncidentMasterResponse */
        IncidentMasterResponse: {
            id: string;
            key: string;
            displayName: string;
            /** Format: int32 */
            displayOrder: number;
        };
        /** LatestHeldEventResponse */
        LatestHeldEventResponse: {
            latestHeldEventId?: string;
            publicId?: string;
        };
        /** LoginAccountListResponse */
        LoginAccountListResponse: {
            items?: components["schemas"]["LoginAccountResponse"][];
        };
        /** LoginAccountResponse */
        LoginAccountResponse: {
            accountId: string;
            discordUserId: string;
            displayName: string;
            playerMemberId?: string;
            loginEnabled: boolean;
            /** @enum {string} */
            role: "user" | "operator" | "admin";
            createdAt: string;
            updatedAt: string;
        };
        /** MapMasterListResponse */
        MapMasterListResponse: {
            items?: components["schemas"]["MapMasterResponse"][];
        };
        /** MapMasterResponse */
        MapMasterResponse: {
            id: string;
            gameTitleId: string;
            name: string;
            /** Format: int32 */
            displayOrder: number;
            createdAt: string;
        };
        /** MatchDetailResponse */
        MatchDetailResponse: {
            matchId: string;
            heldEventId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            gameTitleId: string;
            layoutFamily: string;
            seasonMasterId: string;
            ownerMemberId: string;
            mapMasterId: string;
            playedAt: string;
            totalAssetsDraftId?: string;
            revenueDraftId?: string;
            incidentLogDraftId?: string;
            players?: components["schemas"]["PlayerResultResponse"][];
            createdByAccountId: string;
            createdByMemberId?: string;
            createdAt: string;
            note: components["schemas"]["MatchNoteResponse"];
            navigation: components["schemas"]["MatchNavigationResponse"];
            heldAt?: string;
            gameTitleName?: string;
            seasonName?: string;
            mapName?: string;
            publicId?: string;
            heldEventPublicId?: string;
            version: string;
        };
        /** MatchDraftDetailResponse */
        MatchDraftDetailResponse: {
            matchDraftId: string;
            status: string;
            confirmedMatchId?: string;
            heldEventId?: string;
            /** Format: int32 */
            matchNoInEvent?: number;
            gameTitleId?: string;
            layoutFamily?: string;
            seasonMasterId?: string;
            ownerMemberId?: string;
            mapMasterId?: string;
            playedAt?: string;
            totalAssetsDraftId?: string;
            revenueDraftId?: string;
            incidentLogDraftId?: string;
            totalAssetsImageId?: string;
            revenueImageId?: string;
            incidentLogImageId?: string;
            createdAt: string;
            updatedAt: string;
        };
        /** MatchDraftResponse */
        MatchDraftResponse: {
            matchDraftId: string;
            status: string;
            createdAt: string;
            updatedAt: string;
        };
        /** MatchDraftReviewResponse */
        MatchDraftReviewResponse: {
            draft: components["schemas"]["MatchDraftDetailResponse"];
            ocrDrafts?: components["schemas"]["OcrDraftResponse"][];
            sourceImages?: components["schemas"]["MatchDraftSourceImageResponse"][];
        };
        /** MatchDraftSourceImageListResponse */
        MatchDraftSourceImageListResponse: {
            items?: components["schemas"]["MatchDraftSourceImageResponse"][];
        };
        /** MatchDraftSourceImageResponse */
        MatchDraftSourceImageResponse: {
            kind: string;
            contentType?: string;
            createdAt: string;
            imageUrl: string;
        };
        /** MatchIdentityResponse */
        MatchIdentityResponse: {
            matchId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            playedAt: string;
            gameTitleName?: string;
            seasonName?: string;
            publicId?: string;
            gameTitleId: string;
            mapMasterId: string;
            version: string;
        };
        /** MatchListPaginationResponse */
        MatchListPaginationResponse: {
            /** Format: int32 */
            page: number;
            /** Format: int32 */
            pageSize: number;
            /** Format: int32 */
            totalItems: number;
            /** Format: int32 */
            totalPages: number;
            hasPreviousPage: boolean;
            hasNextPage: boolean;
            previousCursor?: string;
            nextCursor?: string;
            lastCursor?: string;
        };
        /** MatchListResponse */
        MatchListResponse: {
            items?: components["schemas"]["MatchSummaryResponse"][];
            pagination: components["schemas"]["MatchListPaginationResponse"];
        };
        /** MatchListSummaryResponse */
        MatchListSummaryResponse: {
            /** Format: int32 */
            incompleteCount: number;
            /** Format: int32 */
            ocrRunningCount: number;
            /** Format: int32 */
            preConfirmCount: number;
            /** Format: int32 */
            needsReviewCount: number;
        };
        /** MatchNavigationResponse */
        MatchNavigationResponse: {
            previous?: components["schemas"]["AdjacentMatchResponse"];
            next?: components["schemas"]["AdjacentMatchResponse"];
        };
        /** MatchNoteResponse */
        MatchNoteResponse: {
            body?: string;
            version: string;
            updatedByDisplayName?: string;
            updatedAt?: string;
        };
        /** MatchRankEntry */
        MatchRankEntry: {
            memberId: string;
            /** Format: int32 */
            rank: number;
            /** Format: int32 */
            playOrder: number;
        };
        /** MatchSummaryResponse */
        MatchSummaryResponse: {
            kind: string;
            id: string;
            matchId?: string;
            matchDraftId?: string;
            status: string;
            heldEventId?: string;
            /** Format: int32 */
            matchNoInEvent?: number;
            gameTitleId?: string;
            seasonMasterId?: string;
            mapMasterId?: string;
            ownerMemberId?: string;
            playedAt?: string;
            createdAt: string;
            updatedAt: string;
            ranks?: components["schemas"]["MatchRankEntry"][];
            hasNote?: boolean;
            heldAt?: string;
            gameTitleName?: string;
            seasonName?: string;
            mapName?: string;
            publicId?: string;
            heldEventPublicId?: string;
            noteBody?: string;
        };
        /** MemberAliasListResponse */
        MemberAliasListResponse: {
            items?: components["schemas"]["MemberAliasResponse"][];
        };
        /** MemberAliasResponse */
        MemberAliasResponse: {
            id: string;
            memberId: string;
            alias: string;
            createdAt: string;
        };
        /** NotificationSettingResponse */
        NotificationSettingResponse: {
            enabled: boolean;
            generation: string;
        };
        /** NotificationSettingUpdateRequest */
        NotificationSettingUpdateRequest: {
            enabled: boolean;
            expectedGeneration: string;
        };
        /** NotificationSettingsResponse */
        NotificationSettingsResponse: {
            ocrCompleted: components["schemas"]["NotificationSettingResponse"];
            analysisCompleted: components["schemas"]["NotificationSettingResponse"];
        };
        /** NotificationSettingsUpdateRequest */
        NotificationSettingsUpdateRequest: {
            ocrCompleted: components["schemas"]["NotificationSettingUpdateRequest"];
            analysisCompleted: components["schemas"]["NotificationSettingUpdateRequest"];
        };
        /** OcrDraftListResponse */
        OcrDraftListResponse: {
            items?: components["schemas"]["OcrDraftResponse"][];
        };
        /** OcrDraftResponse */
        OcrDraftResponse: {
            draftId: string;
            jobId: string;
            requestedScreenType: string;
            detectedScreenType?: string;
            profileId?: string;
            payloadJson: unknown;
            warningsJson: unknown;
            timingsMsJson: unknown;
            createdAt: string;
            updatedAt: string;
        };
        /** OcrFailureResponse */
        OcrFailureResponse: {
            code: string;
            message: string;
            retryable: boolean;
            userAction?: string;
        };
        /** OcrJobHintsRequest */
        OcrJobHintsRequest: {
            gameTitle?: string;
            layoutFamily?: string;
            knownPlayerAliases?: components["schemas"]["PlayerAliasHintRequest"][];
            computerPlayerAliases?: string[];
        };
        /** OcrJobResponse */
        OcrJobResponse: {
            jobId: string;
            draftId: string;
            imageId: string;
            requestedScreenType: string;
            detectedScreenType?: string;
            status: string;
            /** Format: int32 */
            attemptCount: number;
            failure?: components["schemas"]["OcrFailureResponse"];
            createdAt: string;
            updatedAt: string;
        };
        /** OcrSubmissionMemberRequest */
        OcrSubmissionMemberRequest: {
            screenType: string;
            uploadIdempotencyKey: string;
            imageSha256: string;
            /** Format: int32 */
            imageByteLength: number;
        };
        /** OcrSubmissionMemberResponse */
        OcrSubmissionMemberResponse: {
            screenType: string;
            status: string;
            jobId?: string;
            failureCode?: string;
        };
        /** OcrSubmissionResponse */
        OcrSubmissionResponse: {
            submissionId: string;
            matchDraftId: string;
            status: string;
            admissionDeadline: string;
            finishedAt?: string;
            members?: components["schemas"]["OcrSubmissionMemberResponse"][];
        };
        /** PaginationResponse */
        PaginationResponse: {
            /** Format: int32 */
            page: number;
            /** Format: int32 */
            pageSize: number;
            /** Format: int32 */
            totalItems: number;
            /** Format: int32 */
            totalPages: number;
            hasPreviousPage: boolean;
            hasNextPage: boolean;
        };
        /** PlayerAliasHintRequest */
        PlayerAliasHintRequest: {
            memberId: string;
            aliases?: string[];
        };
        /** PlayerResultRequest */
        PlayerResultRequest: {
            memberId: string;
            /** Format: int32 */
            playOrder: number;
            /** Format: int32 */
            rank: number;
            /** Format: int32 */
            totalAssetsManYen: number;
            /** Format: int32 */
            revenueManYen: number;
            incidents: components["schemas"]["IncidentCountsRequest"];
        };
        /** PlayerResultResponse */
        PlayerResultResponse: {
            memberId: string;
            /** Format: int32 */
            playOrder: number;
            /** Format: int32 */
            rank: number;
            /** Format: int32 */
            totalAssetsManYen: number;
            /** Format: int32 */
            revenueManYen: number;
            incidents: components["schemas"]["IncidentCountsResponse"];
        };
        /** ProblemDetails */
        ProblemDetails: {
            type: string;
            title: string;
            /** Format: int32 */
            status: number;
            detail: string;
            /** @enum {string} */
            code: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_FAILED" | "UNSUPPORTED_MEDIA_TYPE" | "PAYLOAD_TOO_LARGE" | "CONFLICT" | "LAST_ENABLED_ADMIN_REQUIRED" | "MATCH_NOTE_VERSION_CONFLICT" | "NOTIFICATION_SETTINGS_VERSION_CONFLICT" | "IDEMPOTENCY_IN_PROGRESS" | "IDEMPOTENCY_PAYLOAD_MISMATCH" | "TOO_MANY_REQUESTS" | "SERVICE_UNAVAILABLE" | "ANALYSIS_ARTIFACT_EXPIRED" | "ANALYSIS_SCOPE_NOT_FOUND" | "ANALYSIS_SCOPE_NOT_IN_ARTIFACT" | "ANALYSIS_READ_BUSY" | "ANALYSIS_STATE_UNAVAILABLE" | "ANALYSIS_NO_ELIGIBLE_TITLES" | "DEPENDENCY_FAILED" | "INTERNAL_ERROR";
        };
        /** PutOcrSubmissionRequest */
        PutOcrSubmissionRequest: {
            matchDraftId: string;
            members?: components["schemas"]["OcrSubmissionMemberRequest"][];
            ocrHints?: components["schemas"]["OcrJobHintsRequest"];
        };
        /** ReorderAchievementsRequest */
        ReorderAchievementsRequest: {
            gameTitleId: string;
            expectedOrderRevision: string;
            achievementIds: string[];
        };
        /** ReplaceMatchNoteRequest */
        ReplaceMatchNoteRequest: {
            body?: string;
            expectedVersion: string;
        };
        /** ReplaceMatchNoteResponse */
        ReplaceMatchNoteResponse: {
            matchId: string;
            version: string;
        };
        /** RetireAchievementRequest */
        RetireAchievementRequest: {
            expectedVersion: string;
        };
        /** SeasonMasterListResponse */
        SeasonMasterListResponse: {
            items?: components["schemas"]["SeasonMasterResponse"][];
        };
        /** SeasonMasterResponse */
        SeasonMasterResponse: {
            id: string;
            gameTitleId: string;
            name: string;
            /** Format: int32 */
            displayOrder: number;
            createdAt: string;
        };
        /** Series Analysis Achievements Resource v2 */
        SeriesAnalysisAchievementsResponse: {
            achievementCurve: {
                thresholds: [
                    number,
                    number,
                    number,
                    number,
                    number
                ];
            } | {
                pointThresholds: [
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number
                ];
            } | {
                /** @enum {string} */
                unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
            };
            gameTitleId: string;
            items: {
                achievementId: string;
                appliesFrom: null | string;
                common: boolean;
                mapMasterIds: string[];
                players: [
                    {
                        dateUnknown: boolean;
                        firstAchievedAt: null | string;
                        memberId: string;
                        proofs: {
                            achievedAt: null | string;
                            claimId: null | string;
                            generationId: null | string;
                            heldEventId: null | string;
                            /** @enum {string} */
                            kind: "manual" | "import" | "derived" | "automatic";
                            matchId: null | string;
                            sourceAchievementId: null | string;
                            /** @enum {string} */
                            state: "achieved" | "unconfirmed";
                            matchAvailable: boolean;
                            heldEventAvailable: boolean;
                        }[];
                        /** @enum {string} */
                        status: "achieved" | "unconfirmed" | "not_recorded";
                        displayName: string;
                    },
                    {
                        dateUnknown: boolean;
                        firstAchievedAt: null | string;
                        memberId: string;
                        proofs: {
                            achievedAt: null | string;
                            claimId: null | string;
                            generationId: null | string;
                            heldEventId: null | string;
                            /** @enum {string} */
                            kind: "manual" | "import" | "derived" | "automatic";
                            matchId: null | string;
                            sourceAchievementId: null | string;
                            /** @enum {string} */
                            state: "achieved" | "unconfirmed";
                            matchAvailable: boolean;
                            heldEventAvailable: boolean;
                        }[];
                        /** @enum {string} */
                        status: "achieved" | "unconfirmed" | "not_recorded";
                        displayName: string;
                    },
                    {
                        dateUnknown: boolean;
                        firstAchievedAt: null | string;
                        memberId: string;
                        proofs: {
                            achievedAt: null | string;
                            claimId: null | string;
                            generationId: null | string;
                            heldEventId: null | string;
                            /** @enum {string} */
                            kind: "manual" | "import" | "derived" | "automatic";
                            matchId: null | string;
                            sourceAchievementId: null | string;
                            /** @enum {string} */
                            state: "achieved" | "unconfirmed";
                            matchAvailable: boolean;
                            heldEventAvailable: boolean;
                        }[];
                        /** @enum {string} */
                        status: "achieved" | "unconfirmed" | "not_recorded";
                        displayName: string;
                    },
                    {
                        dateUnknown: boolean;
                        firstAchievedAt: null | string;
                        memberId: string;
                        proofs: {
                            achievedAt: null | string;
                            claimId: null | string;
                            generationId: null | string;
                            heldEventId: null | string;
                            /** @enum {string} */
                            kind: "manual" | "import" | "derived" | "automatic";
                            matchId: null | string;
                            sourceAchievementId: null | string;
                            /** @enum {string} */
                            state: "achieved" | "unconfirmed";
                            matchAvailable: boolean;
                            heldEventAvailable: boolean;
                        }[];
                        /** @enum {string} */
                        status: "achieved" | "unconfirmed" | "not_recorded";
                        displayName: string;
                    }
                ];
                retired: boolean;
                /** @enum {string} */
                ruleKind: "manual" | "total_assets" | "destination" | "suri_no_ginji" | "event_average_rank";
                stars: number;
                threshold: null | string;
                name: string;
                notes: string;
            }[];
            /** @constant */
            schemaVersion: 2;
            scope: {
                /** @constant */
                kind: "overall";
                displayName: string;
            };
            summaries: {
                mapMasterId: null | string;
                players: [
                    {
                        earnedPoints: number;
                        memberId: string;
                        score: null | number;
                        displayName: string;
                    },
                    {
                        earnedPoints: number;
                        memberId: string;
                        score: null | number;
                        displayName: string;
                    },
                    {
                        earnedPoints: number;
                        memberId: string;
                        score: null | number;
                        displayName: string;
                    },
                    {
                        earnedPoints: number;
                        memberId: string;
                        score: null | number;
                        displayName: string;
                    }
                ];
                totalPoints: number;
            }[];
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
            maps: {
                mapMasterId: string;
                displayName: string;
            }[];
        };
        /** SeriesAnalysisAdminOverviewResponse */
        SeriesAnalysisAdminOverviewResponse: {
            /**
             * Format: int32
             * @enum {integer}
             */
            schemaVersion: 1;
            titleOptions: components["schemas"]["SeriesAnalysisAdminTitleOptionResponse"][];
            selectedTitle: {
                gameTitleId: string;
                gameTitleName: string;
                status: components["schemas"]["SeriesAnalysisStatusResponse"];
                pendingManualRun: {
                    /** Format: int32 */
                    requestCount: number;
                    oldestRequestedAt: string;
                } | null;
            } | null;
            globalExecution: components["schemas"]["SeriesAnalysisGlobalExecutionResponse"];
            recentJobs: components["schemas"]["SeriesAnalysisJobSummaryResponse"][];
        };
        /** SeriesAnalysisAdminTitleOptionResponse */
        SeriesAnalysisAdminTitleOptionResponse: {
            gameTitleId: string;
            gameTitleName: string;
            /** Format: int64 */
            confirmedMatchCount: number;
        };
        /** Series Analysis Aggregate Resource v8 */
        SeriesAnalysisAggregateV5Response: {
            assetStyleProfiles: {
                blowoutWinThreshold: null | number;
                entries: {
                    evidence: {
                        /** @enum {string} */
                        kind: "high_asset_rate" | "low_asset_rate" | "win_rate";
                        /** @enum {string} */
                        tone: "strength" | "risk" | "neutral";
                        value: null | number;
                    }[];
                    memberId: string;
                    metrics: {
                        averageRevenueAssetRate: null | number;
                        blowoutWinCount: number;
                        destinationAverage: null | number;
                        destinationPositiveRate: null | number;
                        heavyLossCount: number;
                        highAssetCount: number;
                        highAssetRate: null | number;
                        lowAssetCount: number;
                        lowAssetRate: null | number;
                        lowerHalfMedianGap: null | number;
                        lowerHalfRate: null | number;
                        medianAssets: null | number;
                        nearMissSecondCount: number;
                        p10Assets: null | number;
                        p90Assets: null | number;
                        p90P10Spread: null | number;
                        podiumRate: null | number;
                        secondCount: number;
                        secondMedianGap: null | number;
                        secondRate: null | number;
                        winCount: number;
                        winMedianAssets: null | number;
                        winMedianMargin: null | number;
                        winRate: null | number;
                    };
                    primaryKind: null | ("asset_explosion" | "high_risk_breakthrough" | "close_collector" | "steady_accumulator" | "upper_chaser" | "balanced");
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    secondaryKind: null | ("high_variance" | "mobility_collecting" | "upper_chaser" | "property_base" | "downside_risk" | "card_base" | "close_finish");
                    shapeKind: null | ("two_tailed" | "upper_side" | "lower_tail" | "thin_right_tail" | "right_tail" | "middle_heavy");
                    tags: ("high_variance" | "mobility_collecting" | "upper_chaser" | "property_base" | "downside_risk" | "card_base" | "close_finish")[];
                    targetCount: number;
                    displayName: string;
                }[];
                heavyLossThreshold: null | number;
                highAssetThreshold: null | number;
                lowAssetThreshold: null | number;
                nearMissSecondThreshold: null | number;
            };
            cardShopDestination: {
                cardShopMatchCount: number;
                cardShopRate: null | number;
                cardShopWithoutDestinationCount: number;
                cardShopWithoutDestinationRate: null | number;
                denominator: number;
                memberId: string;
                quadrants: {
                    averageAssets: null | number;
                    averageRank: null | number;
                    averageRevenue: null | number;
                    itemId: string;
                    /** @enum {string} */
                    kind: "destination_with_shop" | "destination_without_shop" | "no_destination_with_shop" | "no_destination_without_shop";
                    podiumRate: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rate: null | number;
                    targetCount: number;
                    winRate: null | number;
                }[];
                displayName: string;
            }[];
            dataQuality: {
                items: {
                    denominator: number;
                    hasTies: boolean;
                    memberId: string;
                    metricId: string;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    targetCount: number;
                    displayName: string;
                }[];
                summary: {
                    noTargetCount: number;
                    okCount: number;
                    referenceCount: number;
                };
            };
            expectedRankGap: {
                hasMergedLayers: boolean;
                items: {
                    background: null | {
                        rows: {
                            levelIndex: number;
                            values: {
                                marked: boolean;
                                value: number;
                            }[];
                        }[];
                        summary: string;
                        variables: ("revenue_share" | "total_assets" | "card_shop" | "plus_station" | "card_station" | "minus_station" | "ginji")[];
                    };
                    conclusion: null | string;
                    /** @enum {string} */
                    item: "card_shop" | "plus_station" | "card_station" | "minus_station" | "ginji";
                    levels: {
                        byPlayer: {
                            averageRank: null | number;
                            band: null | number;
                            count: number;
                            expectedRank: null | number;
                            meanGap: null | number;
                            memberId: string;
                            /** @enum {string} */
                            quality: "ok" | "reference" | "no_target";
                            share: number;
                            signal: null | ("trend" | "hint" | "chance");
                            displayName: string;
                        }[];
                        maximumCount: null | number;
                        minimumCount: number;
                        overall: {
                            averageRank: null | number;
                            band: null | number;
                            count: number;
                            expectedRank: null | number;
                            meanGap: null | number;
                            /** @enum {string} */
                            quality: "ok" | "reference" | "no_target";
                            share: number;
                            signal: null | ("trend" | "hint" | "chance");
                        };
                    }[];
                }[];
                layers: {
                    count: number;
                    destinationLevels: number[];
                    expectedRank: number;
                    revenueRank: number;
                }[];
                matchCount: number;
                /** @constant */
                permutationCount: 2000;
                players: {
                    averageRank: null | number;
                    band: null | number;
                    count: number;
                    expectedRank: null | number;
                    meanGap: null | number;
                    memberId: string;
                    /** @enum {string} */
                    quality: "ok" | "reference" | "no_target";
                    share: number;
                    signal: null | ("trend" | "hint" | "chance");
                    displayName: string;
                }[];
                reasonCodes: "insufficient_matches"[];
                /** @enum {string} */
                status: "ok" | "reference" | "no_target";
            };
            headToHead: {
                entries: ({
                    averageAssetsDiff: null | number;
                    averageRankDiff: null | number;
                    betterRankCount: number;
                    betterRankRate: null | number;
                    itemId: string;
                    matchCount: number;
                    opponentMemberId: string;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    /** @enum {string} */
                    relativeIntensity: "high" | "medium" | "low" | "none";
                    /** @constant */
                    signal: "self";
                    subjectMemberId: string;
                } | {
                    averageAssetsDiff: null | number;
                    averageRankDiff: null | number;
                    betterRankCount: number;
                    betterRankRate: null | number;
                    itemId: string;
                    matchCount: number;
                    opponentMemberId: string;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    /** @enum {string} */
                    relativeIntensity: "high" | "medium" | "low" | "none";
                    /** @enum {string} */
                    sampleMaturity: "early" | "mature";
                    /** @enum {string} */
                    signal: "no_target" | "reference" | "neutral" | "slight_advantage" | "strong_advantage" | "slight_disadvantage" | "strong_disadvantage";
                    subjectMemberId: string;
                })[];
            };
            highlights: {
                highlightId: string;
                leaderMemberIds: string[];
                metricId: string;
                /** @enum {string} */
                qualityStatus: "ok" | "reference" | "no_target";
                targetCount: number;
                value: number;
            }[];
            histograms: {
                assets: {
                    bins: {
                        index: number;
                        label: string;
                        lowerInclusive: number;
                        upperExclusive: null | number;
                    }[];
                    series: {
                        counts: number[];
                        memberId: string;
                        displayName: string;
                    }[];
                };
                revenue: {
                    bins: {
                        index: number;
                        label: string;
                        lowerInclusive: number;
                        upperExclusive: null | number;
                    }[];
                    series: {
                        counts: number[];
                        memberId: string;
                        displayName: string;
                    }[];
                };
            };
            matchDigest: {
                flagCounts: {
                    [key: string]: number;
                };
                hiddenCount: number;
                recent: {
                    assetGapFirstToLast: null | number;
                    assetGapFirstToSecond: null | number;
                    flags: ("revenue_top_no_win" | "ginji_storm" | "close_finish" | "asset_blowout")[];
                    heldEventId: string;
                    itemId: string;
                    matchId: string;
                    matchIndex: number;
                    matchNoInEvent: number;
                    playedAt: string;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    revenueTopMemberIds: string[];
                    totalGinjiCount: number;
                    winnerMemberId: null | string;
                }[];
                shownCount: number;
                totalCount: number;
            };
            matchNoInEvent: {
                entries: {
                    /** @enum {string} */
                    category: "regular" | "additional";
                    matchNoInEvent: number;
                    players: {
                        averageRank: null | number;
                        memberId: string;
                        podiumRate: null | number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        targetCount: number;
                        displayName: string;
                    }[];
                }[];
            };
            metricsByPlayer: {
                assets: {
                    average: null | number;
                    max: null | number;
                    median: null | number;
                    min: null | number;
                };
                denominator: number;
                destination: {
                    conversionDelta: null | number;
                    dependenceScore: null | number;
                    lowerTargetCount: number;
                    upperTargetCount: number;
                };
                destinationOutcome: {
                    lowDestination: {
                        lowerHalfCount: number;
                        lowerHalfRate: null | number;
                        podiumCount: number;
                        podiumRate: null | number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        rankDistribution: {
                            count: number;
                            rank: number;
                            rate: null | number;
                        }[];
                        targetCount: number;
                        winCount: number;
                        winRate: null | number;
                    };
                    top: {
                        lowerHalfCount: number;
                        lowerHalfRate: null | number;
                        podiumCount: number;
                        podiumRate: null | number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        rankDistribution: {
                            count: number;
                            rank: number;
                            rate: null | number;
                        }[];
                        targetCount: number;
                        winCount: number;
                        winRate: null | number;
                    };
                    zeroDestination: {
                        lowerHalfCount: number;
                        lowerHalfRate: null | number;
                        podiumCount: number;
                        podiumRate: null | number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        rankDistribution: {
                            count: number;
                            rank: number;
                            rate: null | number;
                        }[];
                        targetCount: number;
                        winCount: number;
                        winRate: null | number;
                    };
                };
                ginji: {
                    count: number;
                    encounterMatches: number;
                    encounterRate: null | number;
                    maxInSingleMatch: number;
                    multiEncounterMatchCount: number;
                    resilienceAssetsAverage: null | number;
                    resilienceRankAverage: null | number;
                    resilienceRevenueAverage: null | number;
                };
                lowerHalf: {
                    count: number;
                    rate: null | number;
                };
                memberId: string;
                nonRevenue: {
                    highRevenueNoWinCount: number;
                    highRevenueNoWinRate: null | number;
                    highRevenueTopCount: number;
                    rankDelta: null | number;
                };
                playOrder: {
                    assetsDiff: null | number;
                    assetsIndex: null | number;
                    breakdown: {
                        assetsAverage: null | number;
                        matchCount: number;
                        playOrder: number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        rankAverage: null | number;
                        revenueAverage: null | number;
                    }[];
                    revenueDiff: null | number;
                    revenueIndex: null | number;
                };
                podium: {
                    count: number;
                    rate: null | number;
                };
                /** @enum {string} */
                qualityStatus: "ok" | "reference" | "no_target";
                rank: {
                    average: null | number;
                    distribution: {
                        count: number;
                        rank: number;
                        rate: null | number;
                    }[];
                    standardDeviation: null | number;
                };
                revenue: {
                    average: null | number;
                    max: null | number;
                    median: null | number;
                };
                revenueOutcome: {
                    lowRevenue: {
                        lowerHalfCount: number;
                        lowerHalfRate: null | number;
                        podiumCount: number;
                        podiumRate: null | number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        rankDistribution: {
                            count: number;
                            rank: number;
                            rate: null | number;
                        }[];
                        targetCount: number;
                        winCount: number;
                        winRate: null | number;
                    };
                    nonTopWinCount: number;
                    top: {
                        lowerHalfCount: number;
                        lowerHalfRate: null | number;
                        podiumCount: number;
                        podiumRate: null | number;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        rankDistribution: {
                            count: number;
                            rank: number;
                            rate: null | number;
                        }[];
                        targetCount: number;
                        winCount: number;
                        winRate: null | number;
                    };
                };
                displayName: string;
            }[];
            momentumSwitch: {
                afterFourth: {
                    baselineRate: null | number;
                    deltaFromBaseline: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rate: null | number;
                    /** @enum {string} */
                    signal: "strength" | "risk" | "none" | "insufficient" | "strength_hint" | "risk_hint";
                    successCount: number;
                    targetCount: number;
                };
                afterLower: {
                    baselineRate: null | number;
                    deltaFromBaseline: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rate: null | number;
                    /** @enum {string} */
                    signal: "strength" | "risk" | "none" | "insufficient" | "strength_hint" | "risk_hint";
                    successCount: number;
                    targetCount: number;
                };
                afterPodium: {
                    baselineRate: null | number;
                    deltaFromBaseline: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rate: null | number;
                    /** @enum {string} */
                    signal: "strength" | "risk" | "none" | "insufficient" | "strength_hint" | "risk_hint";
                    successCount: number;
                    targetCount: number;
                };
                cells: {
                    count: number;
                    itemId: string;
                    nextRank: number;
                    previousRank: number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rate: null | number;
                    /** @enum {string} */
                    relativeIntensity: "high" | "medium" | "low" | "none";
                    targetCount: number;
                }[];
                denominator: number;
                memberId: string;
                transitionCount: number;
                displayName: string;
            }[];
            ownerComparison: {
                owners: {
                    memberId: string;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    targetCount: number;
                    displayName: string;
                }[];
                recordedOwnerCount: number;
                rows: {
                    cells: {
                        assets: {
                            average: null | number;
                        };
                        destination: {
                            average: null | number;
                            count: number;
                        };
                        ginji: {
                            average: null | number;
                            count: number;
                            encounterMatches: number;
                            encounterRate: null | number;
                        };
                        ownerMemberId: string;
                        rank: {
                            average: null | number;
                            distribution: {
                                count: number;
                                rank: number;
                                rate: null | number;
                            }[];
                        };
                        revenue: {
                            average: null | number;
                        };
                    }[];
                    memberId: string;
                    displayName: string;
                }[];
            };
            performanceProfiles: {
                averageRankScoreMedian: null | number;
                averageRevenueAssetRateMedian: null | number;
                entries: {
                    averageRankScore: null | number;
                    averageRevenueAssetRate: null | number;
                    memberId: string;
                    profileKind: null | ("steady_leader" | "swing_leader" | "steady_chaser" | "swing_chaser");
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rankStandardDeviation: null | number;
                    strategyKind: null | ("property_focused" | "card_focused" | "balanced");
                    displayName: string;
                }[];
                rankStandardDeviationMedian: null | number;
            };
            playOrderComparison: {
                bestPlayOrder: null | number;
                cells: {
                    itemId: string;
                    playOrder: number;
                    podiumRate: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rankAverage: null | number;
                    /** @enum {string} */
                    relativeIntensity: "high" | "medium" | "low" | "none";
                    targetCount: number;
                }[];
                memberId: string;
                /** @enum {string} */
                signal: "no_target" | "insufficient" | "flat" | "hint" | "visible" | "large";
                spread: null | number;
                worstPlayOrder: null | number;
                displayName: string;
            }[];
            playerRadar: {
                basis: null | {
                    basis: {
                        achievementCurve?: {
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            pointThresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            /** @enum {string} */
                            unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                        };
                        achievementGenerationSource?: {
                            /** @constant */
                            methodVersion: "achievement-points-spread-v1";
                            players: [
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                    displayName: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                    displayName: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                    displayName: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                    displayName: string;
                                }
                            ];
                            totalPoints: number;
                        };
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            }
                        ];
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        source: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                                displayName: string | null;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        /** @constant */
                        windowSize: 20;
                        /** @constant */
                        windowStride: 1;
                    } | {
                        achievementCurve?: {
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            pointThresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            /** @enum {string} */
                            unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                        };
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            }
                        ];
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        manual: {
                            monitoringSource: {
                                firstMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                gameTitleId: string;
                                heldEventCount: number;
                                lastMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                mapCounts: {
                                    mapMasterId: string;
                                    matchCount: number;
                                    displayName: string | null;
                                }[];
                                mapMasterIds: string[];
                                matchCount: number;
                                sourceChecksum: string;
                            };
                            sourceBasisId: string;
                            sourceCandidateId: null | string;
                        };
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        source: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                                displayName: string | null;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        /** @constant */
                        windowSize: 20;
                        /** @constant */
                        windowStride: 1;
                    };
                    basisId: string;
                    checksum: string;
                };
                evaluation: {
                    basisChecksum: null | string;
                    /** @constant */
                    definitionVersion: "player-radar-six-axes-v1";
                    /** @constant */
                    methodVersion: "player-radar-spread-v1";
                    players: {
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                rawValue: null | number;
                                /** @enum {string} */
                                sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                score: null | number;
                                scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                rawValue: null | number;
                                /** @enum {string} */
                                sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                score: null | number;
                                scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                rawValue: null | number;
                                /** @enum {string} */
                                sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                score: null | number;
                                scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                rawValue: null | number;
                                /** @enum {string} */
                                sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                score: null | number;
                                scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                rawValue: null | number;
                                /** @enum {string} */
                                sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                score: null | number;
                                scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                rawValue: null | number;
                                /** @enum {string} */
                                sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                score: null | number;
                                scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                            }
                        ];
                        memberId: string;
                        displayName: string;
                    }[];
                    sample: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                            displayName: string | null;
                        }[];
                        matchCount: number;
                        /** @enum {string} */
                        quality: "no_target" | "insufficient" | "reference" | "standard";
                    };
                };
                monitoring: null | {
                    completedWindowCount: number;
                    evaluatedHeldEventCount: number;
                    evaluatedMatchCount: number;
                    latestWindows: {
                        evaluation: {
                            basisChecksum: null | string;
                            /** @constant */
                            definitionVersion: "player-radar-six-axes-v1";
                            /** @constant */
                            methodVersion: "player-radar-spread-v1";
                            players: {
                                axes: [
                                    {
                                        /** @enum {string} */
                                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                        rawValue: null | number;
                                        /** @enum {string} */
                                        sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                        score: null | number;
                                        scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                    },
                                    {
                                        /** @enum {string} */
                                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                        rawValue: null | number;
                                        /** @enum {string} */
                                        sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                        score: null | number;
                                        scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                    },
                                    {
                                        /** @enum {string} */
                                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                        rawValue: null | number;
                                        /** @enum {string} */
                                        sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                        score: null | number;
                                        scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                    },
                                    {
                                        /** @enum {string} */
                                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                        rawValue: null | number;
                                        /** @enum {string} */
                                        sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                        score: null | number;
                                        scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                    },
                                    {
                                        /** @enum {string} */
                                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                        rawValue: null | number;
                                        /** @enum {string} */
                                        sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                        score: null | number;
                                        scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                    },
                                    {
                                        /** @enum {string} */
                                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                        rawValue: null | number;
                                        /** @enum {string} */
                                        sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                        score: null | number;
                                        scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                    }
                                ];
                                memberId: string;
                                displayName: string;
                            }[];
                            sample: {
                                firstMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                heldEventCount: number;
                                lastMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                mapCounts: {
                                    mapMasterId: string;
                                    matchCount: number;
                                    displayName: string | null;
                                }[];
                                matchCount: number;
                                /** @enum {string} */
                                quality: "no_target" | "insufficient" | "reference" | "standard";
                            };
                        };
                        firstMatch: {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        lastMatch: {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                    }[];
                    pendingMatchCount: number;
                    postSourceMatchCount: number;
                    reasons: {
                        axisIds: ("averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90")[];
                        evidenceChecksum: string;
                        /** @enum {string} */
                        kind: "initial_basis_eligible" | "source_changed" | "new_map" | "high_score_concentration";
                        mapMasterIds: string[];
                    }[];
                    /** @enum {string} */
                    status: "basis_unavailable" | "insufficient_matches" | "insufficient_events" | "ready";
                };
            };
            players: {
                memberId: string;
                displayName: string;
            }[];
            rankAnalysis: {
                crownCertainty: {
                    bootstrapIterations: number;
                    leaderChangeCount: number;
                    shares: {
                        memberId: string;
                        share: number;
                        displayName: string;
                    }[];
                    /** @enum {string} */
                    status: "ok" | "reference" | "no_target";
                    successfulIterations: number;
                };
                foldScores: {
                    baselineBrierScore: number;
                    baselineLogLoss: number;
                    comparisonCount: number;
                    fold: number;
                    fullBrierScore: number;
                    fullLogLoss: number;
                    fullModelImproved: boolean;
                    heldEventCount: number;
                }[];
                heldEventCount: number;
                improvedFoldCount: number;
                matchCount: number;
                /** @constant */
                modelVersion: "rank-bt-v1";
                reasonCodes: ("insufficient_matches" | "insufficient_events" | "model_not_better" | "unstable_signals" | "model_not_converged" | "calculation_failed" | "invalid_dataset")[];
                requiredImprovedFoldCount: number;
                /** @enum {string} */
                status: "ok" | "reference" | "no_target";
            };
            rankDistribution: {
                cells: {
                    count: number;
                    itemId: string;
                    rank: number;
                    rate: null | number;
                }[];
                memberId: string;
                /** @enum {string} */
                qualityStatus: "ok" | "reference" | "no_target";
                total: number;
                displayName: string;
            }[];
            recentRanks: {
                averageRank: null | number;
                lowerHalfStreak: number;
                memberId: string;
                podiumRate: null | number;
                podiumStreak: number;
                /** @enum {string} */
                qualityStatus: "ok" | "reference" | "no_target";
                rows: {
                    itemId: string;
                    matchId: string;
                    playedAt: string;
                    rank: number;
                }[];
                targetCount: number;
                usedFallback: boolean;
                winStreak: number;
                windowSize: number;
                displayName: string;
            }[];
            revenueRankConversion: {
                cells: {
                    count: number;
                    finalRank: number;
                    hasRevenueTie: boolean;
                    itemId: string;
                    rate: null | number;
                    /** @enum {string} */
                    relativeIntensity: "high" | "medium" | "low" | "none";
                    revenueRank: number;
                }[];
                memberId: string;
                displayName: string;
            }[];
            /** @constant */
            schemaVersion: 8;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            source: {
                gameTitleId: string;
            };
            strategyScatter: {
                points: {
                    assetRank: null | number;
                    itemId: string;
                    matchId: string;
                    matchIndex: number;
                    memberId: string;
                    playedAt: string;
                    rank: number;
                    revenueAssetRate: null | number;
                    revenueManYen: number;
                    revenueRank: null | number;
                    totalAssetsManYen: number;
                    displayName: string;
                }[];
            };
            summary: {
                averageRankSpread: null | number;
                leaderMemberIds: string[];
                quality: {
                    noTargetCount: number;
                    okCount: number;
                    referenceCount: number;
                };
                /** @enum {string} */
                rankSpreadSignal: "insufficient" | "flat" | "small" | "visible" | "large";
                totalGinjiCount: number;
            };
            trends: {
                /** @enum {string} */
                kind: "rank_cumulative_average" | "rank_cumulative_standard_deviation" | "podium_cumulative_rate" | "lower_half_cumulative_rate" | "ginji_cumulative_count";
                memberId: string;
                points: {
                    index: number;
                    itemId: string;
                    matchId: string;
                    playedAt: string;
                    value: number;
                }[];
                displayName: string;
            }[];
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        };
        /** SeriesAnalysisAllRecalculationRequest */
        SeriesAnalysisAllRecalculationRequest: {
            confirmation: string;
        };
        /** SeriesAnalysisDesiredResponse */
        SeriesAnalysisDesiredResponse: {
            inputRevision: string;
            algorithmVersion: string;
            /** Format: int32 */
            artifactSchemaVersion: number;
        };
        /** Series Analysis Drilldown Resource v4 */
        SeriesAnalysisDrilldownResponse: {
            payload: {
                eventRows: {
                    /** @enum {string} */
                    changeDirection: "first_observation" | "improved" | "declined" | "unchanged";
                    cumulativeAverageAfter: number;
                    cumulativeAverageBefore: null | number;
                    cumulativeAverageDelta: null | number;
                    eventAverageRank: number;
                    eventAverageRankDelta: null | number;
                    eventRankDelta: null | number;
                    firstPlayedAt: null | string;
                    heldEventId: string;
                    matchCount: number;
                    ranks: number[];
                }[];
                /** @constant */
                kind: "rank_average_history";
                matchRows: {
                    /** @enum {string} */
                    changeDirection: "first_observation" | "improved" | "declined" | "unchanged";
                    cumulativeAverageRank: number;
                    cumulativeAverageRankDelta: null | number;
                    heldEventId: string;
                    itemId: string;
                    matchId: string;
                    matchIndex: number;
                    matchNoInEvent: number;
                    playedAt: string;
                    previousRank: null | number;
                    rank: number;
                    rankDelta: null | number;
                }[];
                summary: {
                    averageRankDeltaFromFirst: null | number;
                    currentAverageRank: null | number;
                    latestHeldEventAverageRankDelta: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    targetCount: number;
                };
            };
            player: {
                memberId: string;
                displayName: string;
            };
            /** @constant */
            schemaVersion: 4;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        } | {
            payload: {
                /** @constant */
                kind: "play_order_rank_history";
                rows: {
                    baselineDelta: null | number;
                    baselineRankAverage: null | number;
                    lowerHalfCount: number;
                    lowerHalfRate: null | number;
                    playOrder: number;
                    podiumCount: number;
                    podiumRate: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    rankAverage: null | number;
                    rankDistribution: {
                        count: number;
                        rank: number;
                        rate: null | number;
                    }[];
                    targetCount: number;
                }[];
                seriesByPlayOrder: {
                    /** @enum {string} */
                    changeDirection: "first_observation" | "improved" | "declined" | "unchanged";
                    cumulativeAverageRank: number;
                    heldEventId: string;
                    itemId: string;
                    matchId: string;
                    matchIndex: number;
                    matchNoInEvent: number;
                    occurrenceIndex: number;
                    playOrder: number;
                    playedAt: string;
                    previousCumulativeAverageRank: null | number;
                    rank: number;
                }[];
                summary: {
                    bestPlayOrder: null | number;
                    bestPlayOrderAverageRank: null | number;
                    countsByPlayOrder: {
                        matchCount: number;
                        playOrder: number;
                    }[];
                    currentAverageRank: null | number;
                    /** @enum {string} */
                    qualityStatus: "ok" | "reference" | "no_target";
                    spread: null | number;
                    targetCount: number;
                    worstPlayOrder: null | number;
                    worstPlayOrderAverageRank: null | number;
                };
            };
            player: {
                memberId: string;
                displayName: string;
            };
            /** @constant */
            schemaVersion: 4;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        } | {
            payload: {
                above: {
                    actualRank: number;
                    evidence: {
                        cardShopCount: number;
                        cardStationCount: number;
                        destinationCount: number;
                        ginjiCount: number;
                        minusStationCount: number;
                        plusStationCount: number;
                        revenueManYen: number;
                    };
                    expectedRank: number;
                    gap: number;
                    heldEventId: string;
                    matchId: string;
                    matchIndex: number;
                    matchNoInEvent: number;
                    playedAt: string;
                    revenueRank: number;
                    note: string | null;
                }[];
                below: {
                    actualRank: number;
                    evidence: {
                        cardShopCount: number;
                        cardStationCount: number;
                        destinationCount: number;
                        ginjiCount: number;
                        minusStationCount: number;
                        plusStationCount: number;
                        revenueManYen: number;
                    };
                    expectedRank: number;
                    gap: number;
                    heldEventId: string;
                    matchId: string;
                    matchIndex: number;
                    matchNoInEvent: number;
                    playedAt: string;
                    revenueRank: number;
                    note: string | null;
                }[];
                /** @constant */
                kind: "expected_rank_gap_evidence";
                summary: {
                    aboveCount: number;
                    belowCount: number;
                    matchCount: number;
                    /** @enum {string} */
                    status: "ok" | "reference" | "no_target";
                };
            };
            player: {
                memberId: string;
                displayName: string;
            };
            /** @constant */
            schemaVersion: 4;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        };
        /** SeriesAnalysisGlobalExecutionResponse */
        SeriesAnalysisGlobalExecutionResponse: {
            /** Format: int32 */
            runningCount: number;
            /** Format: int32 */
            queuedTitleCount: number;
            oldestQueuedAt: string | null;
            /** Format: int32 */
            activeCampaignCount: number;
            latestActiveCampaign: {
                campaignId: string;
                /** Format: int32 */
                targetCount: number;
                /** Format: int32 */
                expandedCount: number;
                /** Format: int32 */
                terminalCount: number;
                /** Format: int32 */
                failedCount: number;
                /** Format: int32 */
                skippedCount: number;
                acceptedAt: string;
            } | null;
        };
        /** SeriesAnalysisJobSummaryResponse */
        SeriesAnalysisJobSummaryResponse: {
            jobId: string;
            gameTitleId: string;
            gameTitleName: string;
            /** @enum {string} */
            status: "queued" | "running" | "succeeded" | "failed" | "timed_out";
            /** @enum {string} */
            trigger: "manual" | "artifact_schema_update" | "algorithm_update" | "initial_backfill" | "match_mutation" | "achievement_mutation";
            coalescedTriggers: ("manual" | "artifact_schema_update" | "algorithm_update" | "initial_backfill" | "match_mutation" | "achievement_mutation")[];
            /** @enum {string} */
            requestedBy: "administrator" | "mixed" | "system";
            /** Format: int32 */
            manualRequestCount: number;
            requestedAt: string;
            startedAt: string | null;
            finishedAt: string | null;
            /**
             * Format: int64
             * @description Last terminal attempt: recorded finish minus start in milliseconds; null until finished.
             */
            elapsedMilliseconds: number | null;
            inputRevision: string;
            algorithmVersion: string;
            /** Format: int32 */
            attemptCount: number;
            /** Format: int32 */
            transientRetryCount: number;
            /** Format: int32 */
            leaseRecoveryCount: number;
            /**
             * Format: int64
             * @description Acceptance to latest attempt start, including delivery and retries; null until started.
             */
            queueWaitMilliseconds: number | null;
            /** @enum {string} */
            resultDisposition: "none" | "published" | "reused";
            firstManualRequester: {
                accountId: string;
                displayName: string;
            } | null;
            /** @enum {string|null} */
            safeFailureCode: null | "input_contract_invalid" | "input_revision_violation" | "calculation_failed" | "artifact_validation_failed" | "artifact_too_large" | "non_deterministic_output" | "dependency_retry_exhausted" | "lease_recovery_exhausted" | "worker_crashed" | "hard_timeout" | "resource_exhausted" | "temporary_storage_exhausted" | "publication_failed";
        };
        /** SeriesAnalysisMapOptionResponse */
        SeriesAnalysisMapOptionResponse: {
            mapMasterId: string;
            displayName: string;
        };
        SeriesAnalysisMatchContextResponse: {
            match: {
                features: {
                    evidence: {
                        denominator: null | number;
                        metricId: string;
                        /** @enum {string} */
                        qualityStatus: "ok" | "reference" | "no_target";
                        /** @constant */
                        unit: "count";
                        value: null | number;
                    }[];
                    /** @enum {string} */
                    featureCode: "close_finish" | "asset_blowout" | "revenue_top_no_win" | "ginji_storm" | "negative_assets" | "no_destination";
                    memberIds: string[];
                    priority: number;
                    /** @constant */
                    source: "match";
                    /** @enum {string} */
                    tone: "neutral" | "notice";
                }[];
                focusedItemIds: string[];
                matchIndex: number;
                playedAt: null | string;
                players: {
                    memberId: string;
                    rank: number;
                    previousRank: null | number;
                    revenueAssetRate: null | number;
                    revenueManYen: number;
                    revenueRank: null | number;
                    totalAssetsManYen: number;
                    cumulativeAverageAfter: number;
                    cumulativeAverageBefore: null | number;
                    cumulativeAverageDelta: null | number;
                    /** @enum {string} */
                    cumulativeAverageDirection: "first_observation" | "improved" | "declined" | "unchanged";
                    displayName: string;
                }[];
                ownerMemberId: string;
            };
            matchId: string;
            /** @constant */
            schemaVersion: 2;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
            inclusion: {
                sourceMatchRevision: string;
                /** @constant */
                status: "included";
            };
        } | {
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
            inclusion: {
                /** @enum {string} */
                status: "match_changed_since_artifact" | "not_in_artifact" | "not_in_scope";
            };
            match: null;
            matchId: string;
            /** @constant */
            schemaVersion: 2;
            scope: {
                /** @constant */
                kind: "overall";
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                seasonMasterId: string;
                displayName: string;
            };
        };
        /** SeriesAnalysisOptionsResponse */
        SeriesAnalysisOptionsResponse: {
            /**
             * Format: int32
             * @enum {integer}
             */
            schemaVersion: 1;
            defaultGameTitleId: string | null;
            titles: components["schemas"]["SeriesAnalysisTitleOptionResponse"][];
        };
        SeriesAnalysisOutlookExamplesResponse: {
            /** @constant */
            schemaVersion: 1;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            };
            source: {
                gameTitleId: string;
                titleMatchCount: number;
            };
            memberId: string;
            examples: {
                /** @enum {string} */
                status: "available" | "insufficient";
                types: {
                    rankCounts: [
                        number,
                        number,
                        number,
                        number
                    ];
                    window: {
                        averageRank: number;
                        period: {
                            endMatchId: string;
                            endSequence: number;
                            endedAt: string;
                            startMatchId: string;
                            startSequence: number;
                            startedAt: string;
                        };
                        rankSum: number;
                        windowSize: number;
                    };
                }[];
            };
            displayName: string;
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        };
        /** Series Analysis Outlook Summary Resource v1 */
        SeriesAnalysisOutlookSummaryResponse: {
            bestWindows: {
                memberId: string;
                /** @enum {string} */
                status: "available" | "insufficient";
                window: null | {
                    averageRank: number;
                    period: {
                        endMatchId: string;
                        endSequence: number;
                        endedAt: string;
                        startMatchId: string;
                        startSequence: number;
                        startedAt: string;
                    };
                    rankSum: number;
                    windowSize: number;
                };
                windowSize: number;
                displayName: string;
            }[];
            period: null | {
                endMatchId: string;
                endSequence: number;
                endedAt: string;
                startMatchId: string;
                startSequence: number;
                startedAt: string;
            };
            players: {
                averageRank: number;
                memberId: string;
                rankSum: number;
                displayName: string;
            }[];
            /** @enum {string} */
            qualityStatus: "ok" | "reference" | "no_target";
            recent: {
                jointRanks: {
                    memberAId: string;
                    memberBId: string;
                    rankCounts: [
                        [
                            number,
                            number,
                            number,
                            number
                        ],
                        [
                            number,
                            number,
                            number,
                            number
                        ],
                        [
                            number,
                            number,
                            number,
                            number
                        ],
                        [
                            number,
                            number,
                            number,
                            number
                        ]
                    ];
                }[];
                matchCount: number;
                period: null | {
                    endMatchId: string;
                    endSequence: number;
                    endedAt: string;
                    startMatchId: string;
                    startSequence: number;
                    startedAt: string;
                };
                players: {
                    averageRank: number;
                    memberId: string;
                    rankCounts: [
                        number,
                        number,
                        number,
                        number
                    ];
                    rankSum: number;
                    displayName: string;
                }[];
                /** @enum {string} */
                qualityStatus: "ok" | "reference" | "no_target";
            };
            /** @constant */
            schemaVersion: 1;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            source: {
                gameTitleId: string;
                titleMatchCount: number;
            };
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        };
        SeriesAnalysisOutlookWindowResponse: {
            /** @constant */
            schemaVersion: 1;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            };
            source: {
                gameTitleId: string;
                titleMatchCount: number;
            };
            memberId: string;
            windowSize: number;
            /** @enum {string} */
            status: "available" | "insufficient";
            window: {
                averageRank: number;
                period: {
                    endMatchId: string;
                    endSequence: number;
                    endedAt: string;
                    startMatchId: string;
                    startSequence: number;
                    startedAt: string;
                };
                rankSum: number;
                windowSize: number;
            } | null;
            displayName: string;
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        };
        /** SeriesAnalysisRecalculationAcceptedResponse */
        SeriesAnalysisRecalculationAcceptedResponse: {
            /**
             * Format: int32
             * @enum {integer}
             */
            schemaVersion: 1;
            requestId: string;
            acceptedAt: string;
            /** Format: int32 */
            targetCount: number;
            campaign: {
                campaignId: string;
                /** @enum {string} */
                status: "expanding";
            } | null;
            target: {
                gameTitleId: string;
                jobId: string | null;
                /** @enum {string} */
                requestDisposition: "coalesced_into_queued_job" | "created_job" | "forced_run_reserved";
            } | null;
        };
        /** SeriesAnalysisRecalculationRequest */
        SeriesAnalysisRecalculationRequest: {
            gameTitleId: string;
        };
        SeriesAnalysisReviewV3Response: {
            /** @constant */
            schemaVersion: 8;
            scope: {
                /** @constant */
                kind: "overall";
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season";
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            } | {
                /** @constant */
                kind: "map";
                mapMasterId: string;
                matchCount: number;
                displayName: string;
            } | {
                /** @constant */
                kind: "season_map";
                mapMasterId: string;
                matchCount: number;
                seasonMasterId: string;
                displayName: string;
            };
            players: {
                memberId: string;
                /** @enum {string} */
                status: "ready" | "not_generated" | "unsupported" | "reserved" | "generating" | "failed" | "budget_shortfall";
                current: {
                    readingId: string;
                    answer: {
                        headline: string;
                        observation: string;
                        mechanism: string;
                        reasoning: string;
                        alternative: string;
                        question: string;
                        limitations: string;
                        check: string;
                        /** @enum {string} */
                        status: "proposal";
                        /** @enum {string} */
                        presentation: "single" | "branch" | "tradeoff" | "list";
                        actions: {
                            when: string;
                            goal: string;
                            choose: string;
                            benefit: string;
                            concession: string;
                            watch: string;
                            switch: string;
                            refs: string[];
                        }[];
                        evidence: string[];
                    } | {
                        hold: string;
                        check: string;
                        /** @enum {string} */
                        status: "hold";
                        holdRefs: string[];
                    };
                    citations: {
                        id: string;
                        label: string;
                        comparison: string;
                        unit: string;
                        groups: {
                            label: string;
                            count: number;
                            mean: number | null;
                        }[];
                        examples: {
                            /** @enum {string} */
                            kind: "support" | "counter";
                            matchId: string;
                            matchIndex: number;
                            playedAt: string;
                            rank: number;
                            value: number;
                            opponentRank: number | null;
                            opponentValue: number | null;
                        }[];
                        figure?: {
                            metrics: {
                                /** @enum {string} */
                                metric: "R" | "D" | "M" | "S";
                                /** @enum {string} */
                                decision: "selected" | "tie_break" | "weaker" | "non_positive" | "below_threshold";
                                favorable: number;
                                tied: number;
                                unfavorable: number;
                            }[];
                            revenueRanks: {
                                rank: number;
                                counts: number[];
                            }[];
                        };
                    }[];
                } | null;
                previous: {
                    artifact: {
                        algorithmVersion: string;
                        artifactId: string;
                        /** @constant */
                        artifactSchemaVersion: 16;
                        gameTitleId: string;
                        inputRevision: string;
                        publishedAt: string;
                        radarBasisCreatedAt: string | null;
                        radarBasisAppliedAt: string | null;
                    };
                    matchCount: number;
                    reading: {
                        readingId: string;
                        answer: {
                            headline: string;
                            observation: string;
                            mechanism: string;
                            reasoning: string;
                            alternative: string;
                            question: string;
                            limitations: string;
                            check: string;
                            /** @enum {string} */
                            status: "proposal";
                            /** @enum {string} */
                            presentation: "single" | "branch" | "tradeoff" | "list";
                            actions: {
                                when: string;
                                goal: string;
                                choose: string;
                                benefit: string;
                                concession: string;
                                watch: string;
                                switch: string;
                                refs: string[];
                            }[];
                            evidence: string[];
                        } | {
                            hold: string;
                            check: string;
                            /** @enum {string} */
                            status: "hold";
                            holdRefs: string[];
                        };
                        citations: {
                            id: string;
                            label: string;
                            comparison: string;
                            unit: string;
                            groups: {
                                label: string;
                                count: number;
                                mean: number | null;
                            }[];
                            examples: {
                                /** @enum {string} */
                                kind: "support" | "counter";
                                matchId: string;
                                matchIndex: number;
                                playedAt: string;
                                rank: number;
                                value: number;
                                opponentRank: number | null;
                                opponentValue: number | null;
                            }[];
                            figure?: {
                                metrics: {
                                    /** @enum {string} */
                                    metric: "R" | "D" | "M" | "S";
                                    /** @enum {string} */
                                    decision: "selected" | "tie_break" | "weaker" | "non_positive" | "below_threshold";
                                    favorable: number;
                                    tied: number;
                                    unfavorable: number;
                                }[];
                                revenueRanks: {
                                    rank: number;
                                    counts: number[];
                                }[];
                            };
                        }[];
                    };
                } | null;
                displayName: string;
            }[];
            artifact: {
                algorithmVersion: string;
                artifactId: string;
                /** @constant */
                artifactSchemaVersion: 16;
                gameTitleId: string;
                inputRevision: string;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            };
        };
        /** SeriesAnalysisScopeStatusResponse */
        SeriesAnalysisScopeStatusResponse: {
            /**
             * Format: int32
             * @enum {integer}
             */
            schemaVersion: 1;
            gameTitleId: string;
            artifactId: string | null;
            seasonMasterId: string | null;
            mapMasterId: string | null;
            seasonName: string | null;
            mapName: string | null;
            /** @enum {string} */
            state: "available" | "empty" | "awaiting_analysis" | "invalid";
            invalidFields: string[];
            currentHasMatches: boolean;
            publishedHasMatches: boolean | null;
        };
        /** SeriesAnalysisSeasonMapPairResponse */
        SeriesAnalysisSeasonMapPairResponse: {
            seasonMasterId: string;
            mapMasterId: string;
        };
        /** SeriesAnalysisSeasonOptionResponse */
        SeriesAnalysisSeasonOptionResponse: {
            seasonMasterId: string;
            displayName: string;
        };
        /** SeriesAnalysisStatusResponse */
        SeriesAnalysisStatusResponse: {
            /**
             * Format: int32
             * @enum {integer}
             */
            schemaVersion: 1;
            gameTitleId: string;
            desired: components["schemas"]["SeriesAnalysisDesiredResponse"];
            /** @enum {string} */
            artifactFreshness: "current" | "stale" | "unavailable";
            currentArtifact: {
                artifactId: string;
                gameTitleId: string;
                inputRevision: string;
                algorithmVersion: string;
                /** Format: int32 */
                artifactSchemaVersion: number;
                publishedAt: string;
                radarBasisCreatedAt: string | null;
                radarBasisAppliedAt: string | null;
            } | null;
            calculation: {
                /** @enum {string} */
                status: "queued" | "running" | "succeeded" | "failed" | "timed_out";
                /** @enum {string} */
                trigger: "manual" | "artifact_schema_update" | "algorithm_update" | "initial_backfill" | "match_mutation" | "achievement_mutation";
                requestedAt: string;
                startedAt: string | null;
                finishedAt: string | null;
            } | null;
        };
        /** SeriesAnalysisTitleOptionResponse */
        SeriesAnalysisTitleOptionResponse: {
            gameTitleId: string;
            displayName: string;
            /** Format: int64 */
            confirmedMatchCount: number;
            seasons: components["schemas"]["SeriesAnalysisSeasonOptionResponse"][];
            maps: components["schemas"]["SeriesAnalysisMapOptionResponse"][];
            seasonMapPairs: components["schemas"]["SeriesAnalysisSeasonMapPairResponse"][];
        };
        /** SeriesInsightAccepted */
        SeriesInsightAccepted: {
            requestId: string;
            /** @enum {string} */
            status: "ready" | "waiting";
        };
        /** SeriesInsightBatch */
        SeriesInsightBatch: {
            /** @enum {string} */
            status: "preparing" | "running" | "succeeded" | "partial" | "failed" | "insufficient" | "cancelled";
            /** Format: int32 */
            targets: number;
            /** Format: int64 */
            requiredMicros: number;
            /** Format: int64 */
            availableMicros?: number;
            /** Format: int32 */
            succeeded: number;
            /** Format: int32 */
            failed: number;
            /** Format: int32 */
            inProgress: number;
            /** Format: int32 */
            cancelled: number;
            /** Format: int32 */
            unknown: number;
        };
        /** SeriesInsightBudget */
        SeriesInsightBudget: {
            month: string;
            /** Format: int64 */
            limitMicros: number;
            /** Format: int64 */
            reservedMicros: number;
            /** Format: int64 */
            spentMicros: number;
            /** Format: int64 */
            availableMicros: number;
        };
        /** SeriesInsightCharge */
        SeriesInsightCharge: {
            attemptRef: string;
            gameTitleName?: string;
            memberName?: string;
            /** @enum {string} */
            scopeKind: "overall" | "season" | "map" | "season_map" | "other";
            seasonName?: string;
            mapName?: string;
            /** Format: date-time */
            sentAt: string;
            month: string;
            /** Format: int64 */
            maxMicros: number;
            /** @enum {string} */
            cause: "timeout" | "unconfirmed" | "amount_mismatch" | "other";
            original?: components["schemas"]["SeriesInsightDecision"];
            correction?: components["schemas"]["SeriesInsightDecision"];
        };
        /** SeriesInsightControls */
        SeriesInsightControls: {
            version?: string;
            ocrEnabled: boolean;
            manualEnabled: boolean;
            dispatchEnabled: boolean;
            readingEnabled: boolean;
        };
        /** SeriesInsightControlsRequest */
        SeriesInsightControlsRequest: {
            gameTitleId: string;
            expectedVersion?: string;
            ocrEnabled: boolean;
            manualEnabled: boolean;
            dispatchEnabled: boolean;
            readingEnabled: boolean;
            confirmUpgrade?: boolean;
        };
        /** SeriesInsightDecision */
        SeriesInsightDecision: {
            /** @enum {string} */
            basis: "no_delivery" | "usage" | "maximum";
            /** Format: int64 */
            amountMicros: number;
            /** @enum {string} */
            reasonCode: "provider_not_received" | "provider_usage" | "billing_record" | "records_inconclusive" | "records_unavailable" | "other";
            /** Format: date-time */
            decidedAt: string;
            decidedBy?: string;
        };
        /** SeriesInsightEstimate */
        SeriesInsightEstimate: {
            quote: string;
            /** Format: int32 */
            targets: number;
            /** Format: int64 */
            maxMicros: number;
            /** Format: int64 */
            shortfallMicros: number;
        };
        /** SeriesInsightOverview */
        SeriesInsightOverview: {
            controls: components["schemas"]["SeriesInsightControls"];
            supported: boolean;
            /** Format: int32 */
            targets: number;
            /** Format: int32 */
            reusable: number;
            /** Format: int32 */
            inProgress: number;
            fill: components["schemas"]["SeriesInsightEstimate"];
            rebuild: components["schemas"]["SeriesInsightEstimate"];
            budget: components["schemas"]["SeriesInsightBudget"];
            /** Format: int32 */
            pendingRequests: number;
            /** Format: int32 */
            unknown: number;
            /** Format: int32 */
            blockingUnknown: number;
            /** @enum {string} */
            analysisStatus: "current" | "updating" | "unavailable";
            /** @enum {string} */
            latestRequestStatus?: "waiting" | "ready" | "attached" | "reconfirm" | "failed" | "cancelled";
            latestBatch?: components["schemas"]["SeriesInsightBatch"];
            rebuildPending: boolean;
            upgradeAvailable?: boolean;
        };
        /** SeriesInsightRequest */
        SeriesInsightRequest: {
            gameTitleId: string;
            /** @enum {string} */
            mode: "fill" | "rebuild";
            quote: string;
            /** Format: int32 */
            confirmedTargets: number;
            /** Format: int64 */
            confirmedMaxMicros: number;
            confirmRebuild: boolean;
        };
        /** SeriesInsightReservationEstimate */
        SeriesInsightReservationEstimate: {
            available: boolean;
            /** Format: int32 */
            targets: number;
            /** Format: int64 */
            maxMicros: number;
            pendingReservation: boolean;
            generating: boolean;
        };
        /** SeriesInsightSettlementPage */
        SeriesInsightSettlementPage: {
            /** @enum {string} */
            state: "unknown" | "estimated" | "resolved";
            items: components["schemas"]["SeriesInsightCharge"][];
            next?: string;
        };
        /** SeriesInsightSettlementReceipt */
        SeriesInsightSettlementReceipt: {
            attemptRef: string;
            month: string;
            /** @enum {string} */
            action: "resolve" | "correct";
            /** @enum {string} */
            basis: "no_delivery" | "usage" | "maximum";
            /** Format: int64 */
            amountMicros: number;
            /** @enum {string} */
            reasonCode: "provider_not_received" | "provider_usage" | "billing_record" | "records_inconclusive" | "records_unavailable";
            /** Format: date-time */
            decidedAt: string;
        };
        /** SeriesInsightSettlementRequest */
        SeriesInsightSettlementRequest: {
            attemptRef: string;
            /** @enum {string} */
            action: "resolve" | "correct";
            /** @enum {string} */
            basis: "no_delivery" | "usage" | "maximum";
            /** Format: int64 */
            amountMicros: number;
            /** @enum {string} */
            reasonCode: "provider_not_received" | "provider_usage" | "billing_record" | "records_inconclusive" | "records_unavailable";
        };
        /** SeriesPlayerRadarAchievementCurveRequest */
        SeriesPlayerRadarAchievementCurveRequest: {
            pointThresholds: number[];
        };
        /** SeriesPlayerRadarManualAxisRequest */
        SeriesPlayerRadarManualAxisRequest: {
            /** @enum {string} */
            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
            thresholds?: number[];
        };
        /** SeriesPlayerRadarManualInputRequest */
        SeriesPlayerRadarManualInputRequest: {
            axes?: components["schemas"]["SeriesPlayerRadarManualAxisRequest"][];
            achievementCurve?: components["schemas"]["SeriesPlayerRadarAchievementCurveRequest"];
        };
        /** SeriesPlayerRadarOperationRequest */
        SeriesPlayerRadarOperationRequest: {
            gameTitleId: string;
            /** @enum {string} */
            kind: "candidate" | "manual" | "preview" | "apply" | "withdraw" | "restore" | "acknowledge" | "retry";
            candidateId?: string;
            previewId?: string;
            expectedCurrentBasisId?: string | null;
            /** @description Required for retry. For withdraw, optionally identifies this actor's manual creation operation; guarded withdrawal refuses any candidate with an accepted apply operation. */
            originOperationId?: string;
            evidenceKey?: string;
            expectedCandidateId?: string | null;
            sourceBasisId?: string;
            sourceCandidateId?: string | null;
            manualInput?: components["schemas"]["SeriesPlayerRadarManualInputRequest"];
        };
        /** SeriesPlayerRadarOperationResponse */
        SeriesPlayerRadarOperationResponse: {
            /**
             * Format: int32
             * @enum {integer}
             */
            schemaVersion: 1;
            operationId: string;
            gameTitleId: string;
            /** @enum {string} */
            kind: "candidate" | "manual" | "preview" | "apply" | "withdraw" | "restore" | "acknowledge" | "retry";
            /** @enum {string} */
            status: "pending" | "running" | "succeeded" | "failed" | "withdrawn";
            candidateId: string | null;
            previewId: string | null;
            basisId: string | null;
            originOperationId: string | null;
            safeFailureCode: string | null;
            requestedAt: string;
            finishedAt: string | null;
        };
        SeriesPlayerRadarPreviewResponse: {
            /** @constant */
            schemaVersion: 1;
            gameTitleId: string;
            previewId: string;
            candidateId: string;
            inputRevision: string;
            currentInputRevision: string;
            beforeBasisId: string | null;
            candidateBasisId: string | null;
            /** @enum {string} */
            status: "pending" | "ready" | "stale" | "failed" | "invalid";
            createdAt: string;
            scope: {
                /** @enum {string} */
                kind: "overall" | "season" | "map" | "season_map";
                key: string;
                seasonMasterId: string | null;
                mapMasterId: string | null;
                displayName: string;
                /** @enum {string} */
                state: "available" | "empty" | "awaiting_analysis";
            };
            before: {
                basisChecksum: null | string;
                /** @constant */
                definitionVersion: "player-radar-six-axes-v1";
                /** @constant */
                methodVersion: "player-radar-spread-v1";
                players: {
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        }
                    ];
                    memberId: string;
                }[];
                sample: {
                    firstMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    heldEventCount: number;
                    lastMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    mapCounts: {
                        mapMasterId: string;
                        matchCount: number;
                    }[];
                    matchCount: number;
                    /** @enum {string} */
                    quality: "no_target" | "insufficient" | "reference" | "standard";
                };
            } | null;
            after: {
                basisChecksum: null | string;
                /** @constant */
                definitionVersion: "player-radar-six-axes-v1";
                /** @constant */
                methodVersion: "player-radar-spread-v1";
                players: {
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            rawValue: null | number;
                            /** @enum {string} */
                            sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                            score: null | number;
                            scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                        }
                    ];
                    memberId: string;
                }[];
                sample: {
                    firstMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    heldEventCount: number;
                    lastMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    mapCounts: {
                        mapMasterId: string;
                        matchCount: number;
                    }[];
                    matchCount: number;
                    /** @enum {string} */
                    quality: "no_target" | "insufficient" | "reference" | "standard";
                };
            } | null;
            beforeAchievements: {
                achievementCurve: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
                summary: {
                    mapMasterId: null | string;
                    players: [
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        }
                    ];
                    totalPoints: number;
                };
            } | null;
            afterAchievements: {
                achievementCurve: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
                summary: {
                    mapMasterId: null | string;
                    players: [
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                            score: null | number;
                        }
                    ];
                    totalPoints: number;
                };
            } | null;
        };
        SeriesPlayerRadarRevisionDetailResponse: {
            /** @constant */
            schemaVersion: 1;
            revision: components["schemas"]["SeriesPlayerRadarRevisionResponse"];
            beforeBasis: ({
                achievementCurve?: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
                achievementGenerationSource?: {
                    /** @constant */
                    methodVersion: "achievement-points-spread-v1";
                    players: [
                        {
                            earnedPoints: number;
                            memberId: string;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                        }
                    ];
                    totalPoints: number;
                };
                axes: [
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    }
                ];
                /** @constant */
                definitionVersion: "player-radar-six-axes-v1";
                /** @constant */
                methodVersion: "player-radar-spread-v1";
                source: {
                    firstMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    gameTitleId: string;
                    heldEventCount: number;
                    lastMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    mapCounts: {
                        mapMasterId: string;
                        matchCount: number;
                    }[];
                    mapMasterIds: string[];
                    matchCount: number;
                    sourceChecksum: string;
                };
                /** @constant */
                windowSize: 20;
                /** @constant */
                windowStride: 1;
            } | {
                achievementCurve?: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
                axes: [
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    }
                ];
                /** @constant */
                definitionVersion: "player-radar-six-axes-v1";
                manual: {
                    monitoringSource: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    sourceBasisId: string;
                    sourceCandidateId: null | string;
                };
                /** @constant */
                methodVersion: "player-radar-spread-v1";
                source: {
                    firstMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    gameTitleId: string;
                    heldEventCount: number;
                    lastMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    mapCounts: {
                        mapMasterId: string;
                        matchCount: number;
                    }[];
                    mapMasterIds: string[];
                    matchCount: number;
                    sourceChecksum: string;
                };
                /** @constant */
                windowSize: 20;
                /** @constant */
                windowStride: 1;
            }) | null;
            /** Series Player Radar Basis v1 */
            afterBasis: {
                achievementCurve?: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
                achievementGenerationSource?: {
                    /** @constant */
                    methodVersion: "achievement-points-spread-v1";
                    players: [
                        {
                            earnedPoints: number;
                            memberId: string;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                        },
                        {
                            earnedPoints: number;
                            memberId: string;
                        }
                    ];
                    totalPoints: number;
                };
                axes: [
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: number;
                        q10: number;
                        q90: number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    }
                ];
                /** @constant */
                definitionVersion: "player-radar-six-axes-v1";
                /** @constant */
                methodVersion: "player-radar-spread-v1";
                source: {
                    firstMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    gameTitleId: string;
                    heldEventCount: number;
                    lastMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    mapCounts: {
                        mapMasterId: string;
                        matchCount: number;
                    }[];
                    mapMasterIds: string[];
                    matchCount: number;
                    sourceChecksum: string;
                };
                /** @constant */
                windowSize: 20;
                /** @constant */
                windowStride: 1;
            } | {
                achievementCurve?: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
                axes: [
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    },
                    {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        median: null | number;
                        q10: null | number;
                        q90: null | number;
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    }
                ];
                /** @constant */
                definitionVersion: "player-radar-six-axes-v1";
                manual: {
                    monitoringSource: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    sourceBasisId: string;
                    sourceCandidateId: null | string;
                };
                /** @constant */
                methodVersion: "player-radar-spread-v1";
                source: {
                    firstMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    gameTitleId: string;
                    heldEventCount: number;
                    lastMatch: null | {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    mapCounts: {
                        mapMasterId: string;
                        matchCount: number;
                    }[];
                    mapMasterIds: string[];
                    matchCount: number;
                    sourceChecksum: string;
                };
                /** @constant */
                windowSize: 20;
                /** @constant */
                windowStride: 1;
            };
            beforeAchievementCurve: ({
                thresholds: [
                    number,
                    number,
                    number,
                    number,
                    number
                ];
            } | {
                pointThresholds: [
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number
                ];
            } | {
                /** @enum {string} */
                unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
            }) | null;
            afterAchievementCurve: {
                thresholds: [
                    number,
                    number,
                    number,
                    number,
                    number
                ];
            } | {
                pointThresholds: [
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number,
                    number
                ];
            } | {
                /** @enum {string} */
                unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
            };
        };
        SeriesPlayerRadarRevisionListResponse: {
            /** @constant */
            schemaVersion: 1;
            items: components["schemas"]["SeriesPlayerRadarRevisionResponse"][];
            nextCursor: string | null;
        };
        SeriesPlayerRadarStateResponse: {
            /** @constant */
            schemaVersion: 1;
            gameTitleId: string;
            inputRevision: string;
            generation: string;
            currentBasis: {
                basisId: string;
                checksum: string;
                createdAt: string;
                appliedAt: string | null;
                sourceInputRevision: string;
                /** Series Player Radar Basis v1 */
                basis: {
                    achievementCurve?: {
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        pointThresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        /** @enum {string} */
                        unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                    };
                    achievementGenerationSource?: {
                        /** @constant */
                        methodVersion: "achievement-points-spread-v1";
                        players: [
                            {
                                earnedPoints: number;
                                memberId: string;
                            },
                            {
                                earnedPoints: number;
                                memberId: string;
                            },
                            {
                                earnedPoints: number;
                                memberId: string;
                            },
                            {
                                earnedPoints: number;
                                memberId: string;
                            }
                        ];
                        totalPoints: number;
                    };
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        }
                    ];
                    /** @constant */
                    definitionVersion: "player-radar-six-axes-v1";
                    /** @constant */
                    methodVersion: "player-radar-spread-v1";
                    source: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    /** @constant */
                    windowSize: 20;
                    /** @constant */
                    windowStride: 1;
                } | {
                    achievementCurve?: {
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        pointThresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        /** @enum {string} */
                        unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                    };
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        }
                    ];
                    /** @constant */
                    definitionVersion: "player-radar-six-axes-v1";
                    manual: {
                        monitoringSource: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        sourceBasisId: string;
                        sourceCandidateId: null | string;
                    };
                    /** @constant */
                    methodVersion: "player-radar-spread-v1";
                    source: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    /** @constant */
                    windowSize: 20;
                    /** @constant */
                    windowStride: 1;
                };
                achievementCurve: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
            } | null;
            previousBasis: {
                basisId: string;
                checksum: string;
                createdAt: string;
                appliedAt: string | null;
                sourceInputRevision: string;
                /** Series Player Radar Basis v1 */
                basis: {
                    achievementCurve?: {
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        pointThresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        /** @enum {string} */
                        unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                    };
                    achievementGenerationSource?: {
                        /** @constant */
                        methodVersion: "achievement-points-spread-v1";
                        players: [
                            {
                                earnedPoints: number;
                                memberId: string;
                            },
                            {
                                earnedPoints: number;
                                memberId: string;
                            },
                            {
                                earnedPoints: number;
                                memberId: string;
                            },
                            {
                                earnedPoints: number;
                                memberId: string;
                            }
                        ];
                        totalPoints: number;
                    };
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: number;
                            q10: number;
                            q90: number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        }
                    ];
                    /** @constant */
                    definitionVersion: "player-radar-six-axes-v1";
                    /** @constant */
                    methodVersion: "player-radar-spread-v1";
                    source: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    /** @constant */
                    windowSize: 20;
                    /** @constant */
                    windowStride: 1;
                } | {
                    achievementCurve?: {
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        pointThresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        /** @enum {string} */
                        unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                    };
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        }
                    ];
                    /** @constant */
                    definitionVersion: "player-radar-six-axes-v1";
                    manual: {
                        monitoringSource: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        sourceBasisId: string;
                        sourceCandidateId: null | string;
                    };
                    /** @constant */
                    methodVersion: "player-radar-spread-v1";
                    source: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    /** @constant */
                    windowSize: 20;
                    /** @constant */
                    windowStride: 1;
                };
                achievementCurve: {
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                };
            } | null;
            candidate: {
                candidateId: string;
                /** @enum {string} */
                status: "pending" | "ready" | "unavailable" | "invalid" | "withdrawn" | "applied" | "failed";
                basisId: string | null;
                sourceInputRevision: string | null;
                safeFailureCode: string | null;
                createdAt: string;
                updatedAt: string;
                result: {
                    achievementGeneration?: {
                        median: null | number;
                        pointThresholds: null | [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                        q10: null | number;
                        q90: null | number;
                        source: {
                            /** @constant */
                            methodVersion: "achievement-points-spread-v1";
                            players: [
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                }
                            ];
                            totalPoints: number;
                        };
                        unavailableReason: null | ("no_target" | "degenerate_distribution");
                    };
                    axes: [
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: null | [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                            unavailableReasons: ("insufficient_matches" | "insufficient_events" | "degenerate_distribution")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: null | [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                            unavailableReasons: ("insufficient_matches" | "insufficient_events" | "degenerate_distribution")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: null | [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                            unavailableReasons: ("insufficient_matches" | "insufficient_events" | "degenerate_distribution")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: null | [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                            unavailableReasons: ("insufficient_matches" | "insufficient_events" | "degenerate_distribution")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: null | [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                            unavailableReasons: ("insufficient_matches" | "insufficient_events" | "degenerate_distribution")[];
                        },
                        {
                            /** @enum {string} */
                            axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                            median: null | number;
                            q10: null | number;
                            q90: null | number;
                            thresholds: null | [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                            unavailableReasons: ("insufficient_matches" | "insufficient_events" | "degenerate_distribution")[];
                        }
                    ];
                    basis: null | ({
                        achievementCurve?: {
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            pointThresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            /** @enum {string} */
                            unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                        };
                        achievementGenerationSource?: {
                            /** @constant */
                            methodVersion: "achievement-points-spread-v1";
                            players: [
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                }
                            ];
                            totalPoints: number;
                        };
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            }
                        ];
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        source: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        /** @constant */
                        windowSize: 20;
                        /** @constant */
                        windowStride: 1;
                    } | {
                        achievementCurve?: {
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            pointThresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            /** @enum {string} */
                            unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                        };
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            }
                        ];
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        manual: {
                            monitoringSource: {
                                firstMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                gameTitleId: string;
                                heldEventCount: number;
                                lastMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                mapCounts: {
                                    mapMasterId: string;
                                    matchCount: number;
                                }[];
                                mapMasterIds: string[];
                                matchCount: number;
                                sourceChecksum: string;
                            };
                            sourceBasisId: string;
                            sourceCandidateId: null | string;
                        };
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        source: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        /** @constant */
                        windowSize: 20;
                        /** @constant */
                        windowStride: 1;
                    });
                    sourceSummary: {
                        firstMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        gameTitleId: string;
                        heldEventCount: number;
                        lastMatch: null | {
                            heldEventId: string;
                            matchId: string;
                            matchNoInEvent: number;
                            playedAt: string;
                        };
                        mapCounts: {
                            mapMasterId: string;
                            matchCount: number;
                        }[];
                        mapMasterIds: string[];
                        matchCount: number;
                        sourceChecksum: string;
                    };
                    valuesPerAxis: number;
                    windowCount: number;
                } | null;
                latestPreview: {
                    previewId: string;
                    beforeBasisId: string | null;
                    inputRevision: string;
                    /** @enum {string} */
                    status: "pending" | "ready" | "stale" | "failed";
                    createdAt: string;
                } | null;
                /** @enum {string} */
                originKind: "generated" | "manual" | "restore";
                manualInput: {
                    axes: {
                        /** @enum {string} */
                        axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                        thresholds: number[];
                    }[];
                    achievementCurve?: {
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        pointThresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        /** @enum {string} */
                        unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                    };
                } | null;
                achievementCurve: ({
                    thresholds: [
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    pointThresholds: [
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number,
                        number
                    ];
                } | {
                    /** @enum {string} */
                    unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                }) | null;
                sourceBasisId: string | null;
                sourceCandidateId: string | null;
                sourceBasis: {
                    basisId: string;
                    checksum: string;
                    createdAt: string;
                    appliedAt: string | null;
                    sourceInputRevision: string;
                    /** Series Player Radar Basis v1 */
                    basis: {
                        achievementCurve?: {
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            pointThresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            /** @enum {string} */
                            unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                        };
                        achievementGenerationSource?: {
                            /** @constant */
                            methodVersion: "achievement-points-spread-v1";
                            players: [
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                },
                                {
                                    earnedPoints: number;
                                    memberId: string;
                                }
                            ];
                            totalPoints: number;
                        };
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: number;
                                q10: number;
                                q90: number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            }
                        ];
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        source: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        /** @constant */
                        windowSize: 20;
                        /** @constant */
                        windowStride: 1;
                    } | {
                        achievementCurve?: {
                            thresholds: [
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            pointThresholds: [
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number,
                                number
                            ];
                        } | {
                            /** @enum {string} */
                            unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                        };
                        axes: [
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            },
                            {
                                /** @enum {string} */
                                axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                median: null | number;
                                q10: null | number;
                                q90: null | number;
                                thresholds: [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number
                                ];
                            }
                        ];
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        manual: {
                            monitoringSource: {
                                firstMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                gameTitleId: string;
                                heldEventCount: number;
                                lastMatch: null | {
                                    heldEventId: string;
                                    matchId: string;
                                    matchNoInEvent: number;
                                    playedAt: string;
                                };
                                mapCounts: {
                                    mapMasterId: string;
                                    matchCount: number;
                                }[];
                                mapMasterIds: string[];
                                matchCount: number;
                                sourceChecksum: string;
                            };
                            sourceBasisId: string;
                            sourceCandidateId: null | string;
                        };
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        source: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            gameTitleId: string;
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            mapMasterIds: string[];
                            matchCount: number;
                            sourceChecksum: string;
                        };
                        /** @constant */
                        windowSize: 20;
                        /** @constant */
                        windowStride: 1;
                    };
                    achievementCurve: {
                        thresholds: [
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        pointThresholds: [
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number,
                            number
                        ];
                    } | {
                        /** @enum {string} */
                        unavailableReason: "basis_unavailable" | "no_target" | "degenerate_distribution";
                    };
                } | null;
                savedBy: {
                    accountId: string;
                    displayName: string | null;
                } | null;
            } | null;
            operations: {
                /**
                 * Format: int32
                 * @enum {integer}
                 */
                schemaVersion: 1;
                operationId: string;
                gameTitleId: string;
                /** @enum {string} */
                kind: "candidate" | "manual" | "preview" | "apply" | "withdraw" | "restore" | "acknowledge" | "retry";
                /** @enum {string} */
                status: "pending" | "running" | "succeeded" | "failed" | "withdrawn";
                candidateId: string | null;
                previewId: string | null;
                basisId: string | null;
                originOperationId: string | null;
                safeFailureCode: string | null;
                requestedAt: string;
                finishedAt: string | null;
            }[];
            monitor: {
                completedWindowCount: number;
                evaluatedHeldEventCount: number;
                evaluatedMatchCount: number;
                latestWindows: {
                    evaluation: {
                        basisChecksum: null | string;
                        /** @constant */
                        definitionVersion: "player-radar-six-axes-v1";
                        /** @constant */
                        methodVersion: "player-radar-spread-v1";
                        players: {
                            axes: [
                                {
                                    /** @enum {string} */
                                    axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                    rawValue: null | number;
                                    /** @enum {string} */
                                    sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                    score: null | number;
                                    scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                },
                                {
                                    /** @enum {string} */
                                    axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                    rawValue: null | number;
                                    /** @enum {string} */
                                    sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                    score: null | number;
                                    scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                },
                                {
                                    /** @enum {string} */
                                    axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                    rawValue: null | number;
                                    /** @enum {string} */
                                    sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                    score: null | number;
                                    scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                },
                                {
                                    /** @enum {string} */
                                    axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                    rawValue: null | number;
                                    /** @enum {string} */
                                    sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                    score: null | number;
                                    scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                },
                                {
                                    /** @enum {string} */
                                    axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                    rawValue: null | number;
                                    /** @enum {string} */
                                    sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                    score: null | number;
                                    scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                },
                                {
                                    /** @enum {string} */
                                    axisId: "averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90";
                                    rawValue: null | number;
                                    /** @enum {string} */
                                    sampleQuality: "no_target" | "insufficient" | "reference" | "standard";
                                    score: null | number;
                                    scoreUnavailableReasons: ("no_target" | "insufficient_matches" | "basis_unavailable")[];
                                }
                            ];
                            memberId: string;
                        }[];
                        sample: {
                            firstMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            heldEventCount: number;
                            lastMatch: null | {
                                heldEventId: string;
                                matchId: string;
                                matchNoInEvent: number;
                                playedAt: string;
                            };
                            mapCounts: {
                                mapMasterId: string;
                                matchCount: number;
                            }[];
                            matchCount: number;
                            /** @enum {string} */
                            quality: "no_target" | "insufficient" | "reference" | "standard";
                        };
                    };
                    firstMatch: {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                    lastMatch: {
                        heldEventId: string;
                        matchId: string;
                        matchNoInEvent: number;
                        playedAt: string;
                    };
                }[];
                pendingMatchCount: number;
                postSourceMatchCount: number;
                reasons: {
                    axisIds: ("averageRank" | "revenueP90" | "revenueAverage" | "totalAssetsP10" | "totalAssetsMedian" | "totalAssetsP90")[];
                    evidenceChecksum: string;
                    /** @enum {string} */
                    kind: "initial_basis_eligible" | "source_changed" | "new_map" | "high_score_concentration";
                    mapMasterIds: string[];
                }[];
                /** @enum {string} */
                status: "basis_unavailable" | "insufficient_matches" | "insufficient_events" | "ready";
            } | null;
            acknowledgedEvidenceKeys: string[];
            eligibility: {
                matchCount: number;
                heldEventCount: number;
            };
        };
        /** UpdateAchievementRequest */
        UpdateAchievementRequest: {
            name: string;
            notes: string;
            /** Format: int32 */
            stars: number;
            expectedVersion: string;
        };
        /** UpdateGameTitleRequest */
        UpdateGameTitleRequest: {
            name: string;
            layoutFamily: string;
        };
        /** UpdateLoginAccountRequest */
        UpdateLoginAccountRequest: {
            displayName?: string;
            playerMemberId?: string;
            loginEnabled?: boolean;
            /** @enum {string} */
            role?: "user" | "operator" | "admin";
        };
        /** UpdateMapMasterRequest */
        UpdateMapMasterRequest: {
            name: string;
        };
        /** UpdateMatchDraftRequest */
        UpdateMatchDraftRequest: {
            heldEventId?: string;
            /** Format: int32 */
            matchNoInEvent?: number;
            gameTitleId?: string;
            layoutFamily?: string;
            seasonMasterId?: string;
            ownerMemberId?: string;
            mapMasterId?: string;
            playedAt?: string;
            status?: string;
        };
        /** UpdateMatchRequest */
        UpdateMatchRequest: {
            heldEventId: string;
            /** Format: int32 */
            matchNoInEvent: number;
            gameTitleId: string;
            seasonMasterId: string;
            ownerMemberId: string;
            mapMasterId: string;
            playedAt: string;
            draftIds: components["schemas"]["ConfirmMatchDraftIds"];
            players?: components["schemas"]["PlayerResultRequest"][];
            expectedVersion: string;
            achievements?: components["schemas"]["AddMatchAchievementRequest"][];
        };
        /** UpdateMatchResponse */
        UpdateMatchResponse: {
            matchId: string;
            heldEventId: string;
            /** Format: int32 */
            matchNoInEvent: number;
        };
        /** UpdateMemberAliasRequest */
        UpdateMemberAliasRequest: {
            memberId: string;
            alias: string;
        };
        /** UpdateSeasonMasterRequest */
        UpdateSeasonMasterRequest: {
            name: string;
        };
        /** UploadImageResponse */
        UploadImageResponse: {
            imageId: string;
            mediaType: string;
            /** Format: int64 */
            sizeBytes: number;
        };
        SeriesPlayerRadarRevisionResponse: {
            revisionId: string;
            gameTitleId: string;
            gameTitleName: string;
            /** @enum {string} */
            kind: "generated" | "manual" | "restore";
            appliedAt: string;
            appliedBy: {
                accountId: string;
                displayName: string | null;
            };
            savedBy: {
                accountId: string;
                displayName: string | null;
            } | null;
            beforeBasisId: string | null;
            afterBasisId: string;
            sourceBasisId: string | null;
            sourceCandidateId: string | null;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    getHealthz: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HealthResponse"];
                };
            };
        };
    };
    getHealthzDetails: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HealthDetailsResponse"];
                };
            };
        };
    };
    getApiAuthLogin: {
        parameters: {
            query?: {
                silent?: string;
                next?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            302: {
                headers: {
                    Location: string;
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Invalid value */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiAuthCallback: {
        parameters: {
            query?: {
                code?: string;
                state?: string;
                error?: string;
            };
            header?: {
                Cookie?: string[];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            302: {
                headers: {
                    Location: string;
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Invalid value */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    postApiAuthLogout: {
        parameters: {
            query?: never;
            header?: {
                "X-CSRF-Token"?: string;
                Cookie?: string[];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: {
                headers: {
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content?: never;
            };
            default: {
                headers: {
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiAuthMe: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                Cookie?: string[];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AuthMeResponse"];
                };
            };
            default: {
                headers: {
                    "Set-Cookie"?: string[];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    postApiUploadsImages: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "multipart/form-data": string;
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UploadImageResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiOcr-jobs": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
                "X-Request-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateOcrJobRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CreateOcrJobResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiOcr-submissionsSubmissionid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                submissionId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OcrSubmissionResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "putApiOcr-submissionsSubmissionid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
            };
            path: {
                submissionId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PutOcrSubmissionRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OcrSubmissionResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiOcr-jobsJobid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                jobId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OcrJobResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "deleteApiOcr-jobsJobid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                jobId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CancelOcrJobResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiOcr-draftsDraftid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OcrDraftResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiOcr-drafts": {
        parameters: {
            query: {
                /** @description 1..20 comma-separated ids. */
                ids: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OcrDraftListResponse"];
                };
            };
            /** @description Invalid value for: query parameter ids */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiExportsMatches: {
        parameters: {
            query: {
                format: string;
                seasonMasterId?: string;
                heldEventId?: string;
                matchId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Content-Disposition": string;
                    "Content-Type": string;
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            /** @description Invalid value for: query parameter format */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiHeld-eventsLookupLatest": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LatestHeldEventResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiHeld-eventsHeldeventidRecord-context": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                heldEventId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventRecordContextResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiHeld-events": {
        parameters: {
            query?: {
                /** @description 1..100; defaults to 20. */
                limit?: number;
                /** @description 1-based page number; defaults to 1. */
                page?: number;
                /** @description 1..100; overrides limit when present. */
                pageSize?: number;
                /** @description held_desc (default) or held_asc. Orders by held time, then held event ID, both in the chosen direction. */
                sort?: string;
                /** @description Game title ID; one confirmed match must also satisfy seasonMasterId and mapMasterId. Evaluated over the held event's confirmed matches only. */
                gameTitleId?: string;
                /** @description Season master ID. Evaluated over the held event's confirmed matches only. */
                seasonMasterId?: string;
                /** @description Map master ID. Evaluated over the held event's confirmed matches only. */
                mapMasterId?: string;
                /** @description Inclusive held date (YYYY-MM-DD, Asia/Tokyo); must not be after to. */
                from?: string;
                /** @description Inclusive held date (YYYY-MM-DD, Asia/Tokyo). */
                to?: string;
                /** @description 1 or greater; the held event has at least this many confirmed matches. */
                minMatchCount?: number;
                /** @description Case-insensitive literal substring of a match note; trimmed, at most 50 characters, blank means absent. Items then carry noteMatch. Evaluated over the held event's confirmed matches only. */
                q?: string;
                /** @description Limits the metric condition to this player; requires metric. Without it any player matches. */
                memberId?: string;
                /** @description average_rank, rank1_count, rank2_count, rank3_count, or rank4_count; requires metricValue. Events without a confirmed match never satisfy it. Evaluated over the held event's confirmed matches only. */
                metric?: string;
                /** @description Compared value; requires metric. average_rank: 1.00 to 4.00 with at most 2 decimal places, compared with the average rounded to 2 decimals. Rank counts: integer 0 or greater. */
                metricValue?: string;
                /** @description gte (default) or lte; requires metric. */
                metricRange?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventListResponse"];
                };
            };
            /** @description Invalid value for: query parameter limit, Invalid value for: query parameter page, Invalid value for: query parameter pageSize, Invalid value for: query parameter minMatchCount */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiHeld-events": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateHeldEventRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiHeld-eventsHeldeventid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                heldEventId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventDetailResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "deleteApiHeld-eventsHeldeventid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                heldEventId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteHeldEventResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiHeld-eventsHeldeventidDraft-statuses": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                heldEventId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Active draft IDs and statuses for checking OCR completion, ordered by draft ID. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventDraftStatusResponse"][];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiPublicHeld-eventsPublicid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                /** @description Canonical positive decimal string, from 1 through 9223372036854775807. */
                publicId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventDetailResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiHeld-eventsHeldeventidSummary": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                heldEventId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeldEventSummaryResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiMatch-drafts": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateMatchDraftRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDraftResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMatch-draftsDraftid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDraftDetailResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "patchApiMatch-draftsDraftid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateMatchDraftRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDraftResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMatch-draftsDraftidReview": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDraftReviewResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiMatch-draftsDraftidCancel": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CancelMatchDraftResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMatch-draftsDraftidSource-images": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDraftSourceImageListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMatch-draftsDraftidSource-images.zip": {
        parameters: {
            query?: {
                updatedAt?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-Request-Id"?: string;
            };
            path: {
                draftId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Content-Type": string;
                    "Content-Disposition": string;
                    "Cache-Control": string;
                    "X-Content-Type-Options": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/zip": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMatch-draftsDraftidSource-imagesKind": {
        parameters: {
            query?: {
                imageId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-Request-Id"?: string;
            };
            path: {
                draftId: string;
                kind: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Content-Type": string;
                    "Cache-Control": string;
                    "X-Content-Type-Options": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiMatches: {
        parameters: {
            query?: {
                heldEventId?: string;
                gameTitleId?: string;
                seasonMasterId?: string;
                status?: string;
                kind?: string;
                /** @description 1..200; defaults to 100. */
                pageSize?: number;
                /** @description Opaque cursor returned by this endpoint. Omit it to refresh the count snapshot. */
                cursor?: string;
                /** @description status_priority, updated_desc, held_desc, held_asc, or match_no_asc. held_desc and held_asc order by held time, then match number ascending within the same held time. */
                sort?: string;
                /** @description Map master ID. Confirmed-match criterion; requires kind=match. */
                mapMasterId?: string;
                /** @description Inclusive held date (YYYY-MM-DD, Asia/Tokyo); must not be after to. Confirmed-match criterion; requires kind=match. */
                from?: string;
                /** @description Inclusive held date (YYYY-MM-DD, Asia/Tokyo). Confirmed-match criterion; requires kind=match. */
                to?: string;
                /** @description Case-insensitive literal substring of the match note; trimmed, at most 50 characters, blank means absent. Confirmed-match criterion; requires kind=match. */
                q?: string;
                /** @description Limits the record condition to this player; requires record. Without it any player matches. */
                memberId?: string;
                /** @description destination, plus_station, minus_station, card_station, card_shop, suri_no_ginji, total_assets, or revenue (万円); requires recordValue. Confirmed-match criterion; requires kind=match. */
                record?: string;
                /** @description Compared value; requires record. Incident counts must be 0 or greater and a missing count is 0. */
                recordValue?: number;
                /** @description gte (default) or lte; requires record. */
                recordRange?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchListResponse"];
                };
            };
            /** @description Invalid value for: query parameter pageSize, Invalid value for: query parameter recordValue */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    postApiMatches: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ConfirmMatchRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ConfirmMatchResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiMatchesSummary: {
        parameters: {
            query?: {
                heldEventId?: string;
                gameTitleId?: string;
                seasonMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchListSummaryResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiMatchesMatchid: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                matchId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDetailResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    putApiMatchesMatchid: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                matchId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateMatchRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UpdateMatchResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    deleteApiMatchesMatchid: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                matchId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteMatchResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiPublicMatchesPublicid: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                /** @description Canonical positive decimal string, from 1 through 9223372036854775807. */
                publicId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchDetailResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiMatchesMatchidIdentity: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                matchId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MatchIdentityResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    putApiMatchesMatchidNote: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                matchId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ReplaceMatchNoteRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ReplaceMatchNoteResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiAchievementsCatalog: {
        parameters: {
            query: {
                gameTitleId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementCatalogResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    putApiAchievementsCatalogOrder: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ReorderAchievementsRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementCatalogResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    postApiAchievementsItems: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateAchievementRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementItemResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    putApiAchievementsItemsAchievementid: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                achievementId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateAchievementRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementItemResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    postApiAchievementsItemsAchievementidRetire: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                achievementId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RetireAchievementRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementItemResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    putApiAchievementsClaimsClaimid: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                claimId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CorrectAchievementClaimRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementClaimResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    postApiMatchesMatchidAchievements: {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                matchId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AddMatchAchievementsRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AchievementSavedResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    getApiAchievements: {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisAchievementsResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV2Options": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisOptionsResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV2Status": {
        parameters: {
            query: {
                gameTitleId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisStatusResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV2Scope-status": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId?: string;
                seasonMasterId?: string;
                mapMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisScopeStatusResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV5Aggregate": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                seasonMasterId?: string;
                mapMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisAggregateV5Response"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV3Review": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                seasonMasterId?: string;
                mapMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisReviewV3Response"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV2Drilldown": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                memberId: string;
                metricId: "rank.averageHistory" | "playOrder.rankHistory" | "expectedRankGap.evidence";
                seasonMasterId?: string;
                mapMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisDrilldownResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId, Invalid value for: query parameter memberId, Invalid value for: query parameter metricId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV3Match-context": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                matchId: string;
                seasonMasterId?: string;
                mapMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisMatchContextResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId, Invalid value for: query parameter matchId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV1Outlook-summary": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                seasonMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisOutlookSummaryResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId, Invalid value */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV1Outlook-window": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                memberId: string;
                windowSize: number;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisOutlookWindowResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId, Invalid value for: query parameter memberId, Invalid value for: query parameter windowSize, Invalid value */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV1Outlook-examples": {
        parameters: {
            query: {
                gameTitleId: string;
                artifactId: string;
                memberId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisOutlookExamplesResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter artifactId, Invalid value for: query parameter memberId, Invalid value */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAnalyticsSeries-comparisonV2Insight-reservation": {
        parameters: {
            query: {
                gameTitleId: string;
                seasonMasterId: string;
                mapMasterId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesInsightReservationEstimate"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter seasonMasterId, Invalid value for: query parameter mapMasterId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisInsights": {
        parameters: {
            query: {
                gameTitleId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesInsightOverview"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminSeries-analysisInsightsRequests": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SeriesInsightRequest"];
            };
        };
        responses: {
            202: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesInsightAccepted"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminSeries-analysisInsightsControls": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SeriesInsightControlsRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesInsightControls"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisInsightsSettlements": {
        parameters: {
            query?: {
                gameTitleId?: string;
                state?: "unknown" | "estimated" | "resolved";
                after?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesInsightSettlementPage"];
                };
            };
            /** @description Invalid value for: query parameter state */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminSeries-analysisInsightsSettlements": {
        parameters: {
            query?: never;
            header: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SeriesInsightSettlementRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesInsightSettlementReceipt"];
                };
            };
            /** @description Invalid value for: header Idempotency-Key, Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisOverview": {
        parameters: {
            query?: {
                gameTitleId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisAdminOverviewResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminSeries-analysisRecalculations": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SeriesAnalysisRecalculationRequest"];
            };
        };
        responses: {
            202: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisRecalculationAcceptedResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminSeries-analysisRecalculationsAll": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SeriesAnalysisAllRecalculationRequest"];
            };
        };
        responses: {
            202: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesAnalysisRecalculationAcceptedResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisRadar": {
        parameters: {
            query: {
                gameTitleId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesPlayerRadarStateResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisRadarRevisions": {
        parameters: {
            query?: {
                gameTitleId?: string;
                limit?: number;
                cursor?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesPlayerRadarRevisionListResponse"];
                };
            };
            /** @description Invalid value for: query parameter limit */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisRadarRevisionsRevisionid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path: {
                revisionId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesPlayerRadarRevisionDetailResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisRadarPreview": {
        parameters: {
            query: {
                gameTitleId: string;
                previewId: string;
                seasonMasterId?: string;
                mapMasterId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesPlayerRadarPreviewResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter previewId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminSeries-analysisRadarOperation": {
        parameters: {
            query: {
                gameTitleId: string;
                operationId: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesPlayerRadarOperationResponse"];
                };
            };
            /** @description Invalid value for: query parameter gameTitleId, Invalid value for: query parameter operationId */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminSeries-analysisRadarOperations": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SeriesPlayerRadarOperationRequest"];
            };
        };
        responses: {
            202: {
                headers: {
                    "Cache-Control": string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeriesPlayerRadarOperationResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiGame-titles": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GameTitleListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiGame-titles": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateGameTitleRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GameTitleResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "deleteApiGame-titlesId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteMasterResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "patchApiGame-titlesId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateGameTitleRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GameTitleResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMap-masters": {
        parameters: {
            query?: {
                gameTitleId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MapMasterListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiMap-masters": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateMapMasterRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MapMasterResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "deleteApiMap-mastersId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteMasterResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "patchApiMap-mastersId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateMapMasterRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MapMasterResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiSeason-masters": {
        parameters: {
            query?: {
                gameTitleId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeasonMasterListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiSeason-masters": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateSeasonMasterRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeasonMasterResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "deleteApiSeason-mastersId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteMasterResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "patchApiSeason-mastersId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateSeasonMasterRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SeasonMasterResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiIncident-masters": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IncidentMasterListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiMember-aliases": {
        parameters: {
            query?: {
                memberId?: string;
            };
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MemberAliasListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiMember-aliases": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateMemberAliasRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MemberAliasResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "deleteApiMember-aliasesId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteMasterResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "patchApiMember-aliasesId": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateMemberAliasRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MemberAliasResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminLogin-accounts": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginAccountListResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "postApiAdminLogin-accounts": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateLoginAccountRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginAccountResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "patchApiAdminLogin-accountsAccountid": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path: {
                accountId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateLoginAccountRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginAccountResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "getApiAdminNotification-settings": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NotificationSettingsResponse"];
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
    "putApiAdminNotification-settings": {
        parameters: {
            query?: never;
            header?: {
                "X-Momo-Account-Id"?: string;
                "X-CSRF-Token"?: string;
                "Idempotency-Key"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NotificationSettingsUpdateRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NotificationSettingsResponse"];
                };
            };
            /** @description Invalid value for: body */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: {
                headers: {
                    "Retry-After"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProblemDetails"];
                };
            };
        };
    };
}
