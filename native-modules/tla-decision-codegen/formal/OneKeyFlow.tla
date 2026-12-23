----------------------------- MODULE OneKeyFlow ------------------------------
EXTENDS TLC, Sequences
P == INSTANCE InputPolicy
VARIABLES state, queued, facts, tick
vars == <<state, queued, facts, tick>>
Commands == P!Events \ UNION {P!Outcomes(a) : a \in P!Effects}

\* No history in the state vector. A policy can supply a finite monitor.
__MONITOR__

Node(s,q,f) == s \o ":" \o q \o ":" \o ToString(f)
Init ==
  /\ state \in P!InitialStates /\ queued = "" /\ facts = Initial /\ tick = FALSE
  /\ PrintT("seed|" \o Node(state, queued, facts))

Move(e,emit) ==
  LET row == P!Decide(state,e)
      normal == row[2]
      recovery == P!Resume(normal)
  IN /\ queued # "" \/ row # <<state, "None">>
     /\ \E a \in (IF recovery = "None" THEN {normal} ELSE {normal,recovery}) :
          LET results == {o \in P!Outcomes(a) : Possible(facts,a,o)} IN
          /\ Assert(results # {}, <<"No possible result",state,e,a>>)
          /\ \E o \in results :
               /\ state' = row[1] /\ queued' = o
               /\ facts' = Observe(facts,state,e,a,o)
               \* Distinguish a self-loop that consumes CPU from stuttering.
               /\ tick' = IF state' = state /\ queued' = queued /\ facts' = facts
                          THEN ~tick ELSE FALSE
               /\ (~emit \/ PrintT(Node(state,queued,facts) \o "\t" \o e \o "\t" \o normal \o "\t" \o a
                                    \o "\t" \o Node(state',queued',facts')))

Advance(emit) == \E e \in (IF queued = "" THEN Commands ELSE {queued}) : Move(e,emit)
Next == Advance(TRUE) \/ (queued = "" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Advance(FALSE))
Responsive == [](queued # "" => <>(queued = ""))
Safe == IF Terminal(state)
        THEN queued = "" /\ ~ENABLED Advance(FALSE) /\ PrintT("end|" \o Node(state,queued,facts))
        ELSE TRUE
=============================================================================
