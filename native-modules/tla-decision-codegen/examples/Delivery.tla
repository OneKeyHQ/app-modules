------------------------------ MODULE Delivery -----------------------------
Start == "Reconstruct"
InitialStates == {Start, "Verifying"}
States == {"Reconstruct", "Saving", "Full", "Verifying", "Stopped"}
Events == {"BaseMissing", "SignatureRejected", "Built", "Persisted", "WriteFailed",
           "DownloadFinished", "BundleFound", "BundleMissing"}
Effects == {"PersistFallback", "DownloadFull", "Verify", "CheckFallback", "CheckDownload", "None"}

\* Check the original step's durable facts. Only repeat safe reads.
Resume(a) ==
  CASE a = "PersistFallback" -> "CheckFallback"
    [] a = "DownloadFull" -> "CheckDownload"
    [] a = "Verify" -> "Verify"
    [] a = "CheckDownload" -> "CheckDownload"
    [] OTHER -> "None"

Decide(s, e) ==
  IF s = "Reconstruct" /\ e = "BaseMissing" THEN <<"Saving", "PersistFallback">>
  ELSE IF s = "Reconstruct" /\ e = "SignatureRejected" THEN <<"Stopped", "None">>
  ELSE IF s = "Reconstruct" /\ e = "Built" THEN <<"Verifying", "Verify">>
  ELSE IF s = "Saving" /\ e = "Persisted" THEN <<"Full", "DownloadFull">>
  ELSE IF s = "Saving" /\ e = "WriteFailed" THEN <<"Stopped", "None">>
  ELSE IF s = "Full" /\ e = "DownloadFinished" THEN <<"Full", "CheckDownload">>
  ELSE IF s = "Full" /\ e = "BundleFound" THEN <<"Verifying", "Verify">>
  ELSE IF s = "Full" /\ e = "BundleMissing" THEN <<"Full", "DownloadFull">>
  ELSE <<s, "None">>  \* Ignore unrelated events in this example.

ValidDecision(s, e, result) ==
  /\ (result[2] = "DownloadFull" => (s = "Saving" /\ e = "Persisted")
                                  \/ (s = "Full" /\ e = "BundleMissing"))
  /\ (s = "Reconstruct" /\ e = "SignatureRejected" => result = <<"Stopped", "None">>)
  /\ (s = "Saving" /\ e = "WriteFailed" => result[1] = "Stopped")
=============================================================================
