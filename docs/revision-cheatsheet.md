# Redis cache revision cheatsheet

| Question                        | Repository answer                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Who owns the truth?             | PostgreSQL and its constraints.                                                                          |
| What is a hit?                  | A validated envelope within its deadline, including cached absence.                                      |
| What is a miss?                 | A lookup that cannot return a usable cached value.                                                       |
| When do active keys change?     | A committed mutation triggers a fresh generation UUID.                                                   |
| Can an older read finish later? | Yes. It can fill only the generation it captured.                                                        |
| Why use jitter?                 | Spread different keys' expiry times.                                                                     |
| Why use single-flight?          | Share an overlapping load for the same versioned key within one process.                                 |
| How is absent data represented? | JSON null within a cache envelope and served as HTTP 404.                                                |
| What happens when Redis fails?  | Use PostgreSQL, count errors and fallbacks, and reconnect in the background.                             |
| What does eviction affect?      | Eligibility and memory pressure. Applications should tolerate loss of values and the generation pointer. |
| How do we measure success?      | Inspect query counts, hit rate, latency distribution, and fallback behavior in the same workload.        |

Redis inspection commands for the local Compose Redis shell include `TTL <key>`, `MEMORY USAGE <key>`, `INFO stats`, `INFO memory`, and incremental `SCAN`. `TTL` returns -1 for a persistent key and -2 for a missing key. Inspect categories and pagination by comparing their normalized resource suffixes, then verify generation rotation after a successful write. See the [interview questions](interview-questions.md) for deeper practice.
