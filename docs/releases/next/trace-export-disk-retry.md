section: Fixed
inv: INV-3584

- When tracing is configured and the trace collector is briefly unavailable, the spans that could not be exported are now kept in a bounded queue on disk and sent again with backoff once the collector recovers, including after a host restart. When the queue is full the oldest batches are dropped and the drop is counted in the trace log. Tracing that is not configured still writes nothing, and a failed export never slows or fails a turn.
