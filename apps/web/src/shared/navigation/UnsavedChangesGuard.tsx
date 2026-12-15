import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useBlocker } from "react-router";
import type { Location } from "react-router";

import type { UnsavedChangesGuardModel } from "@/shared/navigation/unsavedChangesModel";
import { Button } from "@/shared/ui/actions/Button";
import { AlertDialog, Dialog } from "@/shared/ui/feedback/Dialog";

export type { UnsavedChangesGuardModel } from "@/shared/navigation/unsavedChangesModel";

type UnsavedChangesGuardProps = {
  /** The owner may exempt context changes that preserve this editor and all of its input. */
  preservesInput?: (currentLocation: Location, nextLocation: Location) => boolean;
  model: UnsavedChangesGuardModel;
  pending?: boolean;
  showPendingDialog?: boolean;
  description?: string;
  pendingDescription?: string;
};

const GuardRegistration = createContext<
  ((guard: UnsavedChangesGuardProps | undefined) => void) | null
>(null);

// Activity disconnects effects while an editor is hidden. Keep a single router subscription
// outside it, and never run a hidden editor's discard operation during a permission check.
export function RetainedNavigationGuard({
  paused,
  children,
}: {
  paused: boolean;
  children: ReactNode;
}) {
  const [guard, register] = useState<UnsavedChangesGuardProps>();
  const [retained, setRetained] = useState<"pending" | "dirty">();
  const protection = guard?.pending ? "pending" : guard?.model.dirty ? "dirty" : undefined;
  if (!paused && protection !== retained) setRetained(protection);

  return (
    <GuardRegistration value={register}>
      {paused
        ? retained && (
            <UnsavedChangesRouterGuard
              // Leaving unmounts the hidden editor. Do not send a protected write on discard.
              model={{
                dirty: retained === "dirty",
                isNavigationAllowed: () => false,
                onDiscard: () => {},
              }}
              pending={retained === "pending"}
              description="このページを離れると未保存の入力は失われます。編集を続けるには、このページに残って権限を再確認してください。"
              pendingDescription="入力内容を保護しています。権限の確認が完了するまで、このページでお待ちください。"
            />
          )
        : guard && <UnsavedChangesRouterGuard {...guard} />}
      {children}
    </GuardRegistration>
  );
}

export function UnsavedChangesGuard(props: UnsavedChangesGuardProps) {
  const register = useContext(GuardRegistration);
  useLayoutEffect(() => {
    if (!register) return;
    register(props);
    return () => register(undefined);
  }, [props, register]);

  return register ? null : <UnsavedChangesRouterGuard {...props} />;
}

function UnsavedChangesRouterGuard({
  preservesInput,
  model,
  pending = false,
  showPendingDialog = true,
  description = "入力内容とOCRの確認状況はまだ保存されていません。このページに残れば作業を続けられます。",
  pendingDescription = "送信した操作の結果が分かるまで、このページでお待ちください。",
}: UnsavedChangesGuardProps) {
  const { dirty, isNavigationAllowed, onDiscard, saveBeforeLeave } = model;
  const blockedWhilePending = useRef(false);
  const discarding = useRef(false);
  const discardAttempt = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      discardAttempt.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!pending && !dirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (isNavigationAllowed()) {
        return;
      }
      if (!pending && saveBeforeLeave?.()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dirty, isNavigationAllowed, pending, saveBeforeLeave]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const shouldBlock =
      (pending || dirty) &&
      !isNavigationAllowed() &&
      !preservesInput?.(currentLocation, nextLocation) &&
      `${currentLocation.pathname}${currentLocation.search}${currentLocation.hash}` !==
        `${nextLocation.pathname}${nextLocation.search}${nextLocation.hash}` &&
      (pending || !saveBeforeLeave?.());
    // Capture the decision before an Action can delay the router's blocked render.
    if (shouldBlock && pending) blockedWhilePending.current = true;
    return shouldBlock;
  });

  useLayoutEffect(() => {
    if (blocker.state !== "blocked") {
      return;
    }
    if (pending) {
      blockedWhilePending.current = true;
    } else if (!discarding.current && (blockedWhilePending.current || !dirty)) {
      // A blocked click is not a command to leave after a save finishes or fails.
      blocker.reset();
      blockedWhilePending.current = false;
    }
  }, [blocker, dirty, pending]);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && blocker.state === "blocked") {
        blockedWhilePending.current = false;
        blocker.reset();
      }
    },
    [blocker],
  );
  const handleDiscard = async () => {
    if (pending || blocker.state !== "blocked") {
      return;
    }
    discarding.current = true;
    const attempt = Symbol("discard");
    discardAttempt.current = attempt;
    try {
      const discarded = onDiscard();
      if (discarded) await discarded;
      if (discardAttempt.current !== attempt) return;
      blocker.proceed();
    } finally {
      discarding.current = false;
    }
  };

  if (pending) {
    if (!showPendingDialog) return null;
    return (
      <Dialog
        description={pendingDescription}
        open={blocker.state === "blocked"}
        title="処理結果を確認しています"
        onOpenChange={handleOpenChange}
      >
        <Button onClick={() => handleOpenChange(false)} variant="secondary">
          このページで待つ
        </Button>
      </Dialog>
    );
  }

  return (
    <AlertDialog
      closeOnSuccess={false}
      confirmLabel="破棄して移動"
      description={description}
      open={blocker.state === "blocked" && dirty}
      title="未保存の変更を破棄しますか？"
      onConfirm={handleDiscard}
      onOpenChange={handleOpenChange}
    />
  );
}
