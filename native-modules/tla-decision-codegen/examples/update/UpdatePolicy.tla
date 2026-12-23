---------------------------- MODULE UpdatePolicy ----------------------------
EXTENDS TLC
Start == "Assess"
InitialStates == {Start}
Stop == <<"Stopped", "None">>
Wait(s) == <<s, "None">>
Retry == Wait("Backoff")
Select == <<"Artifact", "ReadArtifact">>
Full == <<"Full", "DownloadFull">>
Fallback == <<"Fallback", "PersistFallback">>
Builtin == <<"Builtin", "QueueBuiltin">>
Gate == <<"Gate", "CheckGate">>
Inspect == <<"Confirm", "InspectActivation">>
Row(s, producers, edges) == [at |-> s, from |-> producers, on |-> edges]
Input(s, edges) == Row(s, {}, edges)

Assessment == {
  Input(Start, [Check |-> <<Start, "AssessTarget">>]),
  Row(Start, {"AssessTarget"}, [
    ShellNewer |-> <<"Mode","ReadMode">>, BundleNewer |-> <<"Mode","ReadMode">>,
    BundleOlder |-> Select, EmptyCustom |-> Builtin, NoChange |-> Stop, Invalid |-> Stop]),
  Row("Mode", {"ReadMode"}, [
    Manual |-> Wait("Offer"), ManualDesktop |-> Wait("Offer"), AutoOff |-> Wait("Offer"),
    Force |-> Wait("Forced"), Silent |-> Select, Seamless |-> Select,
    Store |-> Wait("Store")]),
  Input("Store", [Accept |-> <<"Confirm","OpenStore">>, Cancel |-> Stop]),
  Input("Offer", [Accept |-> Select, Cancel |-> Stop]),
  Input("Forced", [Accept |-> Select])
}

Delivery == {
  Row("Artifact", {"ReadArtifact"}, [FullOnly |-> Full, Delta |-> <<"Delta","DownloadDelta">>,
    BaseMissing |-> Fallback, Rejected |-> Stop]),
  Row("Delta", {"DownloadDelta","InspectDelta"}, [
    Downloaded |-> <<"DeltaSignature","VerifyDelta">>, Unavailable |-> Fallback,
    Transient |-> Retry, Rejected |-> Stop]),
  Row("DeltaSignature", {"VerifyDelta"}, [
    SignatureValid |-> <<"Build","Reconstruct">>, Rejected |-> Stop, Transient |-> Retry]),
  Row("Build", {"Reconstruct"}, [
    Built |-> <<"Package","CheckPackage">>, BaseMissing |-> Fallback,
    IncompatiblePatch |-> Fallback, Rejected |-> Stop, Transient |-> Retry]),
  Row("Fallback", {"PersistFallback","InspectFallback"}, [
    Persisted |-> Full, WriteFailed |-> Stop]),
  Row("Full", {"DownloadFull","InspectFull"}, [
    Downloaded |-> <<"SignatureFile","FetchSignature">>, Transient |-> Retry,
    Missing |-> <<"Missing","ReadRollback">>, Rejected |-> Stop]),
  Row("SignatureFile", {"FetchSignature"}, [
    Fetched |-> <<"FullSignature","VerifyFull">>, Transient |-> Retry, Rejected |-> Stop]),
  Row("FullSignature", {"VerifyFull"}, [
    SignatureValid |-> <<"Package","CheckPackage">>, Transient |-> Retry, Rejected |-> Stop]),
  Row("Package", {"CheckPackage"}, [
    PackageValid |-> <<"Prepare","PrepareTarget">>, Transient |-> Retry, Rejected |-> Stop]),
  Row("Prepare", {"PrepareTarget"}, [
    Prepared |-> <<"Ready","ReadReadyMode">>, Transient |-> Retry, Rejected |-> Stop]),
  Row("Missing", {"ReadRollback"}, [OlderCustom |-> Builtin, OtherTarget |-> Retry]),
  Input("Backoff", [RetryDue |-> <<"Backoff","ReadBudget">>]),
  Row("Backoff", {"ReadBudget"}, [Available |-> Select, NotDue |-> Retry, Exhausted |-> Stop, Rejected |-> Stop])
}

Queue == <<"Queue","QueueTarget">>
Installation == {
  Row("Ready", {"ReadReadyMode"}, [
    Manual |-> Wait("Ready"), Force |-> Wait("Ready"), AutoOff |-> Wait("Ready"),
    ManualDesktop |-> Queue, Silent |-> Queue, Seamless |-> Queue, Rollback |-> Queue]),
  Input("Ready", [InstallNow |-> Gate]),
  Row("Queue", {"QueueTarget","InspectQueue"}, [
    Stored |-> Wait("Pending"), StoredSeamless |-> Gate, Rejected |-> Stop]),
  Row("Builtin", {"QueueBuiltin","InspectBuiltin"}, [Stored |-> Wait("Pending"), Rejected |-> Stop]),
  Input("Pending", [Startup |-> Gate, InstallNow |-> Gate]),
  Row("Gate", {"CheckGate"}, [
    Allowed |-> <<"Confirm","Apply">>, Busy |-> Wait("Gate"),
    Missing |-> <<"Missing","ReadRollback">>, Rejected |-> Stop]),
  Input("Gate", [Startup |-> Gate, InstallNow |-> Gate])
}

Confirmation == {
  Row("Confirm", {"Apply","OpenStore"}, [HandedOff |-> Wait("Confirm"), Rejected |-> Stop]),
  Input("Confirm", [Startup |-> Inspect]),
  Row("Confirm", {"InspectActivation"}, [
    HandedOff |-> Wait("Confirm"), Active |-> <<"Completed","Finalize">>,
    RolledBack |-> <<"Stopped","Quarantine">>, Superseded |-> Stop])
}
Rules == Assessment \cup Delivery \cup Installation \cup Confirmation
         \cup {Input(s, [Withdraw |-> Stop]) :
               s \in {Start,"Store","Offer","Forced","Ready","Pending","Gate","Backoff"}}

Reads == {"AssessTarget","ReadMode","ReadArtifact","VerifyDelta","Reconstruct",
          "FetchSignature","VerifyFull","CheckPackage","PrepareTarget","ReadRollback",
          "ReadBudget","ReadReadyMode","CheckGate","InspectActivation"}
NoResult == {"Finalize","Quarantine"}
Checks == [DownloadDelta |-> "InspectDelta", DownloadFull |-> "InspectFull",
           PersistFallback |-> "InspectFallback", QueueTarget |-> "InspectQueue",
           QueueBuiltin |-> "InspectBuiltin", Apply |-> "InspectActivation", OpenStore |-> "InspectActivation"]
Recovery == [a \in Reads \cup NoResult \cup DOMAIN Checks |-> IF a \in DOMAIN Checks THEN Checks[a] ELSE a]
INSTANCE DecisionGraph

Terminal(s) == s \in {"Completed","Stopped"}
ValidDecision(s,e,r) ==
  /\ (r[2] = "Apply" => s = "Gate" /\ e = "Allowed")
  /\ (r[2] = "PrepareTarget" => s = "Package" /\ e = "PackageValid")
  /\ (r[2] = "Finalize" => s = "Confirm" /\ e = "Active")
  /\ (r[2] = "Quarantine" => s = "Confirm" /\ e = "RolledBack")
  /\ (e \in {"Rejected","WriteFailed","Exhausted","Superseded"} => r = Stop \/ r = Wait(s))
  /\ (s = "Forced" /\ e = "Cancel" => r = Wait(s))
  /\ (s = "Confirm" => r[2] \in {"InspectActivation","Finalize","Quarantine","None"})
  /\ (Terminal(s) => r = Wait(s))

\* The monitor follows one pinned transaction across commands and recovery.
InitialFacts == [kind |-> "", mode |-> "", proof |-> "", fallback |-> FALSE, handed |-> FALSE]
Possible(f,a,o) ==
  /\ (a = "ReadMode" /\ o \in {"Store","ManualDesktop","AutoOff"} => f.kind = "ShellNewer")
  /\ (a = "ReadArtifact" /\ (f.kind = "ShellNewer" \/ f.fallback) => o \in {"FullOnly","Rejected"})
  /\ (a = "ReadReadyMode" => o = f.mode)
  /\ (a \in {"QueueTarget","InspectQueue"} /\ o # "Rejected" => (o = "StoredSeamless") = (f.mode = "Seamless"))
  /\ (o = "OlderCustom" => f.kind = "BundleOlder")
  /\ (a = "CheckGate" /\ f.kind = "EmptyCustom" => o # "Missing")

AdvanceFacts(f,s,e,a,o) ==
  LET op == Decide(s,e)[2]
      safe ==
        /\ Assert(e # "Rejected" \/ Decide(s,e) = Stop, "Security rejection must stop")
        /\ Assert(e # "WriteFailed" \/ Decide(s,e) = Stop, "Fallback write failed")
        /\ Assert(op # "DownloadFull" \/ f.proof = "full", "Full download without authorization")
        /\ Assert(op # "Reconstruct" \/ f.proof = "signedDelta", "Unsigned patch")
        /\ Assert(op # "CheckPackage" \/ f.proof = "signed", "Unsigned package")
        /\ Assert(op # "PrepareTarget" \/ f.proof = "checked", "Unverified package")
        /\ Assert(op # "QueueTarget" \/ f.proof = "ready", "Unprepared task")
        /\ Assert(op # "Apply" \/ (f.proof \in {"ready","builtin"} /\ ~f.handed), "Unsafe apply")
        /\ Assert(op # "OpenStore" \/ (f.mode = "Store" /\ ~f.handed), "Unsafe store handoff")
        /\ Assert(op # "Finalize" \/ (f.handed /\ f.proof = "active"), "Missing activation evidence")
        /\ Assert(op \notin {"Apply","OpenStore"} \/ Resume(op) = "InspectActivation", "Blind handoff replay")
        /\ Assert(op = "None" \/ Resume(op) # "None", "Blocked recovery")
  IN IF safe THEN [f EXCEPT
       !.kind = CASE a = "AssessTarget" -> o [] op = "QueueBuiltin" -> "EmptyCustom" [] OTHER -> @,
       !.mode = CASE o = "BundleOlder" -> "Rollback" [] a = "ReadMode" -> o [] OTHER -> @,
       !.fallback = @ \/ o = "Persisted",
       !.handed = @ \/ op \in {"Apply","OpenStore"},
       !.proof = CASE o \in {"FullOnly","Persisted"} -> "full"
                   [] o = "Delta" \/ op = "PersistFallback" -> ""
                   [] o = "SignatureValid" -> IF a = "VerifyDelta" THEN "signedDelta" ELSE "signed"
                   [] o = "Built" -> "signed"
                   [] o = "PackageValid" -> "checked"
                   [] o = "Prepared" -> "ready"
                   [] op = "QueueBuiltin" /\ o = "Stored" -> "builtin"
                   [] a = "InspectActivation" /\ o = "Active" -> "active"
                   [] OTHER -> @]
     ELSE f
=============================================================================
