--------------------------- MODULE BundleFallback ---------------------------
EXTENDS TLC
Start == "Diff"
InitialStates == {Start}
Stop == <<"Stopped","None">>
Retry == <<"Retryable","None">>
Full == <<"Full","DownloadFull">>
Rules == {
  [at |-> Start, from |-> {}, on |-> [Process |-> <<Start,"ProcessDiff">>]],
  [at |-> Start, from |-> {"ProcessDiff"}, on |-> [
    TransportUnavailable |-> <<"Session","MarkSession">>,
    ReconstructionUnavailable |-> <<"Descriptor","PersistFallback">>,
    Transient |-> Retry, Cancelled |-> Stop, SignatureRejected |-> Stop, StorageFailed |-> Stop,
    InvalidDescriptor |-> Stop, Missing |-> Stop, Rejected |-> Stop,
    Superseded |-> Stop, Reconstructed |-> <<"VerifiedDiff","None">>]],
  [at |-> "Session", from |-> {"MarkSession"}, on |-> [
    SessionOnly |-> Full, Persisted |-> Full, Superseded |-> Stop, Cancelled |-> Stop]],
  [at |-> "Descriptor", from |-> {"PersistFallback","InspectDescriptor"}, on |-> [
    Persisted |-> Full, WriteFailed |-> Stop, Superseded |-> Stop, Cancelled |-> Stop]],
  [at |-> "Full", from |-> {"DownloadFull","InspectFull"}, on |-> [
    Downloaded |-> <<"Verify","VerifyFull">>, Transient |-> Retry,
    Rejected |-> Stop, Cancelled |-> Stop, Superseded |-> Stop]],
  [at |-> "Verify", from |-> {"VerifyFull"}, on |-> [
    Verified |-> <<"VerifiedFull","None">>, SignatureRejected |-> Stop, Rejected |-> Stop,
    Superseded |-> Stop, Cancelled |-> Stop, Transient |-> Retry]]
}
Recovery == [ProcessDiff |-> "ProcessDiff", MarkSession |-> "MarkSession", PersistFallback |-> "InspectDescriptor",
             DownloadFull |-> "InspectFull", VerifyFull |-> "VerifyFull"]
NoResult == {}
INSTANCE DecisionGraph
Terminal(s) == s \in {"Stopped","Retryable","VerifiedFull","VerifiedDiff"}
ValidDecision(s,e,r) ==
  /\ (r = Full => (s = "Session" /\ e \in {"SessionOnly","Persisted"})
                  \/ (s = "Descriptor" /\ e = "Persisted"))
  /\ (s = "Diff" /\ e = "ReconstructionUnavailable" =>
        r = <<"Descriptor","PersistFallback">>)
  /\ (s = "Diff" /\ e \in {"StorageFailed","InvalidDescriptor","Missing","Rejected"} => r = Stop)
  /\ (s = "Verify" /\ e = "Rejected" => r = Stop)
  /\ (s = "Descriptor" /\ e = "WriteFailed" => r = Stop)
  /\ (r[1] = "VerifiedFull" /\ ~Terminal(s) => s = "Verify" /\ e = "Verified")
  /\ (Terminal(s) => r = <<s,"None">>)
InitialFacts == "none"
Possible(f,a,o) == TRUE
AdvanceFacts(f,s,e,a,o) ==
  LET op == Decide(s,e)[2] IN
  IF /\ Assert(op # "DownloadFull" \/ f = "allowed", "Missing fallback evidence")
     /\ Assert(op # "VerifyFull" \/ f = "downloaded", "Missing archive")
     /\ Assert(e \notin {"SignatureRejected","Cancelled","Superseded","Rejected","WriteFailed","StorageFailed","InvalidDescriptor","Missing"}
               \/ Decide(s,e) = Stop, "Failure must stop")
     /\ Assert(e # "Transient" \/ Decide(s,e) = Retry, "Interrupted transfer must yield")
     /\ Assert(op # "PersistFallback" \/ Resume(op) = "InspectDescriptor", "Inspect before recovery")
  THEN CASE o \in {"SessionOnly","Persisted"} -> "allowed"
         [] o = "Downloaded" -> "downloaded"
         [] OTHER -> "none"
  ELSE f
=============================================================================
\* @state Diff 增量处理结果
\* @state Session 记录本次下载选择
\* @state Descriptor 保存重建失败记录
\* @state Full 获取全量包
\* @state Verify 校验全量包
\* @state Retryable 保留进度并交还调用方
\* @state VerifiedFull 全量包验证通过
\* @state VerifiedDiff 增量包验证并合成成功
\* @state Stopped 停止本次操作
\* @event TransportUnavailable 增量下载确定不可用
\* @event ReconstructionUnavailable 确认无法重建
\* @event InvalidDescriptor 增量描述文件缺失或不匹配
\* @event Missing 未找到待校验的包
\* @event Reconstructed 已验证并合成
\* @event Transient 暂时中断
\* @event Superseded 目标已变更
\* @event Cancelled 已取消
\* @event SignatureRejected 签名被拒绝
\* @event Rejected 校验失败
\* @event WriteFailed 写入失败
\* @event StorageFailed 写入初始增量描述文件失败
\* @event SessionOnly 仅会话内记录成功
\* @event Persisted 已持久化
\* @event Downloaded 下载完成
\* @event Verified 验证成功
\* @action MarkSession 记录会话并尝试持久化
\* @action PersistFallback 强制先写回退描述文件
\* @action InspectDescriptor 检查回退记录和目标身份
\* @action DownloadFull 下载全量包
\* @action InspectFull 检查全量包及其身份
\* @action VerifyFull 校验全量包签名和内容
\* @event Process 请求处理增量
\* @action ProcessDiff 在宿主锁内检查增量结果
