import { posix } from "node:path";
import { DOMParser, type Node, type Element } from "@xmldom/xmldom";
import { unzipSync } from "fflate";

type Ruby = { start: number; end: number; reading: string };
export function codePoints(text: string, start: number, end: number) {
  return Array.from(text).slice(start, end).join("");
}

// Offsets refer to the final text. Never trim or normalize it after collecting readings.
function paragraph(block: Element) {
  const chars: string[] = [];
  const ruby: Ruby[] = [];
  function visit(node: Node) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      for (const ch of node.nodeValue ?? "") chars.push(ch);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).localName;
    if (tag === "br") { chars.push("\n"); return; }
    if (tag === "rp") return;
    if (["rt", "rtc", "script", "style"].includes(tag ?? "")) throw Error("unsupported_inline");
    let start = chars.length;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (tag === "ruby" && child.nodeType === 1 && (child as Element).localName === "rt") {
        const reading = child.textContent?.trim();
        if (!reading || start === chars.length) throw Error("invalid_ruby");
        ruby.push({ start, end: chars.length, reading });
        start = chars.length;
      } else visit(child);
    }
    if (tag === "ruby" && start !== chars.length) throw Error("missing_reading");
  }
  visit(block);
  return { text: chars.join(""), ruby };
}

export function extractBook(bytes: Uint8Array, selected: string[]) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  function load(names: string[]) {
    const pending = new Set(names);
    if (!names.length || pending.size !== names.length) throw Error("invalid_selection");
    let total = 0;
    const entries = unzipSync(bytes, { filter(entry) {
      if (!pending.has(entry.name)) return false;
      if ((total += entry.originalSize) > 32 * 1024 * 1024) throw Error("selection_too_large");
      return true;
    } });
    return (name: string) => {
      if (!Object.hasOwn(entries, name)) throw Error("missing_epub_entry");
      const xml = decoder.decode(entries[name]);
      if (/<!ENTITY/i.test(xml)) throw Error("unsupported_entity");
      return new DOMParser({ onError() { throw Error("invalid_xml"); } })
        .parseFromString(xml, "application/xml");
    };
  }
  const container = "META-INF/container.xml";
  const opf = load([container])(container).getElementsByTagNameNS("*", "rootfile")[0]?.getAttribute("full-path");
  if (!opf) throw Error("missing_package");
  const pkg = load([opf])(opf);
  const manifest = new Map<string, string>();
  for (const item of Array.from(pkg.getElementsByTagNameNS("*", "item"))) {
    const id = item.getAttribute("id"), href = item.getAttribute("href");
    if (!id || !href || manifest.has(id)) throw Error("invalid_manifest");
    manifest.set(id, posix.join(posix.dirname(opf), decodeURIComponent(href.split("#")[0])));
  }
  const spine = Array.from(pkg.getElementsByTagNameNS("*", "itemref"), ref => {
    const path = manifest.get(ref.getAttribute("idref") ?? "");
    if (!path) throw Error("broken_spine");
    return path;
  });
  const read = load(selected);
  const paths = spine.filter(path => selected.includes(path));
  if (paths.length !== selected.length || new Set(paths).size !== paths.length) throw Error("selection_not_in_spine");
  return paths.flatMap(path => {
    const body = read(path).getElementsByTagNameNS("*", "body")[0];
    if (!body) throw Error("missing_body");
    const blocks = Array.from(body.getElementsByTagName("*")).filter(e => /^(p|h[1-6])$/.test(e.localName ?? ""));
    if (!blocks.length) throw Error("no_paragraphs");
    return blocks.map((block, index) => ({
      locator: path + "#block=" + (index + 1),
      kind: block.localName === "p" ? "paragraph" : "heading",
      ...paragraph(block),
    }));
  });
}
