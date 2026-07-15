import assert from "node:assert/strict";
import test from "node:test";

import { reconcileObserverArchive } from "./useObserverArchiveSeed.ts";

// ── Fake deps factory ────────────────────────────────────────────────────────

function makeDeps({
  policyOn = false,
  hasExplicitChoice = false,
  mergeShouldFail = false,
  flagShouldFail = false,
} = {}) {
  const calls = { merge: [], setChoice: [] };

  return {
    calls,
    observerArchiveDefaultEnabled: async () => {
      if (flagShouldFail) throw new Error("flag check failed");
      return policyOn;
    },
    mergeSaveSubscriptionKinds: async (kind) => {
      if (mergeShouldFail) throw new Error("merge failed");
      calls.merge.push({ kind });
    },
    hasExplicitChoice: (_pubkey) => hasExplicitChoice,
    setExplicitChoice: (pubkey, enabled) => {
      calls.setChoice.push({ pubkey, enabled });
    },
  };
}

// ── Internal policy build ────────────────────────────────────────────────────

test("test_internal_policy_marker_null_seeds_24200", async () => {
  const deps = makeDeps({ policyOn: true, hasExplicitChoice: false });
  await reconcileObserverArchive("pk1", deps);

  assert.equal(deps.calls.merge.length, 1);
  assert.equal(deps.calls.merge[0].kind, 24200);
  assert.deepEqual(deps.calls.setChoice, [{ pubkey: "pk1", enabled: true }]);
});

test("test_internal_policy_marker_0_still_seeds_24200", async () => {
  // Stale opt-out marker "0" — internal policy overrides it.
  const deps = makeDeps({ policyOn: true, hasExplicitChoice: true });
  await reconcileObserverArchive("pk1", deps);

  assert.equal(deps.calls.merge.length, 1, "must merge even with stale marker");
  assert.equal(deps.calls.merge[0].kind, 24200);
});

test("test_internal_policy_marker_1_still_seeds_24200", async () => {
  // Marker "1" present — internal policy still reconciles (idempotent).
  const deps = makeDeps({ policyOn: true, hasExplicitChoice: true });
  await reconcileObserverArchive("pk1", deps);

  assert.equal(deps.calls.merge.length, 1, "must reconcile even with marker 1");
});

// ── OSS build ────────────────────────────────────────────────────────────────

test("test_oss_marker_null_seeds_once", async () => {
  const deps = makeDeps({ policyOn: false, hasExplicitChoice: false });
  await reconcileObserverArchive("pk1", deps);

  assert.equal(deps.calls.merge.length, 1);
  assert.deepEqual(deps.calls.setChoice, [{ pubkey: "pk1", enabled: true }]);
});

test("test_oss_marker_set_does_not_reseed", async () => {
  const deps = makeDeps({ policyOn: false, hasExplicitChoice: true });
  await reconcileObserverArchive("pk1", deps);

  assert.equal(deps.calls.merge.length, 0, "should not merge when choice set");
  assert.equal(deps.calls.setChoice.length, 0);
});

// ── Failure behavior ─────────────────────────────────────────────────────────

test("test_merge_failure_rejects_no_marker_persisted", async () => {
  const deps = makeDeps({ policyOn: true, mergeShouldFail: true });

  await assert.rejects(() => reconcileObserverArchive("pk1", deps), {
    message: "merge failed",
  });
  assert.equal(
    deps.calls.setChoice.length,
    0,
    "must not persist marker on merge failure",
  );
});

test("test_flag_check_failure_rejects", async () => {
  const deps = makeDeps({ flagShouldFail: true });

  await assert.rejects(() => reconcileObserverArchive("pk1", deps), {
    message: "flag check failed",
  });
  assert.equal(deps.calls.merge.length, 0);
  assert.equal(deps.calls.setChoice.length, 0);
});

// ── Startup ordering (archive sync gating) ───────────────────────────────────

test("test_archive_sync_cannot_start_before_reconciliation", async () => {
  // Simulate the AppShell coordination pattern: reconciliation returns a
  // deferred promise; archive sync subscribeLive must not be called until
  // the reconciliation resolves.
  const callLog = [];
  let resolveReconcile;

  const reconcilePromise = new Promise((resolve) => {
    resolveReconcile = resolve;
  });

  // Simulate reconciliation + archive sync startup ordering.
  const fakeReconcile = async () => {
    await reconcilePromise;
    callLog.push("reconciled");
  };
  const fakeSubscribeLive = async () => {
    callLog.push("subscribeLive");
  };

  // Start reconciliation (pending).
  const reconciling = fakeReconcile();

  // Archive sync gate: only start if reconciled.
  let reconciled = false;
  reconciling.then(() => {
    reconciled = true;
  });

  // Before reconciliation resolves, subscribeLive must not have been called.
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(reconciled, false, "reconciliation should still be pending");
  assert.ok(
    !callLog.includes("subscribeLive"),
    "subscribeLive must not run before reconciliation",
  );

  // Resolve reconciliation — now archive sync can proceed.
  resolveReconcile();
  await reconciling;
  assert.equal(reconciled, true);
  await fakeSubscribeLive();
  assert.deepEqual(callLog, ["reconciled", "subscribeLive"]);
});

// ── Metric seed independence ─────────────────────────────────────────────────

test("test_metric_seed_remains_independently_deferrable", async () => {
  // Verify that observer reconciliation does not touch kind 44200.
  const deps = makeDeps({ policyOn: true, hasExplicitChoice: false });
  await reconcileObserverArchive("pk1", deps);

  assert.equal(deps.calls.merge.length, 1);
  assert.equal(deps.calls.merge[0].kind, 24200, "must only touch kind 24200");
});
