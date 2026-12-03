import type { WorkerBindings } from "../src/index.js";
import type { PackBucket } from "../src/packs.js";

type AlertKv = WorkerBindings["ALERTS_KV"];

export class MemoryKv implements AlertKv {
  private readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
}

export class MemoryR2 implements PackBucket {
  private readonly objects = new Map<string, { bytes: Uint8Array; etag: string; contentType: string }>();
  readonly requestedRanges: { offset: number; length: number }[] = [];
  beforeRangeRead?: (key: string) => void;

  store(key: string, body: string, etag: string, contentType = "application/octet-stream"): void {
    this.objects.set(key, { bytes: new TextEncoder().encode(body), etag, contentType });
  }

  async head(key: string) {
    const stored = this.objects.get(key);
    return stored ? this.metadata(stored) : null;
  }

  async get(key: string, options?: Parameters<PackBucket["get"]>[1]) {
    if (options) {
      this.requestedRanges.push(options.range);
      this.beforeRangeRead?.(key);
    }
    const stored = this.objects.get(key);
    if (!stored) return null;
    const metadata = this.metadata(stored);
    if (options && metadata.etag !== options.onlyIf.etagMatches) return metadata;
    const bytes = options
      ? stored.bytes.slice(options.range.offset, options.range.offset + options.range.length)
      : stored.bytes;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    return { ...metadata, body };
  }

  private metadata({ bytes, etag, contentType }: { bytes: Uint8Array; etag: string; contentType: string }) {
    return {
      size: bytes.length,
      etag,
      httpEtag: '"' + etag + '"',
      writeHttpMetadata(headers: Headers) {
        headers.set("Content-Type", contentType);
      },
    };
  }
}
