/**
 * Serves pack files from R2 object storage, with HTTP byte-range support so
 * the app can resume or read parts of large files (for example map tiles).
 * See docs/ARCHITECTURE.md (last paragraph) for the exact range rules.
 */
type PackMetadata = Pick<R2Object, "size" | "etag" | "httpEtag" | "writeHttpMetadata">;
type PackBody = PackMetadata & Pick<R2ObjectBody, "body">;

/** The subset of the R2 bucket API used here (an interface so tests can fake it). */
export interface PackBucket {
  head(key: string): Promise<PackMetadata | null>;
  get(key: string, options?: {
    range: { offset: number; length: number };
    onlyIf: { etagMatches: string };
  }): Promise<PackBody | PackMetadata | null>;
}

interface ByteRange {
  readonly offset: number;
  readonly length: number;
}

/**
 * Turns the URL path into a storage key, or null if the path is rejected. Each segment is
 * URL-decoded and must then use only letters, digits, "_", "." and "-", and
 * cannot start with "."; so "..", hidden files and an encoded "/" are rejected.
 */
function packKey(path: string): string | null {
  try {
    const segments = path.split("/").map(decodeURIComponent);
    return segments.every((segment) => /^[a-zA-Z\d_][a-zA-Z\d._-]*$/.test(segment)) ? segments.join("/") : null;
  } catch {
    return null;
  }
}

/**
 * Common response headers. Paths with a version segment such as "v1" or
 * "v2.3" are treated as immutable and cached for a year; anything else must be
 * revalidated, because an unversioned file may be replaced.
 */
function responseHeaders(object: PackMetadata, key: string, length: number): Headers {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/octet-stream");
  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", object.httpEtag);
  headers.set("Content-Length", String(length));
  headers.set("Cache-Control", /(?:^|[/_.-])v\d+(?:\.\d+){0,2}(?=$|[/_.-])/i.test(key)
    ? "public, max-age=31536000, immutable" : "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

/**
 * Converts "bytes=first-last" into an offset and length, or null when the range
 * cannot be satisfied (416). Handles "first-" (to the end) and "-N" (last N
 * bytes). BigInt avoids precision loss on very large digit strings.
 */
function resolveRange(first: string, last: string, size: number): ByteRange | null {
  const total = BigInt(size);
  if (total === 0n) return null;
  if (!first) {
    const suffix = BigInt(last);
    if (suffix === 0n) return null;
    const length = suffix > total ? size : Number(suffix);
    return { offset: size - length, length };
  }
  const offset = BigInt(first);
  const end = last ? BigInt(last) : total - 1n;
  if (offset >= total || end < offset) return null;
  return { offset: Number(offset), length: Number((end >= total ? total - 1n : end) - offset + 1n) };
}

const missing = () => new Response(null, { status: 404 });

/** 200 response with the whole object. */
async function fullPack(bucket: PackBucket, key: string): Promise<Response> {
  const object = await bucket.get(key);
  if (!object || !("body" in object)) return missing();
  return new Response(object.body, { headers: responseHeaders(object, key, object.size) });
}

/**
 * Serves one pack file, honoring a single byte range. The range read is
 * conditional on the ETag seen in the metadata lookup, so the bytes and the
 * reported total size always come from the same object version; if the object
 * was replaced in between, the lookup is retried once, then 503.
 */
export async function servePack(request: Request, encodedPath: string, bucket: PackBucket): Promise<Response> {
  const key = packKey(encodedPath);
  if (!key) return missing();

  // Unsupported units, multiple ranges and malformed range syntax receive the full object.
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range") ?? "");
  if (!range || (!range[1] && !range[2])) return fullPack(bucket, key);
  const ifRange = request.headers.get("If-Range");

  // Guard the range read against a replacement between metadata lookup and body retrieval.
  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await bucket.head(key);
    if (!head) return missing();
    if (ifRange !== null && ifRange !== head.httpEtag) return fullPack(bucket, key);
    const interval = resolveRange(range[1], range[2], head.size);
    if (!interval) return new Response(null, {
      status: 416,
      headers: { "Content-Range": "bytes */" + head.size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" },
    });

    const object = await bucket.get(key, { range: interval, onlyIf: { etagMatches: head.etag } });
    if (!object) return missing();
    if (!("body" in object)) continue;
    const headers = responseHeaders(object, key, interval.length);
    headers.set("Content-Range", "bytes " + interval.offset + "-"
      + (interval.offset + interval.length - 1) + "/" + head.size);
    return new Response(object.body, { status: 206, headers });
  }
  return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
}
