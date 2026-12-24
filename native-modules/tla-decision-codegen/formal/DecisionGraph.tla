--------------------------- MODULE DecisionGraph ---------------------------
LOCAL INSTANCE TLC
CONSTANTS Rules, Recovery, NoResult

\* Negative evidence for idle command boundaries. These sets never add edges.
RejectCommands(states, inputs) ==
  {<<s, e, "reject", "", "">> : s \in states, e \in inputs}
SeparateCommand(states, input, seed, command) ==
  {<<s, input, "separate", seed, command>> : s \in states}

\* Each group lists result producers, or an empty set for external input.
LOCAL Targets == UNION {{r.on[e] : e \in DOMAIN r.on} : r \in Rules}
LOCAL Invoked == {t[2] : t \in Targets} \ {"None"}
LOCAL Producers == UNION {r.from : r \in Rules}
LOCAL Sources(a) == {r \in Rules : a \in r.from}
LOCAL Results(a) == UNION {DOMAIN r.on : r \in Sources(a)}

States == {r.at : r \in Rules} \cup {t[1] : t \in Targets}
Events == UNION {DOMAIN r.on : r \in Rules}
Commands == UNION {DOMAIN r.on : r \in {g \in Rules : g.from = {}}}
Resume(a) == IF a \in DOMAIN Recovery THEN Recovery[a] ELSE "None"

\* Recovery checks may be the only place a producer runs. Their results
\* must be consumed at the interrupted action's destination.
LOCAL Destinations(a) ==
  {t[1] : t \in {d \in Targets : d[2] = a \/ Resume(d[2]) = a}}
LOCAL WellFormed ==
  /\ \A r \in Rules :
       Assert(DOMAIN r = {"at", "from", "on"} /\ DOMAIN r.on # {}, "Expected at, from and nonempty on")
  /\ Assert(DOMAIN Recovery \subseteq Invoked, "Unknown recovery source")
  /\ \A a \in DOMAIN Recovery :
       Assert(Resume(a) = a \/ Resume(a) \in Producers, <<"Invalid recovery target", a>>)
  /\ Assert(NoResult \subseteq Invoked /\ NoResult \cap Producers = {},
            "Invalid or ambiguous no-result action")
  /\ Assert(Invoked \subseteq Producers \cup NoResult, "Action missing result declaration")
  /\ Assert(Commands \cap UNION {Results(a) : a \in Producers} = {}, "Mixed command/result event")
  /\ \A a \in Producers :
       /\ Assert(a # "None" /\ Results(a) # {}, <<"Invalid result producer", a>>)
       /\ Assert({r.at : r \in Sources(a)} = Destinations(a), <<"Wrong producer state", a>>)
       /\ \A s \in Destinations(a) :
            Assert(Results(a) = UNION {DOMAIN r.on : r \in {g \in Sources(a) : g.at = s}},
                   <<"Inconsistent result set", s, a>>)

Effects == IF WellFormed THEN {"None"} \cup Invoked \cup Producers ELSE {}
Outcomes(a) == IF a = "None" \/ a \in NoResult THEN {""} ELSE Results(a)

Decide(s, e) ==
  LET rows == {r \in Rules : r.at = s /\ e \in DOMAIN r.on}
      targets == {r.on[e] : r \in rows}
  IN IF rows = {} THEN <<s, "None">>
     ELSE LET t == CHOOSE x \in targets : TRUE
          IN IF Assert(targets = {t}, <<"Conflicting transitions", s, e>>)
             THEN t ELSE <<s, "None">>
=============================================================================
