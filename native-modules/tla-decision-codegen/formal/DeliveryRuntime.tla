-------------------------- MODULE DeliveryRuntime -------------------------
EXTENDS Naturals, Delivery
VARIABLE m

\* The fixture has durable, transaction-scoped write receipts. Absence is
\* conclusive here. The verifier is a safe read, never an activation.
Outcome(a, writes) == {
  CASE a = "PersistFallback" -> "Persisted"
    [] a = "CheckFallback" -> IF writes["PersistFallback"] = 1 THEN "Persisted" ELSE "WriteFailed"
    [] a = "DownloadFull" -> "DownloadFinished"
    [] a = "CheckDownload" -> IF writes["DownloadFull"] = 1 THEN "BundleFound" ELSE "BundleMissing"
    [] a = "Verify" -> "" }

R == INSTANCE Runtime WITH Entries <- InitialStates, Inputs <- Commands,
     Writes <- {"PersistFallback", "DownloadFull"}, Result <- Outcome,
     MaxFaults <- 2, MaxSteps <- 6

Spec == R!Spec
AllowedEntry == R!AllowedEntry
IntentBeforeAction == R!IntentBeforeAction
AtMostOnce == R!AtMostOnce
EventRetained == R!EventRetained
NoEarlyReturn == R!NoEarlyReturn
Evidence ==
  /\ (m.calls["DownloadFull"] > 0 => m.calls["PersistFallback"] = 1)
  /\ (m.pc = "Invoke" /\ m.action = "Verify" => m.input = "Built" \/ m.calls["DownloadFull"] = 1)
  /\ (m.pc = "Done" /\ m.calls["DownloadFull"] > 0 => m.calls["Verify"] > 0)
  /\ (m.pc = "Done" /\ m.seed = Start /\ m.input = "Built" => m.calls["Verify"] > 0)
  /\ (m.pc = "Done" => m.disk.state =
      CASE m.seed # Start -> m.seed
        [] m.input = "BaseMissing" -> IF m.calls["PersistFallback"] = 1 THEN "Verifying" ELSE "Stopped"
        [] m.input = "Built" -> "Verifying"
        [] m.input = "SignatureRejected" -> "Stopped"
        [] OTHER -> Start)
EventuallyDone == R!EventuallyDone
Emit == R!Emit
============================================================================
