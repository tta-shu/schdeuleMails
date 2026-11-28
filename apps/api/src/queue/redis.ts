import { Redis } from "ioredis";

export function createRedisConnection(): Redis {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    throw new Error("REDIS_URL is required");
  }

  return new Redis(redisUrl, { maxRetriesPerRequest: null });
}
