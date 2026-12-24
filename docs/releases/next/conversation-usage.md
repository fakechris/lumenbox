section: Conversations
inv: INV-3555
- Under the message box, each conversation now shows the tokens it has used, its cache hit rate and its output. Press the line for uncached input, cached input, cache writes and the hit rate of the latest turns. Administrators also see the cost when every model used has a rate configured. What a provider does not report is shown as not reported.
- The cache hit rate on **System → Usage** now counts cache writes as input, as the model call details already did, so the same calls give the same rate in both places. When some calls did not report their cache, it says how many the rate covers instead of leaving the rate out.
