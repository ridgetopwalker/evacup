import { readFile } from "node:fs/promises";

export async function readJson(path: string): Promise<unknown> {
  const content = await readFile(path, "utf8");
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error("Invalid JSON in " + path, { cause: error });
  }
}
