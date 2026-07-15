import * as React from "react";

import { KIND_AGENT_OBSERVER_FRAME } from "@/shared/constants/kinds";
import {
  mergeSaveSubscriptionKinds,
  observerArchiveDefaultEnabled,
} from "@/shared/api/tauriArchive";
import {
  hasExplicitObserverArchiveChoice,
  setExplicitObserverArchiveChoice,
} from "./observerArchivePreference";

export interface ObserverArchiveSeedDeps {
  observerArchiveDefaultEnabled: () => Promise<boolean>;
  mergeSaveSubscriptionKinds: (kind: number) => Promise<void>;
  hasExplicitChoice: (pubkey: string) => boolean;
  setExplicitChoice: (pubkey: string, enabled: boolean) => void;
}

export const defaultDeps: ObserverArchiveSeedDeps = {
  observerArchiveDefaultEnabled,
  mergeSaveSubscriptionKinds,
  hasExplicitChoice: hasExplicitObserverArchiveChoice,
  setExplicitChoice: setExplicitObserverArchiveChoice,
};

/**
 * Reconcile observer-feed archive state for `pubkey`.
 *
 * Internal builds (policy flag ON): unconditionally ensure kind 24200 exists
 * in the DB subscription, regardless of localStorage marker state. A stale
 * opt-out cannot suppress repair.
 *
 * OSS builds (policy flag OFF): seed once if no explicit choice exists; after
 * seeding, persist the explicit choice so it never re-fires.
 *
 * Rejects on failure — callers must not open archive listeners against
 * unreconciled state.
 */
export async function reconcileObserverArchive(
  pubkey: string,
  deps: ObserverArchiveSeedDeps = defaultDeps,
): Promise<void> {
  const policyOn = await deps.observerArchiveDefaultEnabled();

  if (policyOn) {
    await deps.mergeSaveSubscriptionKinds(KIND_AGENT_OBSERVER_FRAME);
    deps.setExplicitChoice(pubkey, true);
    return;
  }

  if (deps.hasExplicitChoice(pubkey)) return;

  await deps.mergeSaveSubscriptionKinds(KIND_AGENT_OBSERVER_FRAME);
  deps.setExplicitChoice(pubkey, true);
}

/**
 * Runs observer archive reconciliation eagerly when `pubkey` resolves.
 * Returns `true` only after successful reconciliation — archive sync must
 * not start until this is `true`.
 *
 * On failure: stays `false`; the reconciler retries on next app startup
 * since no success marker is persisted.
 */
export function useObserverArchiveReconciliation(
  pubkey: string | undefined,
  deps: ObserverArchiveSeedDeps = defaultDeps,
): boolean {
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    if (!pubkey) return;

    let cancelled = false;

    reconcileObserverArchive(pubkey, deps)
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch((err) => {
        console.warn("[useObserverArchiveReconciliation] failed:", err);
      });

    return () => {
      cancelled = true;
    };
  }, [pubkey, deps]);

  return ready;
}
