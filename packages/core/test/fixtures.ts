import { readFile, readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import type { CapAlert, PackSource } from "../src/index.js";
import { createPackReader, parseCapXml } from "../src/index.js";
import { promisify } from "node:util";

export const fixtures = new URL("../../../fixtures/", import.meta.url);
const readBytes = promisify(readFile);

export function fixtureText(path: string): string {
  return readFileSync(new URL(path, fixtures), "utf8");
}

export function fileSource(pack: string): PackSource {
  const folder = new URL("packs/" + pack + "/", fixtures);
  return {
    getBytes(path) {
      return readBytes(new URL(path, folder));
    },
    async getRange(path, start, endExclusive) {
      const file = await open(new URL(path, folder), "r");
      try {
        const buffer = new Uint8Array(endExclusive - start);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
        return buffer.subarray(0, bytesRead);
      } finally {
        await file.close();
      }
    },
  };
}

export function samplePack() {
  return createPackReader(fileSource("seaside-sample"));
}

export function fixtureAlert(name: string): CapAlert {
  const result = parseCapXml(fixtureText("cap/" + name + ".xml"));
  if (!result.ok) throw new Error("Fixture failed to parse: " + JSON.stringify(result.errors));
  return result.alert;
}
