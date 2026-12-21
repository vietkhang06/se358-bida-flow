import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { isValidAvatarImage } from "../lib/avatar-validation.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");

test("avatar accepts a complete PNG and rejects truncated, corrupt and oversized dimensions", () => {
  assert.equal(isValidAvatarImage(png, "image/png"), true);
  assert.equal(isValidAvatarImage(png.subarray(0, -5), "image/png"), false);
  const corrupt = Buffer.from(png);
  corrupt[44] ^= 0xff;
  assert.equal(isValidAvatarImage(corrupt, "image/png"), false);
  const huge = Buffer.from(png);
  huge.writeUInt32BE(10000, 16);
  assert.equal(isValidAvatarImage(huge, "image/png"), false);
  assert.equal(isValidAvatarImage(png, "image/jpeg"), false);
});

test("avatar rejects header-only JPEG and WebP", () => {
  assert.equal(isValidAvatarImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]), "image/jpeg"), false);
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0);
  webp.writeUInt32LE(22, 4);
  webp.write("WEBP", 8);
  assert.equal(isValidAvatarImage(webp, "image/webp"), false);
});

test("avatar accepts a complete WebP and rejects its truncated bytes", () => {
  const webp = readFileSync(new URL("../public/brand-logo.webp", import.meta.url));
  assert.equal(isValidAvatarImage(webp, "image/webp"), true);
  assert.equal(isValidAvatarImage(webp.subarray(0, -1), "image/webp"), false);
});

test("JPEG SOF dimensions use width/height offsets and accept a complete baseline image", () => {
  const jpeg = readFileSync(new URL("./fixtures/vk-valid.jpg",import.meta.url));
  assert.equal(isValidAvatarImage(jpeg,"image/jpeg"),true);
  assert.equal(isValidAvatarImage(jpeg.subarray(0,-2),"image/jpeg"),false);
});
