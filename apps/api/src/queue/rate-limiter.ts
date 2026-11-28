import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

const reserveSlotScript = `
local existing = redis.call('GET', KEYS[4])
if existing then
  return existing
end

local redisTime = redis.call('TIME')
local now = tonumber(redisTime[1]) * 1000 + math.floor(tonumber(redisTime[2]) / 1000)
local requested = tonumber(ARGV[1])
local spacing = tonumber(ARGV[2])
local senderLimit = tonumber(ARGV[3])
local batchLimit = tonumber(ARGV[4])
local target = math.max(now, requested)
local limitWindow = ''
local last = redis.call('GET', KEYS[1])
if last then
  target = math.max(target, tonumber(last) + spacing)
end

while true do
  local windowStart = math.floor(target / 3600000) * 3600000
  local senderWindowKey = KEYS[2] .. windowStart
  local batchWindowKey = KEYS[3] .. windowStart
  local senderCount = tonumber(redis.call('GET', senderWindowKey) or '0')
  local batchCount = tonumber(redis.call('GET', batchWindowKey) or '0')

  if senderCount < senderLimit and batchCount < batchLimit then
    if senderCount + 1 >= senderLimit and limitWindow == '' then
      limitWindow = tostring(windowStart)
    end
    local ttl = math.max(172800000, target - now + 86400000)
    redis.call('INCR', senderWindowKey)
    redis.call('PEXPIRE', senderWindowKey, ttl)
    redis.call('INCR', batchWindowKey)
    redis.call('PEXPIRE', batchWindowKey, ttl)
    redis.call('SET', KEYS[1], target, 'PX', ttl)
    local reservation = tostring(target) .. '|' .. limitWindow
    redis.call('SET', KEYS[4], reservation, 'PX', ttl)
    return reservation
  end

  if senderCount >= senderLimit and limitWindow == '' then
    limitWindow = tostring(windowStart)
  end
  target = windowStart + 3600000
  last = redis.call('GET', KEYS[1])
  if last then
    target = math.max(target, tonumber(last) + spacing)
  end
end
`;

export type RateReservation = {
  senderId: string;
  batchId: string;
  emailJobId: string;
  requestedAt: number;
  delayBetweenEmailsMs: number;
  senderHourlyLimit: number;
  batchHourlyLimit: number;
};

export type RateReservationResult = {
  sendAt: number;
  senderLimitWindowStart: number | null;
};

export async function reserveSendTime(
  redis: Redis,
  reservation: RateReservation,
): Promise<RateReservationResult> {
  const result = await redis.eval(
    reserveSlotScript,
    4,
    `email-rate:sender:${reservation.senderId}:next`,
    `email-rate:sender:${reservation.senderId}:hour:`,
    `email-rate:batch:${reservation.batchId}:hour:`,
    `email-rate:job:${reservation.emailJobId}`,
    reservation.requestedAt,
    reservation.delayBetweenEmailsMs,
    reservation.senderHourlyLimit,
    reservation.batchHourlyLimit,
  );
  const [sendAtValue, limitWindowValue] = String(result).split("|");
  const sendAt = Number(sendAtValue);
  const senderLimitWindowStart = limitWindowValue
    ? Number(limitWindowValue)
    : null;

  if (
    !Number.isFinite(sendAt) ||
    (senderLimitWindowStart !== null &&
      !Number.isFinite(senderLimitWindowStart))
  ) {
    throw new Error("Redis returned an invalid send reservation");
  }

  return { sendAt, senderLimitWindowStart };
}

const releaseLockScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export async function acquireSenderLock(
  redis: Redis,
  senderId: string,
): Promise<string> {
  const lockKey = `email-lock:sender:${senderId}`;
  const token = randomUUID();

  while (true) {
    const result = await redis.set(lockKey, token, "PX", 300_000, "NX");
    if (result === "OK") {
      return token;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export async function releaseSenderLock(
  redis: Redis,
  senderId: string,
  token: string,
): Promise<void> {
  await redis.eval(
    releaseLockScript,
    1,
    `email-lock:sender:${senderId}`,
    token,
  );
}
