----------------------------- MODULE Runtime -------------------------------
EXTENDS Naturals, Sequences, TLC

\* A single owner processes one command. The environment supplies the policy,
\* the set of non-repeatable operations and the observable result of each call.
CONSTANTS Entries, Inputs, Effects, Writes, Decide(_, _), Resume(_),
          Result(_, _), MaxFaults, MaxSteps
VARIABLE m

Init ==
  \E s \in Entries, e \in Inputs :
    m = [pc |-> "Send", seed |-> s, input |-> e,
         disk |-> [state |-> s, event |-> e, step |-> 0, pending |-> FALSE],
         action |-> "", result |-> "", calls |-> [a \in Effects |-> 0],
         owed |-> e, used |-> 0, faults |-> 0, canCut |-> FALSE,
         trace |-> s \o ":" \o e]

d == m.disk
row == Decide(d.state, d.event)
step == IF d.pending THEN d.step ELSE d.step + 1
Log(tag, n, s, e) == m.trace \o "/" \o tag \o ToString(n) \o ":" \o s \o ":" \o e

\* A fresh input remains available until the first durable write. Reopening
\* reloads the durable record, even if the caller requested another seed.
Load ==
  /\ m.pc \in {"Send", "Reopen"}
  /\ m' = [m EXCEPT !.pc = IF d.event = "" THEN "Return" ELSE "Plan",
                   !.trace = Log("L", d.step, d.state, d.event),
                   !.canCut = FALSE, !.used = 0]

Intent ==
  /\ m.pc = "Plan" /\ m.used < MaxSteps /\ ~d.pending /\ row[2] # "None"
  /\ m' = [m EXCEPT !.disk.pending = TRUE, !.disk.step = step,
                   !.pc = "Busy", !.action = row[2], !.canCut = TRUE,
                   !.trace = Log("I", step, d.state, d.event)]

Recover ==
  /\ m.pc = "Plan" /\ m.used < MaxSteps /\ d.pending
  /\ LET a == Resume(row[2]) IN
     m' = [m EXCEPT !.pc = IF a = "None" THEN "Blocked" ELSE "Busy",
                    !.action = a, !.canCut = FALSE]

\* The harness attempts a second send during each handler. Busy rejects
\* it without touching the checkpoint. Reads can be repeated after a cut.
RejectBusy ==
  /\ m.pc = "Busy"
  /\ m' = [m EXCEPT !.pc = "Invoke", !.canCut = FALSE]

Execute ==
  /\ m.pc = "Invoke"
  /\ LET a == m.action IN
     m' = [m EXCEPT !.pc = "Result", !.canCut = TRUE,
                    !.calls[a] = @ + 1,
                    !.result = Result(a, m.calls),
                    !.trace = Log("A", step, a, "Busy")]

Commit ==
  /\ m.pc = "Result" \/ (m.pc = "Plan" /\ m.used < MaxSteps /\ row[2] = "None")
  /\ LET e == IF m.pc = "Result" THEN m.result ELSE "" IN
     m' = [m EXCEPT !.disk = [state |-> row[1], event |-> e, step |-> step, pending |-> FALSE],
                    !.owed = IF m.pc = "Result" THEN m.result ELSE "", !.used = @ + 1, !.canCut = TRUE,
                    !.pc = IF e = "" THEN "Return" ELSE "Plan",
                    !.trace = Log("C", step, row[1], e)]

\* Failure after intent, effect (also a recovery check), or commit. Kill
\* loses the acknowledgement. Cancel returns an explicit cancellation error.
Interrupt(tag) ==
  /\ m.canCut /\ m.faults < MaxFaults
  /\ m' = [m EXCEPT !.pc = "Interrupted", !.faults = @ + 1, !.canCut = FALSE,
                   !.result = "", !.action = "", !.trace = @ \o tag]

Wake ==
  /\ m.pc = "Interrupted"
  /\ m' = [m EXCEPT !.pc = "Reopen"]

Finish ==
  /\ m.pc = "Return"
  /\ m' = [m EXCEPT !.pc = "Done", !.canCut = FALSE, !.trace = @ \o "/D:" \o d.state]

Advance == Load \/ Intent \/ Recover \/ RejectBusy \/ Execute \/ Commit \/ Wake \/ Finish
Next == Advance \/ Interrupt("!") \/ Interrupt("~")
        \/ (m.pc \in {"Done", "Blocked", "Interrupted"} /\ UNCHANGED m)
Spec == Init /\ [][Next]_m /\ WF_m(Advance)

AllowedEntry == m.seed \in Entries /\ (d.step = 0 => d.state = m.seed)
IntentBeforeAction == m.pc \in {"Busy", "Invoke", "Result"} => d.pending /\ d.step > 0
AtMostOnce == \A a \in Writes : m.calls[a] <= 1
EventRetained == d.event = m.owed
NoEarlyReturn == m.pc = "Done" => ~d.pending /\ d.event = ""
EventuallyDone == <>(m.pc = "Done")
Emit == IF m.pc = "Done" THEN PrintT(m.trace) ELSE TRUE
=============================================================================
