---------------------------- MODULE OneKeyReplay ---------------------------
EXTENDS TLC
P == INSTANCE InputPolicy
VARIABLE m
Results(a, calls) == P!Outcomes(a)
Commands == P!Events \ UNION {P!Outcomes(a) : a \in P!Effects}
R == INSTANCE Runtime WITH Entries <- P!InitialStates, Inputs <- Commands,
     Effects <- P!Effects, Decide <- P!Decide, Resume <- P!Resume,
     Writes <- {}, Result <- Results, MaxFaults <- 1, MaxSteps <- __LIMIT__
\* Calls never influence Results here. The separate Delivery receipt model
\* keeps its full history and call counts.
\* Execute alone reads the action. Commit alone reads the result.
\* Ignore stale fields after those steps, keeping pending work and budgets.
Protocol == [m EXCEPT !.trace = "", !.outcomes = "", !.calls = <<>>,
                      !.action = IF m.pc = "Invoke" THEN @ ELSE "",
                      !.result = IF m.pc = "Result" THEN @ ELSE ""]
Spec == R!Spec
Safe == R!AllowedEntry /\ R!IntentBeforeAction /\ R!EventRetained /\ R!NoEarlyReturn
Returns == <>R!Stopped
Emit == R!Replay
=============================================================================
