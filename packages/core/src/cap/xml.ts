import type { CapXmlParseOptions } from "../types.js";

interface Element {
  readonly name: string;
  readonly text: string[];
  readonly children: Element[];
}

const xmlName = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const startTag = new RegExp("<(" + xmlName + ")((?:\\s+" + xmlName
  + "\\s*=\\s*(?:\"[^\"<]*\"|'[^'<]*'))*)\\s*(/?)>", "y");
const endTag = new RegExp("</(" + xmlName + ")\\s*>", "y");
const attribute = new RegExp("(" + xmlName + ")\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "g");
const entities = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
]);

function validXmlCodePoint(codePoint: number): boolean {
  return codePoint === 9 || codePoint === 10 || codePoint === 13
    || (codePoint >= 32 && codePoint <= 0xD7FF)
    || (codePoint >= 0xE000 && codePoint <= 0xFFFD)
    || (codePoint >= 0x10000 && codePoint <= 0x10FFFF);
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:#x[0-9a-fA-F]+;|#\d+;|[A-Za-z]+;)?/g, (entity) => {
    if (entity.startsWith("&#")) {
      const hex = entity.startsWith("&#x");
      const codePoint = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
      if (validXmlCodePoint(codePoint)) return String.fromCodePoint(codePoint);
    }
    const decoded = entities.get(entity.slice(1, -1));
    if (decoded !== undefined) return decoded;
    throw new Error("Invalid XML entity");
  });
}

/** Reads CAP's element/text data without resolving DTDs or external entities. */
export function parseXml(source: string, {
  maxInputChars = 1_048_576, maxElements = 50_000, maxDepth = 64,
}: CapXmlParseOptions = {}): Element {
  if (![maxInputChars, maxElements, maxDepth].every((limit) => Number.isSafeInteger(limit) && limit >= 0)) {
    throw new Error("XML limits must be nonnegative safe integers");
  }
  if (source.length > maxInputChars) throw new Error("XML input length limit exceeded");
  const xml = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (const character of xml) {
    if (!validXmlCodePoint(character.codePointAt(0)!)) throw new Error("Invalid XML character");
  }

  const document: Element = { name: "", text: [], children: [] };
  const stack = [document];
  let elementCount = 0;
  let cursor = 0;
  while (cursor < xml.length) {
    const parent = stack[stack.length - 1];
    if (xml[cursor] !== "<") {
      const next = xml.indexOf("<", cursor);
      const end = next === -1 ? xml.length : next;
      const value = xml.slice(cursor, end);
      if (value.includes("]]>") || (parent === document && /\S/.test(value))) {
        throw new Error("Unexpected XML text");
      }
      parent.text.push(decodeEntities(value));
      cursor = end;
      continue;
    }

    if (xml.startsWith("<!--", cursor)) {
      const end = xml.indexOf("--", cursor + 4);
      if (end === -1 || xml[end + 2] !== ">") throw new Error("Invalid XML comment");
      cursor = end + 3;
      continue;
    }
    if (xml.startsWith("<?", cursor)) {
      const end = xml.indexOf("?>", cursor + 2);
      if (end === -1) throw new Error("Unterminated XML processing instruction");
      cursor = end + 2;
      continue;
    }
    if (xml.startsWith("<![CDATA[", cursor) && parent !== document) {
      const end = xml.indexOf("]]>", cursor + 9);
      if (end === -1) throw new Error("Unterminated XML CDATA");
      parent.text.push(xml.slice(cursor + 9, end));
      cursor = end + 3;
      continue;
    }
    if (xml.startsWith("</", cursor)) {
      endTag.lastIndex = cursor;
      const match = endTag.exec(xml);
      if (!match || parent.name !== match[1]) throw new Error("Mismatched XML end tag");
      stack.pop();
      cursor = endTag.lastIndex;
      continue;
    }

    startTag.lastIndex = cursor;
    const match = startTag.exec(xml);
    if (!match) throw new Error("Invalid XML start tag or unsupported declaration");
    if (++elementCount > maxElements) throw new Error("XML element count limit exceeded");
    if (stack.length > maxDepth) throw new Error("XML nesting depth limit exceeded");
    const attributeNames = new Set<string>();
    for (const field of match[2].matchAll(attribute)) {
      if (attributeNames.has(field[1])) throw new Error("Duplicate XML attribute");
      attributeNames.add(field[1]);
      decodeEntities(field[2] ?? field[3]);
    }
    const element: Element = { name: match[1], text: [], children: [] };
    parent.children.push(element);
    if (!match[3]) stack.push(element);
    cursor = startTag.lastIndex;
  }
  if (stack.length !== 1 || document.children.length !== 1) {
    throw new Error("XML must have one complete root element");
  }
  return document.children[0];
}

export function hasName(element: Element, name: string): boolean {
  return (element.name.split(":").at(-1) === name);
}

export function children(element: Element, name: string): Element[] {
  return element.children.filter((child) => hasName(child, name));
}

export function elementText(element: Element, preserveWhitespace = false): string {
  if (element.children.length > 0) throw new Error("Unexpected nested content in " + element.name);
  const text = element.text.join("");
  return preserveWhitespace ? text : text.trim();
}

export function field(element: Element, name: string, preserveWhitespace = false): string | undefined {
  const fields = children(element, name);
  if (fields.length > 1) throw new Error("Duplicate CAP field " + name);
  return fields[0] && elementText(fields[0], preserveWhitespace);
}
