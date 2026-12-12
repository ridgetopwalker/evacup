/**
 * A deliberately small XML reader for CAP alert documents.
 *
 * CAP (Common Alerting Protocol, OASIS CAP 1.2) is the XML format official
 * agencies use for alerts; the National Tsunami Warning Center publishes its
 * bulletins this way. A general XML parser would bring DTD and external-entity
 * handling, which can be abused (billion-laughs expansion, file or network
 * fetches). This reader supports only what CAP needs: elements, text, CDATA,
 * comments, processing instructions, and the five predefined entities plus
 * numeric character references. Any `<!DOCTYPE` or other declaration is an
 * error. Attributes are syntax-checked and namespace declarations are resolved.
 */
import type { CapXmlParseOptions } from "../types.js";

interface Element {
  readonly name: string;
  readonly localName: string;
  readonly namespace: string | undefined;
  readonly text: string[];
  readonly children: Element[];
}

// Element and attribute names, optionally with one namespace prefix ("cap:alert").
// The tag patterns are sticky ("y") so each match must start exactly at the cursor.
const xmlName = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const startTag = new RegExp("<(" + xmlName + ")((?:\\s+" + xmlName
  + "\\s*=\\s*(?:\"[^\"<]*\"|'[^'<]*'))*)\\s*(/?)>", "y");
const endTag = new RegExp("</(" + xmlName + ")\\s*>", "y");
const attribute = new RegExp("(" + xmlName + ")\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "g");
const capNamespace = "urn:oasis:names:tc:emergency:cap:1.2";
const entities = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
]);

/** The XML 1.0 "Char" production: tab, newline, carriage return, and the allowed Unicode ranges. */
function validXmlCodePoint(codePoint: number): boolean {
  return codePoint === 9 || codePoint === 10 || codePoint === 13
    || (codePoint >= 32 && codePoint <= 0xD7FF)
    || (codePoint >= 0xE000 && codePoint <= 0xFFFD)
    || (codePoint >= 0x10000 && codePoint <= 0x10FFFF);
}

/**
 * Decodes numeric references (&#65; &#x41;) and the five predefined entities.
 * Anything else that starts with "&", including a bare ampersand, an unknown
 * named entity, or a reference to a forbidden character, is an error, as XML requires.
 */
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
  // Size, element-count and depth limits bound memory and time on hostile or
  // broken input. Defaults are documented in docs/ARCHITECTURE.md.
  if (![maxInputChars, maxElements, maxDepth].every((limit) => Number.isSafeInteger(limit) && limit >= 0)) {
    throw new Error("XML limits must be nonnegative safe integers");
  }
  if (source.length > maxInputChars) throw new Error("XML input length limit exceeded");
  const xml = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (const character of xml) {
    if (!validXmlCodePoint(character.codePointAt(0)!)) throw new Error("Invalid XML character");
  }

  const document: Element = { name: "", localName: "", namespace: undefined, text: [], children: [] };
  const stack: { element: Element; namespaces: ReadonlyMap<string, string> }[] = [
    { element: document, namespaces: new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]) },
  ];
  let elementCount = 0;
  let cursor = 0;
  // Single forward pass. `stack` holds the open elements; its first entry is a
  // synthetic document node so the root element is just its only child.
  // Each branch consumes one construct and moves the cursor past it.
  while (cursor < xml.length) {
    const { element: parent, namespaces } = stack[stack.length - 1];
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

    // Comments end at the first "--", which must be followed by ">" (XML forbids "--" inside comments).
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

    // Anything else starting with "<" must be a start tag; "<!DOCTYPE" and similar fail here.
    startTag.lastIndex = cursor;
    const match = startTag.exec(xml);
    if (!match) throw new Error("Invalid XML start tag or unsupported declaration");
    if (++elementCount > maxElements) throw new Error("XML element count limit exceeded");
    if (stack.length > maxDepth) throw new Error("XML nesting depth limit exceeded");
    const attributeNames = new Set<string>();
    let declarations: Map<string, string> | undefined;
    for (const field of match[2].matchAll(attribute)) {
      const attributeName = field[1];
      if (attributeNames.has(attributeName)) throw new Error("Duplicate XML attribute");
      attributeNames.add(attributeName);
      const value = decodeEntities(field[2] ?? field[3]);
      if (attributeName === "xmlns" || attributeName.startsWith("xmlns:")) {
        (declarations ??= new Map(namespaces)).set(attributeName.slice(6), value);
      }
    }
    const name = match[1];
    const separator = name.indexOf(":");
    const scopedNamespaces = declarations ?? namespaces;
    const namespace = scopedNamespaces.get(separator === -1 ? "" : name.slice(0, separator));
    const element: Element = { name, localName: name.slice(separator + 1), namespace, text: [], children: [] };
    parent.children.push(element);
    // A self-closing tag ("/>") adds the element without opening it.
    if (!match[3]) stack.push({ element, namespaces: scopedNamespaces });
    cursor = startTag.lastIndex;
  }
  if (stack.length !== 1 || document.children.length !== 1) {
    throw new Error("XML must have one complete root element");
  }
  return document.children[0];
}

/** Matches CAP 1.2 fields and legacy fields with no declared namespace. */
export function hasName(element: Element, name: string): boolean {
  return element.localName === name && (!element.namespace || element.namespace === capNamespace);
}

/** Direct CAP children with the given local name. */
export function children(element: Element, name: string): Element[] {
  return element.children.filter((child) => hasName(child, name));
}

/** Text of a leaf element; CAP fields never contain child elements, so nested content is an error. */
export function elementText(element: Element, preserveWhitespace = false): string {
  if (element.children.length > 0) throw new Error("Unexpected nested content in " + element.name);
  const text = element.text.join("");
  return preserveWhitespace ? text : text.trim();
}

/** Text of an optional single-valued CAP field. A repeated field is an error rather than "first one wins". */
export function field(element: Element, name: string, preserveWhitespace = false): string | undefined {
  const fields = children(element, name);
  if (fields.length > 1) throw new Error("Duplicate CAP field " + name);
  return fields[0] && elementText(fields[0], preserveWhitespace);
}
