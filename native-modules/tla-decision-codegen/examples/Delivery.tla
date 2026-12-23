------------------------------ MODULE Delivery -----------------------------
Start == "Reconstruct"
InitialStates == {Start, "Verifying"}
Rules == {
  [at |-> Start, from |-> {}, on |-> [
    BaseMissing |-> <<"Saving", "PersistFallback">>,
    SignatureRejected |-> <<"Stopped", "None">>,
    Built |-> <<"Verifying", "Verify">>]],
  [at |-> "Saving", from |-> {"PersistFallback", "CheckFallback"}, on |-> [
    Persisted |-> <<"Full", "DownloadFull">>, WriteFailed |-> <<"Stopped", "None">>]],
  [at |-> "Full", from |-> {"DownloadFull"}, on |-> [
    DownloadFinished |-> <<"Full", "CheckDownload">>]],
  [at |-> "Full", from |-> {"CheckDownload"}, on |-> [
    BundleFound |-> <<"Verifying", "Verify">>, BundleMissing |-> <<"Full", "DownloadFull">>]]
}
Recovery == [PersistFallback |-> "CheckFallback", DownloadFull |-> "CheckDownload",
             Verify |-> "Verify", CheckDownload |-> "CheckDownload"]
NoResult == {"Verify"}
INSTANCE DecisionGraph

ValidDecision(s, e, result) ==
  /\ (result[2] = "DownloadFull" => (s = "Saving" /\ e = "Persisted")
                                  \/ (s = "Full" /\ e = "BundleMissing"))
  /\ (s = "Reconstruct" /\ e = "SignatureRejected" => result = <<"Stopped", "None">>)
  /\ (s = "Saving" /\ e = "WriteFailed" => result[1] = "Stopped")
=============================================================================
