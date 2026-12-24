const repeatable = new Set(["--key-file", "--key-id", "--ml-dsa-key-file"]);

/** Parse all options before discovery, locking or recovery can have side effects. */
export function parseOptions(command: string, argv: readonly string[]) {
  const allowed = new Set(command === "export" ? ["--out", "--to"] : ["--out", "--upstream", "--root-pin"]);
  if (command === "monitor") {
    allowed.add("--mirrors");
    for (const key of repeatable) allowed.add(key);
  }
  const options = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!allowed.has(name)) throw new Error("Unexpected option: " + name);
    if (!value?.trim() || value.trim().startsWith("--")) throw new Error("Missing value for " + name);
    if (repeatable.has(name)) {
      const items = value.split(",").map((item) => item.trim());
      if (items.some((item) => !item || item.startsWith("--"))) throw new Error("Invalid value for " + name);
      options.set(name, [...(options.get(name) ?? []), ...items]);
    } else {
      if (options.has(name)) throw new Error("Duplicate option: " + name);
      options.set(name, [value]);
    }
  }
  return {
    arg: (name: string) => options.get(name)?.[0],
    args: (name: string) => options.get(name) ?? [],
  };
}
