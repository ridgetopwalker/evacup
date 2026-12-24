/**
 * Reserve relative file paths before fetching or writing. Pack paths use ASCII.
 * Track directories too, so a file cannot become a parent in either order.
 */
export class FileNamespace {
  private readonly files = new Set<string>();
  private readonly directories = new Map<string, string>();

  add(path: string): boolean {
    const parts = path.split("/");
    let prefix = "";
    for (const part of parts) {
      if (!part || part === "." || part.endsWith(".") || part.endsWith(" ")) return false;
      prefix = prefix ? prefix + "/" + part : part;
      const key = prefix.toLowerCase();
      if (this.files.has(key)) return false;
      const directory = this.directories.get(key);
      if (prefix === path) {
        if (directory) return false;
        this.files.add(key);
      } else {
        if (directory && directory !== prefix) return false;
        this.directories.set(key, prefix);
      }
    }
    return true;
  }
}
