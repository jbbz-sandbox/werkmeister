import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_BYTES = 32;

export function hashPassword(password) {
  const salt = randomBytes(16);
  return { salt, key: scryptSync(password, salt, KEY_BYTES) };
}

export function checkPassword(password, { salt, key }) {
  return timingSafeEqual(scryptSync(password, salt, KEY_BYTES), key);
}
