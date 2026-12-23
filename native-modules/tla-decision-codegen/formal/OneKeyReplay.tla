---------------------------- MODULE OneKeyReplay ---------------------------
EXTENDS TLC
P == INSTANCE InputPolicy
VARIABLE m
Results(a, calls) == P!Outcomes(a)
R == INSTANCE Runtime WITH Entries <- P!InitialStates, Inputs <- P!Events,
     Effects <- P!Effects, Decide <- P!Decide, Resume <- P!Resume,
     Writes <- {}, Result <- Results, MaxFaults <- 1, MaxSteps <- 6
Spec == R!Spec
Safe == R!AllowedEntry /\ R!IntentBeforeAction /\ R!EventRetained /\ R!NoEarlyReturn
Returns == <>R!Stopped
Emit == R!Replay
=============================================================================
