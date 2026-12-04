// Minimal DOM + HTML parser, just large enough to run src/markdown.js
// (marked + the custom sanitizer / source-map wrapper) under Node's
// built-in test runner. No dependencies: the product is dependency-free,
// so the tests are too. This is not a general DOM; it implements only the
// surface markdown.js touches (elements, attributes, classList, dataset,
// template.innerHTML, tree mutation and the selectors used by
// localizeMarkdownPreview).

import { readFileSync } from "node:fs";
import vm from "node:vm";

export const HTML_NS = "http://www.w3.org/1999/xhtml";
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" }[body] ?? whole;
  });
}

class NodeBase {
  constructor() {
    this.childNodes = [];
    this.parentNode = null;
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  append(...nodes) {
    for (let node of nodes) {
      if (typeof node === "string") node = new TextNode(node);
      node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  before(node) {
    const parent = this.parentNode;
    if (!parent) return;
    node.remove();
    node.parentNode = parent;
    parent.childNodes.splice(parent.childNodes.indexOf(this), 0, node);
  }
  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    node.remove();
    const index = parent.childNodes.indexOf(this);
    node.parentNode = parent;
    parent.childNodes[index] = node;
    this.parentNode = null;
  }
  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.childNodes;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  get textContent() {
    return this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value) this.append(new TextNode(String(value)));
  }
  querySelectorAll(selector) {
    const found = [];
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) found.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return found;
  }
}

export class TextNode extends NodeBase {
  constructor(data) {
    super();
    this.nodeType = 3;
    this.data = data;
  }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

export class Fragment extends NodeBase {
  constructor() {
    super();
    this.nodeType = 11;
  }
}

const ATTR_PROPS = ["id", "title", "href", "target", "rel", "type", "src", "alt"];

export class Element extends NodeBase {
  constructor(localName) {
    super();
    this.nodeType = 1;
    this.localName = localName;
    this.namespaceURI = HTML_NS;
    this._attrs = new Map();
    this.style = {};
    this.checked = false;
    this.disabled = false;
    const element = this;
    this.classList = {
      add(...names) {
        const set = new Set((element.getAttribute("class") || "").split(/\s+/).filter(Boolean));
        for (const name of names) set.add(name);
        element.setAttribute("class", [...set].join(" "));
      },
      contains(name) {
        return (element.getAttribute("class") || "").split(/\s+/).includes(name);
      },
    };
    this.dataset = new Proxy({}, {
      set(_target, prop, value) {
        const attr = "data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        element.setAttribute(attr, String(value));
        return true;
      },
      get(_target, prop) {
        const attr = "data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        return element.getAttribute(attr) ?? undefined;
      },
    });
  }
  get attributes() {
    return [...this._attrs.entries()].map(([name, value]) => ({ name, value }));
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  setAttribute(name, value) { this._attrs.set(name, String(value)); }
  removeAttribute(name) { this._attrs.delete(name); }
  removeAttributeNode(attr) { this._attrs.delete(attr.name); }
  get className() { return this.getAttribute("class") || ""; }
  set className(value) { this.setAttribute("class", value); }
  matches(selector) {
    if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
    const typed = /^([a-z0-9]+)\[type="([^"]+)"\]$/.exec(selector);
    if (typed) return this.localName === typed[1] && this.getAttribute("type") === typed[2];
    return this.localName === selector;
  }
}

for (const prop of ATTR_PROPS) {
  Object.defineProperty(Element.prototype, prop, {
    get() { return this.getAttribute(prop) || ""; },
    set(value) { this.setAttribute(prop, value); },
  });
}

class TemplateElement extends Element {
  constructor() {
    super("template");
    this.content = new Fragment();
  }
  set innerHTML(html) {
    this.content.childNodes = [];
    parseInto(String(html), this.content);
  }
  get innerHTML() { return serialize(this.content); }
}

function parseInto(html, root) {
  const stack = [root];
  const top = () => stack[stack.length - 1];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[i] === "<") {
      const close = html.indexOf(">", i);
      if (close === -1) break;
      const raw = html.slice(i + 1, close);
      i = close + 1;
      if (raw.startsWith("!")) continue;
      if (raw.startsWith("/")) {
        const name = raw.slice(1).trim().toLowerCase();
        for (let depth = stack.length - 1; depth > 0; depth--) {
          if (stack[depth].localName === name) { stack.length = depth; break; }
        }
        continue;
      }
      const selfClosing = raw.endsWith("/");
      const body = selfClosing ? raw.slice(0, -1) : raw;
      const nameMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(body);
      if (!nameMatch) continue;
      const element = new Element(nameMatch[1].toLowerCase());
      const attrText = body.slice(nameMatch[0].length);
      const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let attr;
      while ((attr = attrRe.exec(attrText)) !== null) {
        element.setAttribute(attr[1].toLowerCase(), decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? ""));
      }
      top().append(element);
      if (!selfClosing && !VOID.has(element.localName)) stack.push(element);
      continue;
    }
    const next = html.indexOf("<", i);
    const text = html.slice(i, next === -1 ? html.length : next);
    if (text) top().append(new TextNode(decodeEntities(text)));
    i = next === -1 ? html.length : next;
  }
}

export function serialize(node) {
  if (node.nodeType === 3) {
    return node.data.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  }
  const inner = node.childNodes.map(serialize).join("");
  if (node.nodeType !== 1) return inner;
  const attrs = [...node._attrs.entries()]
    .map(([name, value]) => ` ${name}="${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`)
    .join("");
  const style = node.style.textAlign ? ` style="text-align:${node.style.textAlign}"` : "";
  const flags = `${node.checked ? " checked" : ""}${node.disabled ? " disabled" : ""}`;
  if (VOID.has(node.localName)) return `<${node.localName}${attrs}${style}${flags}>`;
  return `<${node.localName}${attrs}${style}${flags}>${inner}</${node.localName}>`;
}

export function findAll(node, localName) {
  const found = [];
  const visit = (current) => {
    for (const child of current.childNodes) {
      if (child.nodeType === 1) {
        if (child.localName === localName) found.push(child);
        visit(child);
      }
    }
  };
  visit(node);
  return found;
}

export function loadMarkdown() {
  const document = {
    createElement(name) {
      return name === "template" ? new TemplateElement() : new Element(name);
    },
    createDocumentFragment() { return new Fragment(); },
    createTextNode(data) { return new TextNode(data); },
  };
  const sandbox = {
    document,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    URL,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const source = readFileSync(new URL("../src/markdown.js", import.meta.url), "utf8");
  vm.runInContext(source, sandbox, { filename: "markdown.js" });
  return sandbox;
}
