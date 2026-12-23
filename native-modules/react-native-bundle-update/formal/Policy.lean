import Std

/- The interpreter and the three emitters consume these same expressions.
   No filesystem, crypto, or transport implementation is modeled here. -/
namespace OTA

inductive Flag where
  | session | persisted | eligible | fullPresent | forced | cancelled | integrityRejected
  deriving DecidableEq, Repr

inductive Test where
  | flag (name : Flag)
  | code (wire : String)
  | status (lo hi : Nat)
  | either (a b : Test)
  | both (a b : Test)
  | neg (a : Test)

structure Input where
  flag : Flag → Bool := fun _ => false
  code : String := ""
  status : Nat := 0

def Test.eval (x : Input) : Test → Bool
  | .flag name => x.flag name
  | .code wire => x.code == wire
  | .status lo hi => lo ≤ x.status && x.status ≤ hi
  | .either a b => a.eval x || b.eval x
  | .both a b => a.eval x && b.eval x
  | .neg a => !(a.eval x)

inductive Action where
  | stop | resume | full | discard
  deriving DecidableEq, Repr

structure Policy where
  rules : List (Test × Action)
  otherwise : Action

def Policy.decide (p : Policy) (x : Input) : Action :=
  (p.rules.find? (fun r => r.1.eval x)).map Prod.snd |>.getD p.otherwise

open Test

def marked := either (flag .session) (flag .persisted)

def shouldUseDiff :=
  both (flag .eligible) (neg (either (flag .fullPresent) (either (flag .forced) marked)))

def retryHTTP :=
  either (status 408 408) (either (status 416 416) (either (status 429 429)
    (both (status 500 599) (neg (either (status 501 501) (status 505 505))))))

def interrupted := either (either (flag .cancelled) (code "CANCELLED")) (code "STORAGE_ERROR")

-- Android's range transport already handles HTTP retries. Preserve its contract.
def download (android : Bool) : Policy :=
  let transient := either (code "NETWORK_ERROR") (code "TIMEOUT")
  let resumable := if android then transient else
    either transient (both (code "HTTP_ERROR") retryHTTP)
  ⟨[(interrupted, .stop), (resumable, .resume)], .full⟩

-- The same INTEGRITY_FAILED wire code can describe either a corrupt patch
-- or a failed signed control file. The adapter supplies the provenance.
def reconstruct : Policy :=
  ⟨[(either interrupted (code "INCOMPATIBLE"), .stop),
    (either (flag .integrityRejected) (code "SECURITY_REJECTED"), .discard)], .full⟩

theorem marked_excludes_diff (x : Input) (h : marked.eval x = true) :
    shouldUseDiff.eval x = false := by
  simp [shouldUseDiff, Test.eval, h]

theorem full_excludes_diff (x : Input) (h : x.flag .fullPresent || x.flag .forced) :
    shouldUseDiff.eval x = false := by
  simp only [Bool.or_eq_true] at h
  rcases h with h | h <;> simp [shouldUseDiff, Test.eval, h]

theorem diff_requires_valid_inputs (x : Input) (h : shouldUseDiff.eval x = true) :
    x.flag .eligible = true := by
  simp [shouldUseDiff, Test.eval] at h
  exact h.1

theorem cancellation_stops (x : Input) (a : Bool) (h : x.flag .cancelled = true) :
    (download a).decide x = .stop ∧ reconstruct.decide x = .stop := by
  simp [download, reconstruct, Policy.decide, interrupted, Test.eval, h]

theorem cancellation_code_stops (x : Input) (a : Bool) (h : x.code = "CANCELLED") :
    (download a).decide x = .stop ∧ reconstruct.decide x = .stop := by
  simp [download, reconstruct, Policy.decide, interrupted, Test.eval, h]

theorem storage_stops (x : Input) (a : Bool) (h : x.code = "STORAGE_ERROR") :
    (download a).decide x = .stop ∧ reconstruct.decide x = .stop := by
  simp [download, reconstruct, Policy.decide, interrupted, Test.eval, h]

theorem integrity_rejection_never_falls_back (x : Input)
    (h : x.flag .integrityRejected = true ∨ x.code = "SECURITY_REJECTED") :
    reconstruct.decide x ≠ .full := by
  have hd : (either (flag .integrityRejected) (code "SECURITY_REJECTED")).eval x = true := by
    rcases h with h | h <;> simp [Test.eval, h]
  cases hs : (either interrupted (code "INCOMPATIBLE")).eval x <;>
    simp [reconstruct, Policy.decide, List.find?, hs, hd]

theorem transient_preserves_diff (a : Bool) (x : Input)
    (h : x.code = "TIMEOUT" ∨ x.code = "NETWORK_ERROR") (hc : x.flag .cancelled = false) :
    (download a).decide x = .resume := by
  cases a <;> rcases h with h | h <;>
    simp [download, Policy.decide, interrupted, Test.eval, h, hc]

theorem marker_is_sufficient (x : Input)
    (h : x.flag .session = true ∨ x.flag .persisted = true) :
    marked.eval x = true := by
  rcases h with h | h <;> simp [marked, Test.eval, h]

theorem select_valid_diff (x : Input) (h : x.flag .eligible = true)
    (hf : x.flag .fullPresent = false) (hr : x.flag .forced = false)
    (hs : x.flag .session = false) (hp : x.flag .persisted = false) :
    shouldUseDiff.eval x = true := by
  simp [shouldUseDiff, marked, Test.eval, h, hf, hr, hs, hp]

theorem incompatible_stops (x : Input) (h : x.code = "INCOMPATIBLE") :
    reconstruct.decide x = .stop := by
  simp [reconstruct, Policy.decide, Test.eval, h]

theorem recoverable_patch_requests_full (x : Input) (hc : x.flag .cancelled = false)
    (hs : x.flag .integrityRejected = false) (h : x.code = "FALLBACK_REQUIRED") :
    reconstruct.decide x = .full := by
  simp [reconstruct, Policy.decide, interrupted, Test.eval, h, hc, hs]

theorem http_recovery (x : Input) (a : Bool) (hc : x.flag .cancelled = false)
    (h : x.code = "HTTP_ERROR") :
    (download a).decide x = .resume ↔
      a = false ∧ (x.status = 408 ∨ x.status = 416 ∨ x.status = 429 ∨
        (500 ≤ x.status ∧ x.status ≤ 599 ∧ x.status ≠ 501 ∧ x.status ≠ 505)) := by
  cases a <;> simp [download, Policy.decide, interrupted, Test.eval, h, hc, List.find?, retryHTTP]
  split <;> simp_all <;> omega

end OTA
