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
Protocol == [m EXCEPT !.trace = "", !.outcomes = "", !.calls = <<>>]
Spec == R!Spec
Safe == R!AllowedEntry /\ R!IntentBeforeAction /\ R!EventRetained /\ R!NoEarlyReturn
Returns == <>R!Stopped
Emit == R!Replay
=============================================================================
