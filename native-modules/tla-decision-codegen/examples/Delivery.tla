------------------------------ MODULE Delivery -----------------------------
Start == "Reconstruct"
States == {"Reconstruct", "Saving", "Full", "Verifying", "Stopped"}
Events == {"BaseMissing", "SignatureRejected", "Built", "Persisted", "WriteFailed"}
Effects == {"PersistFallback", "DownloadFull", "Verify", "None"}

Decide(s, e) ==
  IF s = "Reconstruct" /\ e = "BaseMissing" THEN <<"Saving", "PersistFallback">>
  ELSE IF s = "Reconstruct" /\ e = "SignatureRejected" THEN <<"Stopped", "None">>
  ELSE IF s = "Reconstruct" /\ e = "Built" THEN <<"Verifying", "Verify">>
  ELSE IF s = "Saving" /\ e = "Persisted" THEN <<"Full", "DownloadFull">>
  ELSE IF s = "Saving" /\ e = "WriteFailed" THEN <<"Stopped", "None">>
  ELSE <<s, "None">>  \* Ignore unrelated events in this example.

ValidDecision(s, e, result) ==
  /\ (result[2] = "DownloadFull" => s = "Saving" /\ e = "Persisted")
  /\ (s = "Reconstruct" /\ e = "SignatureRejected" => result = <<"Stopped", "None">>)
  /\ (s = "Saving" /\ e = "WriteFailed" => result[1] = "Stopped")
=============================================================================
