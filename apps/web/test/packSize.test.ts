import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUNDLED_PACK_SIZE_PATHS, formatPackSize } from "../src/adapter/packSize";

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");

describe("formatPackSize", () => {
  it("formats the bundled seaside-sample pack as the real on-disk size", () => {
    const bytes = BUNDLED_PACK_SIZE_PATHS.reduce((sum, rel) => sum + statSync(path.join(pub, rel)).size, 0);
    expect(bytes).toBe(43334);
    expect(formatPackSize(bytes)).toBe("42 KB");
    expect(formatPackSize(512)).toBe("512 B");
    expect(formatPackSize(1024 * 1024)).toBe("1 MB");
  });
});
