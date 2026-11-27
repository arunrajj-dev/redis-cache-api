export class Metrics {
  hits = 0;
  misses = 0;
  negativeHits = 0;
  fallbacks = 0;
  invalidations = 0;
  redisErrors = 0;
  invalidEntries = 0;
  dbQueries = 0;
  redisCommands = 0;
  redisTotalMs = 0;

  snapshot() {
    const lookups = this.hits + this.misses;
    return {
      ...this,
      hitRate: lookups ? this.hits / lookups : 0,
      redisAverageMs: this.redisCommands
        ? this.redisTotalMs / this.redisCommands
        : 0,
    };
  }
}
