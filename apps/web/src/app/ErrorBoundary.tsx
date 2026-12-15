import type { ReactNode } from "react";
import { Component } from "react";
import { useRouteError } from "react-router";

import { isModuleLoadError, reloadCurrentPage } from "@/shared/lib/moduleLoadError";
import { Button } from "@/shared/ui/actions/Button";
import { Notice } from "@/shared/ui/feedback/Notice";
import { PageContentSurface } from "@/shared/ui/layout/PageContentSurface";
import { PageFrame, pageViewportGutterClass } from "@/shared/ui/layout/PageFrame";

type ErrorBoundaryProps = {
  children: ReactNode;
};

type ErrorBoundaryState = {
  error: Error | null;
};

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override render() {
    if (!this.state.error) return this.props.children;
    const moduleFailed = isModuleLoadError(this.state.error);
    return (
      <AppFailure moduleFailed={moduleFailed} onRetry={() => this.setState({ error: null })} />
    );
  }
}

// The data router catches route failures before the outer React boundary sees them.
export function RootRouteError() {
  return <AppFailure moduleFailed={isModuleLoadError(useRouteError())} />;
}

function AppFailure({ moduleFailed, onRetry }: { moduleFailed: boolean; onRetry?: () => void }) {
  const retry = moduleFailed ? undefined : onRetry;
  return (
    <main className={`${pageViewportGutterClass} py-12 sm:py-16`}>
      <PageFrame width="readable">
        <PageContentSurface aria-label="画面を表示できません" role="region">
          <Notice
            action={
              <Button onClick={retry ?? reloadCurrentPage}>
                {retry ? "画面を再表示" : "画面を再読み込み"}
              </Button>
            }
            role="alert"
            title="画面を表示できません"
            tone="danger"
          >
            <p>
              {moduleFailed
                ? "画面を構成するファイルを取得できませんでした。通信状態を確認して、画面全体を再読み込みしてください。"
                : "予期しない問題が発生しました。再表示しても直らない場合は、時間をおいてから開き直してください。"}
            </p>
          </Notice>
        </PageContentSurface>
      </PageFrame>
    </main>
  );
}
