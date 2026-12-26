// Validation for user-supplied chat images (POST /api/prompt "images" field).
// The Pi SDK re-validates, converts, and resizes images to the model's limits server-side
// (invalid images are omitted with a hint), so this layer only enforces transport safety:
// count, mime allowlist, base64 shape, and decoded size caps against memory exhaustion.

export const MAX_IMAGES = 4;
// Base64 chars per image: ~2.6 MB decoded (base64 inflates by 4/3).
export const MAX_IMAGE_B64_CHARS = 3_500_000;
export const MAX_IMAGE_BYTES = 2_600_000;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// Magic bytes per allowed mime, so a mislabeled payload is rejected before the SDK sees it.
const MAGIC = [
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: "image/webp", bytes: [0x52, 0x49, 0x46, 0x46] }, // RIFF....WEBP checked below
];

function sniffMime(bytes) {
  for (const { mime, bytes: magic } of MAGIC) {
    if (magic.every((b, i) => bytes[i] === b)) {
      if (mime === "image/webp" && bytes.toString("ascii", 8, 12) !== "WEBP") continue;
      return mime;
    }
  }
  return null;
}

export function validateImages(value) {
  if (value === undefined) return { value: [] };
  if (!Array.isArray(value)) return { error: "images must be an array" };
  if (value.length > MAX_IMAGES) return { error: `at most ${MAX_IMAGES} images per message` };
  const images = [];
  for (const [i, item] of value.entries()) {
    if (!item || typeof item !== "object") return { error: `images[${i}] must be an object` };
    const { data, mimeType } = item;
    if (typeof mimeType !== "string" || !ALLOWED_MIME.has(mimeType)) {
      return { error: `images[${i}].mimeType must be one of: ${[...ALLOWED_MIME].join(", ")}` };
    }
    if (typeof data !== "string" || !data.length || data.length > MAX_IMAGE_B64_CHARS || data.length % 4 !== 0 || !BASE64_RE.test(data)) {
      return { error: `images[${i}].data must be valid base64 of at most ${MAX_IMAGE_B64_CHARS} characters` };
    }
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      return { error: `images[${i}] decodes to ${bytes.length} bytes; allowed 1–${MAX_IMAGE_BYTES}` };
    }
    const sniffed = sniffMime(bytes);
    if (sniffed !== mimeType) {
      return { error: `images[${i}] content does not match mimeType ${mimeType}` };
    }
    images.push({ type: "image", data, mimeType });
  }
  return { value: images };
}
