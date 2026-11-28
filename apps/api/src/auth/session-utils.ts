import { timingSafeEqual } from "node:crypto";
import type { Session } from "express-session";

export function saveSession(session: Session): Promise<void> {
  return new Promise((resolve, reject) => {
    session.save((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

export function stateMatches(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);

  return (
    expectedBuffer.length === actualBuffer.length &&
    timingSafeEqual(expectedBuffer, actualBuffer)
  );
}
