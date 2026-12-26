import test from "node:test";
import assert from "node:assert/strict";
import { validateImages, MAX_IMAGES, MAX_IMAGE_B64_CHARS, MAX_IMAGE_BYTES } from "../image-input.mjs";

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from("WEBP"), Buffer.from("payload")]);
const b64 = (buf) => buf.toString("base64");

test("valid images pass through as ImageContent", () => {
  const result = validateImages([
    { data: b64(jpeg), mimeType: "image/jpeg" },
    { data: b64(png), mimeType: "image/png" },
    { data: b64(webp), mimeType: "image/webp" },
  ]);
  assert.equal(result.error, undefined);
  assert.equal(result.value.length, 3);
  assert.deepEqual(result.value[0], { type: "image", data: b64(jpeg), mimeType: "image/jpeg" });
  assert.deepEqual(validateImages(undefined).value, []);
  assert.deepEqual(validateImages([]).value, []);
});

test("rejects too many images, bad shapes, and disallowed mime types", () => {
  const one = [{ data: b64(jpeg), mimeType: "image/jpeg" }];
  assert.ok(validateImages("not-an-array").error);
  assert.ok(validateImages([null]).error);
  assert.ok(validateImages([{ data: b64(jpeg) }]).error, "missing mimeType");
  assert.ok(validateImages([{ data: b64(jpeg), mimeType: "image/gif" }]).error, "gif not allowed");
  assert.ok(validateImages([{ data: b64(jpeg), mimeType: "text/html" }]).error);
  assert.ok(validateImages(Array.from({ length: MAX_IMAGES + 1 }, () => one[0])).error, "too many images");
  assert.equal(validateImages(Array.from({ length: MAX_IMAGES }, () => one[0])).error, undefined, "exactly 4 allowed");
});

test("rejects invalid base64 and oversized payloads", () => {
  assert.ok(validateImages([{ data: "!!!notbase64!!!", mimeType: "image/jpeg" }]).error);
  assert.ok(validateImages([{ data: "abc", mimeType: "image/jpeg" }]).error, "length not multiple of 4");
  assert.ok(validateImages([{ data: "", mimeType: "image/jpeg" }]).error);
  const tooLong = "A".repeat(MAX_IMAGE_B64_CHARS + 4);
  assert.ok(validateImages([{ data: tooLong, mimeType: "image/jpeg" }]).error, "base64 char cap");
  const tooBig = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  jpeg.copy(tooBig, 0);
  const tooBigB64 = tooBig.toString("base64");
  assert.ok(tooBigB64.length <= MAX_IMAGE_B64_CHARS, "test payload passes the char cap");
  assert.ok(validateImages([{ data: tooBigB64, mimeType: "image/jpeg" }]).error, "decoded byte cap");
});

test("rejects payloads whose magic bytes contradict the declared mime type", () => {
  assert.ok(validateImages([{ data: b64(png), mimeType: "image/jpeg" }]).error, "png labeled jpeg");
  assert.ok(validateImages([{ data: b64(jpeg), mimeType: "image/png" }]).error, "jpeg labeled png");
  assert.ok(validateImages([{ data: b64(Buffer.from("RIFF....NOPE")), mimeType: "image/webp" }]).error, "RIFF but not WEBP");
  assert.ok(validateImages([{ data: b64(Buffer.from("plain text not an image")), mimeType: "image/jpeg" }]).error);
});
