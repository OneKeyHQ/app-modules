---------------------------- MODULE UpdatePolicy ----------------------------
EXTENDS TLC
Start == "Assess"
InitialStates == {Start}
Wait(s) == <<s,"None">>
Stop == Wait("Stopped")
Select == <<"Artifact","ReadArtifact">>
Full == <<"Full","DownloadFull">>
Delta == <<"Delta","DownloadDelta">>
Fetch == <<"SignatureFile","FetchSignature">>
Verify == <<"FullSignature","VerifyFull">>
VerifyPatch == <<"DeltaSignature","VerifyDelta">>
Fallback == <<"Fallback","PersistFallback">>
Builtin == <<"Builtin","QueueBuiltin">>
Gate == <<"Gate","CheckGate">>
StartupCheck == <<"StartupCheck","ReadStartup">>
Inspect == <<"Confirm","InspectActivation">>
Finish == <<"Completed","Finalize">>
Isolate == <<"Stopped","Quarantine">>
Queue == <<"Queue","QueueTarget">>
Row(s, producers, edges) == [at |-> s, from |-> producers, on |-> edges]
Input(s, edges) == Row(s, {}, edges)

\* Read one revision. A fresh explicit zero count and active custom bundle
\* precede the ordinary shell-first comparison. Missing version alone is inert.
Assessment == {
  Input(Start, [Check |-> <<Start,"ReadRelease">>, Startup |-> StartupCheck]),
  Row(Start, {"ReadRelease"}, [EmptyCustom |-> Builtin, Compare |-> <<"Compare","AssessTarget">>,
       Stale |-> Stop, Invalid |-> Stop, BootFailed |-> Isolate, Frozen |-> Stop]),
  Row("Compare", {"AssessTarget"}, [
    ShellNewer |-> <<"Channel","ReadChannel">>, BundleNewer |-> <<"Mode","ReadMode">>,
    BundleOlder |-> Select, NoChange |-> Stop,
    Invalid |-> Stop, Stale |-> Stop, BootFailed |-> Isolate, Frozen |-> Stop]),
  Row("Channel", {"ReadChannel"}, [
    Direct |-> <<"Mode","ReadMode">>, Store |-> Wait("Store"),
    ForcedStore |-> Wait("ForcedStore"), Unsupported |-> Stop]),
  Row("Mode", {"ReadMode"}, [
    Manual |-> Wait("Offer"), ManualDesktop |-> Wait("Offer"),
    Force |-> Wait("Forced"), Silent |-> <<"Preference","ReadPreference">>,
    Seamless |-> <<"Preference","ReadPreference">>]),
  Row("Preference", {"ReadPreference"}, [AutoOff |-> Wait("OptIn"), Enabled |-> Select]),
  Input("OptIn", [Accept |-> Select, AutoEnabled |-> Select, Cancel |-> Stop]),
  Input("Offer", [Accept |-> Select, Cancel |-> Stop]),
  Input("Forced", [Accept |-> Select, Cancel |-> Wait("Forced")]),
  Input("Store", [Accept |-> <<"Store","OpenStore">>, Cancel |-> Stop]),
  Input("ForcedStore", [Accept |-> <<"ForcedStore","OpenStore">>, Cancel |-> Wait("ForcedStore")])
} \cup {Row(s, {"OpenStore"}, [
            HandedOff |-> Wait(s), NotStarted |-> Wait(s), Rejected |-> Stop]) :
         s \in {"Store","ForcedStore"}}
  \cup {Input(s, [Startup |-> <<s,"InspectStore">>]) : s \in {"Store","ForcedStore"}}
  \cup {Row(s, {"InspectStore"}, [Active |-> Finish, Superseded |-> Stop,
         HandedOff |-> Wait(s), NotStarted |-> Wait(s)]) : s \in {"Store","ForcedStore"}}

\* Never overwrite a running handoff. A new target needs a fresh transaction.
Refreshable == {"Offer","Forced","OptIn","Store","ForcedStore","Ready","Pending","Cold","Gate","Incomplete"}
Refresh == {Input(s, [Refresh |-> <<s,"ReadRevision">>, Withdraw |-> Stop]) : s \in Refreshable}
  \cup {Row(s, {"ReadRevision"}, [
     Stale |-> Wait(s), Unchanged |-> Wait(s), InProgress |-> Wait(s),
     Replaced |-> <<"Stopped","Retire">>, Withdrawn |-> <<"Stopped","Retire">>,
     PolicyChanged |-> <<"Stopped","Retire">>, BootFailed |-> Isolate]) : s \in Refreshable}

\* A transport fallback can use a session marker. A reconstruction fallback
\* must persist before discarding the diff. The SDK alone executes both.
Delivery == {
  Row("Artifact", {"ReadArtifact"}, [FullOnly |-> Full, Delta |-> Delta,
    BaseMissing |-> Fallback, Rejected |-> Stop]),
  Row("Delta", {"DownloadDelta","InspectDelta"}, [
    Downloaded |-> VerifyPatch, Unavailable |-> <<"Transport","MarkTransportFallback">>,
    Transient |-> Wait("RetryDelta"), UrlExpired |-> Wait("RefreshUrl"),
    Cancelled |-> Wait("Paused"), Rejected |-> Stop]),
  Row("Transport", {"MarkTransportFallback"}, [SessionOnly |-> Full, Persisted |-> Full, Rejected |-> Stop]),
  Row("DeltaSignature", {"VerifyDelta"}, [
    SignatureValid |-> <<"Build","Reconstruct">>, Rejected |-> Stop,
    Missing |-> Fallback, Transient |-> Wait("RetryPatch")]),
  Row("Build", {"Reconstruct"}, [
    Built |-> <<"PatchPackage","CheckPatchPackage">>, BaseMissing |-> Fallback,
    IncompatiblePatch |-> Fallback, Rejected |-> Stop, Transient |-> Wait("RetryPatch")]),
  Row("Fallback", {"PersistFallback","InspectFallback"}, [
    Persisted |-> Full, WriteFailed |-> Stop]),
  Row("Full", {"DownloadFull","InspectFull"}, [
    Downloaded |-> Fetch, Transient |-> Wait("RetryFull"), UrlExpired |-> Wait("RefreshUrl"),
    Cancelled |-> Wait("Paused"), Missing |-> Wait("Recovery"), Rejected |-> Stop]),
  Row("SignatureFile", {"FetchSignature"}, [
    Fetched |-> Verify, Transient |-> Wait("RetryFetch"), Rejected |-> Stop]),
  Row("FullSignature", {"VerifyFull"}, [
    SignatureValid |-> <<"Package","CheckPackage">>, Transient |-> Wait("RetryVerify"),
    Missing |-> Wait("Recovery"), Rejected |-> Stop]),
  Row("Package", {"CheckPackage"}, [
    PackageValid |-> <<"Prepare","PrepareTarget">>, Transient |-> Wait("RetryPackage"),
    Missing |-> Wait("Recovery"), Rejected |-> Stop]),
  Row("PatchPackage", {"CheckPatchPackage"}, [
    PackageValid |-> <<"Prepare","PrepareTarget">>, Transient |-> Wait("RetryPatchPackage"),
    DiffMissing |-> Fallback, Missing |-> Wait("Recovery"), Rejected |-> Stop]),
  Row("Prepare", {"PrepareTarget"}, [
    Prepared |-> <<"Ready","ReadReadyMode">>, Transient |-> Wait("RetryPrepare"),
    LocationDenied |-> Wait("Incomplete"), Rejected |-> Stop]),
  Input("Paused", [Accept |-> Select, Withdraw |-> Stop]),
  Input("Incomplete", [Accept |-> Select]),
  Input("RefreshUrl", [RetryDue |-> <<"RefreshUrl","RefreshSignedUrl">>, Withdraw |-> Stop]),
  Row("RefreshUrl", {"RefreshSignedUrl"}, [
    SameRelease |-> Select, TargetChanged |-> Stop, Exhausted |-> Stop, Rejected |-> Stop]),
  Input("Recovery", [RetryDue |-> <<"Recovery","ReadRecoveryBudget">>, Withdraw |-> Stop]),
  Row("Recovery", {"ReadRecoveryBudget"}, [
    AutoRetry |-> Select, UserRetry |-> Wait("Incomplete"), Exhausted |-> <<"Stopped","Freeze">>,
    NotDue |-> Wait("Recovery"), BootFailed |-> Isolate])
}
\* Separate transport, task and whole-flow counters. Resume the failed stage.
Retries == [RetryDelta |-> Delta, RetryFull |-> Full, RetryPatch |-> VerifyPatch,
            RetryFetch |-> Fetch, RetryVerify |-> Verify, RetryPackage |-> <<"Package","CheckPackage">>,
            RetryPatchPackage |-> <<"PatchPackage","CheckPatchPackage">>, RetryPrepare |-> <<"Prepare","PrepareTarget">>, RetryTask |-> StartupCheck]
RetryRules ==
  {Input(s, [RetryDue |-> <<s,"ReadBudget">>, Withdraw |-> Stop]) : s \in DOMAIN Retries}
  \cup {Row(s, {"ReadBudget"}, [Available |-> Retries[s], NotDue |-> Wait(s),
         Exhausted |-> <<"Stopped","Freeze">>, Rejected |-> Stop, BootFailed |-> Isolate]) :
         s \in DOMAIN Retries}

\* AutoOff only suppresses download. Use the pinned mode after preparation.
\* A fresh seamless download yields. Startup may find it already activated.
Installation == {
  Row("Ready", {"ReadReadyMode"}, [
    Manual |-> Wait("Ready"), Force |-> Wait("Ready"), ManualDesktop |-> Queue,
    Silent |-> Queue, Seamless |-> Queue, Rollback |-> <<"Cold","QueueRollback">>,
    Replaced |-> <<"Stopped","Retire">>]),
  Input("Ready", [InstallNow |-> Gate]),
  Row("Queue", {"QueueTarget","InspectQueue"}, [Stored |-> Wait("Pending"), Rejected |-> Stop]),
  Row("Cold", {"QueueRollback","InspectRollback"}, [Stored |-> Wait("Cold"), Rejected |-> Stop]),
  Row("Builtin", {"QueueBuiltin","InspectBuiltin"}, [Stored |-> Wait("Cold"), Rejected |-> Stop]),
  Input("Pending", [Startup |-> StartupCheck, InstallNow |-> Gate]),
  Input("Cold", [Startup |-> StartupCheck, InstallNow |-> Wait("Cold")]),
  Row("StartupCheck", {"ReadStartup"}, [
    PreApplied |-> Inspect, BootFailed |-> Isolate, Aligned |-> Finish,
    PendingValid |-> Gate, LegacyReady |-> Gate, AlreadyTried |-> Wait("Deferred"),
    Running |-> Wait("Deferred"), StaleRunning |-> Wait("RetryTask"),
    NotDue |-> Wait("RetryTask"), Expired |-> Stop, BuildChanged |-> Stop,
    Missing |-> <<"Missing","ReadRollback">>, NoTask |-> Stop]),
  Row("Missing", {"ReadRollback"}, [
    OlderCustom |-> <<"Confirm","RestoreBuiltin">>, AlreadyBuiltin |-> <<"Stopped","ClearBuiltin">>,
    OtherTarget |-> Wait("Recovery")]),
  Row("Gate", {"CheckGate"}, [
    Allowed |-> <<"Confirm","RevalidateAndApply">>, Busy |-> Wait("Gate"),
    Missing |-> <<"Missing","ReadRollback">>, Corrupt |-> Wait("Recovery"),
    Withdrawn |-> <<"Stopped","Retire">>, Rejected |-> Stop, BootFailed |-> Isolate]),
  Input("Gate", [Startup |-> StartupCheck, RetryDue |-> Gate]),
  Input("Deferred", [Startup |-> StartupCheck, Withdraw |-> Stop])
}

\* A persisted Allowed never authorizes installation. RevalidateAndApply
\* compares the live revision and platform evidence inside the owner's lock.
Confirmation == {
  Row("Confirm", {"RevalidateAndApply","RestoreBuiltin"}, [
    HandedOff |-> Wait("Confirm"), Cancelled |-> Wait("Deferred"), Deferred |-> Wait("Deferred"),
    RestartFailed |-> Wait("Restart"), Withdrawn |-> Stop, Expired |-> Stop,
    BootFailed |-> Isolate, Missing |-> Wait("Recovery"), Rejected |-> Stop]),
  Input("Confirm", [Startup |-> Inspect, RetryDue |-> Inspect]),
  Input("Restart", [RetryDue |-> <<"Confirm","RestartOnly">>, Startup |-> Inspect]),
  Row("Confirm", {"RestartOnly"}, [HandedOff |-> Wait("Confirm"),
    RestartFailed |-> Wait("Restart"), Withdrawn |-> Stop]),
  Row("Confirm", {"InspectActivation"}, [
    HandedOff |-> Wait("Confirm"), Active |-> Finish, NotStarted |-> Wait("Deferred"),
    RestartFailed |-> Wait("Restart"), GraceExpired |-> Wait("RetryTask"),
    RolledBack |-> Isolate, Superseded |-> Stop, Mismatch |-> Stop, Expired |-> Stop])
}
Rules == Assessment \cup Refresh \cup Delivery \cup RetryRules \cup Installation \cup Confirmation
Reads == {"ReadRelease","AssessTarget","ReadChannel","ReadMode","ReadPreference","ReadRevision",
          "ReadArtifact","MarkTransportFallback","VerifyDelta","Reconstruct",
          "FetchSignature","VerifyFull","CheckPackage","CheckPatchPackage","PrepareTarget","ReadRollback",
          "ReadBudget","ReadRecoveryBudget","RefreshSignedUrl","ReadReadyMode",
          "CheckGate","ReadStartup","InspectActivation","InspectStore"}
NoResult == {"Finalize","Quarantine","Retire","ClearBuiltin","Freeze"}
Checks == [DownloadDelta |-> "InspectDelta", DownloadFull |-> "InspectFull",
           PersistFallback |-> "InspectFallback", QueueTarget |-> "InspectQueue",
           QueueBuiltin |-> "InspectBuiltin", QueueRollback |-> "InspectRollback",
           RestoreBuiltin |-> "InspectActivation", RestartOnly |-> "InspectActivation",
           RevalidateAndApply |-> "InspectActivation", OpenStore |-> "InspectStore"]
Recovery == [a \in Reads \cup NoResult \cup DOMAIN Checks |-> IF a \in DOMAIN Checks THEN Checks[a] ELSE a]
INSTANCE DecisionGraph

Terminal(s) == s \in {"Completed","Stopped"}
ValidDecision(s,e,r) ==
  /\ (r[2] = "RevalidateAndApply" => s = "Gate" /\ e = "Allowed")
  /\ (r[2] = "PrepareTarget" => (s \in {"Package","PatchPackage"} /\ e = "PackageValid") \/ (s = "RetryPrepare" /\ e = "Available"))
  /\ (r[2] = "Finalize" => (s \in {"Confirm","Store","ForcedStore"} /\ e = "Active") \/ (s = "StartupCheck" /\ e = "Aligned"))
  /\ (r[2] = "Quarantine" => e \in {"RolledBack","BootFailed"})
  /\ (e \in {"Rejected","WriteFailed","Exhausted","Superseded"} => r[1] = "Stopped" \/ r = Wait(s))
  /\ (s \in {"Forced","ForcedStore"} /\ e = "Cancel" => r = Wait(s))
  /\ (s = "Cold" /\ e = "InstallNow" => r = Wait(s))
  /\ (s = "Pending" /\ e = "Startup" => r = StartupCheck)
  /\ (Terminal(s) => r = Wait(s))

\* Verification facts are finite. Exact versions, clocks, revocation and
\* identity checks belong to the host. Never manufacture a missing receipt.
InitialFacts == [mode |-> "", proof |-> "", fullOnly |-> FALSE]
Possible(f,a,o) ==
  /\ (a = "ReadMode" /\ o = "ManualDesktop" => f.fullOnly)
  /\ (a = "ReadArtifact" /\ f.fullOnly => o \in {"FullOnly","Rejected"})
  /\ (a = "ReadReadyMode" /\ f.mode # "" => o \in {f.mode,"Replaced"})
  /\ (a = "ReadRollback" /\ o \in {"OlderCustom","AlreadyBuiltin"} => f.mode \in {"Rollback",""})
AdvanceFacts(f,s,e,a,o) ==
  LET op == Decide(s,e)[2]
      safe ==
        /\ Assert(e # "Rejected" \/ Decide(s,e) = Stop, "Security rejection must stop")
        /\ Assert(e # "WriteFailed" \/ Decide(s,e) = Stop, "Fallback write failed")
        /\ Assert(op # "DownloadFull" \/ f.proof = "full", "Full download without authorization")
        /\ Assert(op # "DownloadDelta" \/ ~f.fullOnly, "Delta after fallback or shell selection")
        /\ Assert(op # "OpenStore" \/ Resume(op) = "InspectStore", "Blind store replay")
        /\ Assert(op # "Reconstruct" \/ f.proof = "signedDelta", "Unsigned patch")
        /\ Assert(op # "CheckPackage" \/ f.proof = "signed", "Unsigned package")
        /\ Assert(op # "CheckPatchPackage" \/ f.proof = "patch", "Unbuilt patch")
        /\ Assert(op # "PrepareTarget" \/ f.proof = "checked", "Unverified package")
        /\ Assert(op \notin {"QueueTarget","QueueRollback"} \/ f.proof = "ready", "Unprepared task")
        /\ Assert(op # "RevalidateAndApply" \/ f.proof = "gate", "Unsafe apply")
        /\ Assert(op # "Finalize" \/ f.proof = "active", "Missing activation evidence")
        /\ Assert(op \notin {"RevalidateAndApply","RestoreBuiltin","RestartOnly"} \/ Resume(op) = "InspectActivation", "Blind handoff replay")
        /\ Assert(op = "None" \/ Resume(op) # "None", "Blocked recovery")
      reset == Terminal(Decide(s,e)[1]) \/ op \in {"QueueTarget","QueueRollback","ReadStartup","RevalidateAndApply","RestoreBuiltin"}
  IN IF safe THEN [f EXCEPT
        !.fullOnly = ~reset /\ (f.fullOnly \/ o \in {"ShellNewer","Persisted","SessionOnly"}),
        !.mode = CASE o = "BundleOlder" -> "Rollback"
                      [] a = "ReadMode" -> o
                      [] reset -> ""
                      [] OTHER -> f.mode,
        !.proof = CASE o \in {"Active","Aligned"} -> "active"
                       [] o \in {"FullOnly","Persisted","SessionOnly"} -> "full"
                       [] o = "Delta" \/ reset \/ op \in {"ReadArtifact","ReadRollback","ReadRecoveryBudget"} -> ""
                       [] o = "SignatureValid" -> IF a = "VerifyDelta" THEN "signedDelta" ELSE "signed"
                       [] o = "Built" -> "patch"
                       [] o = "PackageValid" -> "checked"
                       [] o = "Prepared" -> "ready"
                       [] o = "Allowed" -> "gate"
                       [] OTHER -> f.proof]
     ELSE f
=============================================================================
