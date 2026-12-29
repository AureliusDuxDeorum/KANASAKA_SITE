// A minimal DOM for rendering the Code app's pages with Preact in node: elements, text, attributes, events, style. Enough for Preact's
// render and hooks; no layout, no CSS. Pages are mounted into `document.body` and read back as text and by class.
class Node {
  constructor(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.localName = nodeName.toLowerCase();
    this.childNodes = [];
    this.parentNode = null;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling() {
    const s = this.parentNode?.childNodes;
    return s ? (s[s.indexOf(this) + 1] ?? null) : null;
  }
  get previousSibling() {
    const s = this.parentNode?.childNodes;
    return s ? (s[s.indexOf(this) - 1] ?? null) : null;
  }
  appendChild(c) {
    return this.insertBefore(c, null);
  }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c);
    else this.childNodes.splice(i, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c) {
    const i = this.childNodes.indexOf(c);
    if (i >= 0) this.childNodes.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  contains(n) {
    for (let x = n; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  get textContent() {
    return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    if (this.nodeType === 3) this.data = String(v);
    else this.childNodes = v === "" || v == null ? [] : [new Text(String(v))];
  }
}
class Text extends Node {
  constructor(data) {
    super(3, "#text");
    this.data = data;
  }
  get nodeValue() {
    return this.data;
  }
  set nodeValue(v) {
    this.data = v;
  }
}
class Element extends Node {
  constructor(name, ns) {
    super(1, name.toUpperCase());
    this.namespaceURI = ns ?? "http://www.w3.org/1999/xhtml";
    this.attributes = {};
    this.listeners = {};
    const styles = {};
    this.style = { setProperty: (k, v) => (styles[k] = v), removeProperty: (k) => delete styles[k], cssText: "" };
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  getAttribute(k) {
    return k in this.attributes ? this.attributes[k] : null;
  }
  removeAttribute(k) {
    delete this.attributes[k];
  }
  hasAttribute(k) {
    return k in this.attributes;
  }
  addEventListener(t, f) {
    (this.listeners[t] ||= new Set()).add(f);
  }
  removeEventListener(t, f) {
    this.listeners[t]?.delete(f);
  }
  get className() {
    return this.attributes.class ?? "";
  }
  set className(v) {
    this.attributes.class = v;
  }
  /** Every element below, in order. */
  all() {
    return this.childNodes.filter((c) => c.nodeType === 1).flatMap((c) => [c, ...c.all()]);
  }
  byClass(name) {
    return this.all().filter((e) => (e.getAttribute("class") ?? "").split(/\s+/).includes(name));
  }
}
class Document extends Element {
  constructor() {
    super("#document");
    this.body = new Element("body");
    this.appendChild(this.body);
  }
  createElement(n) {
    return new Element(n);
  }
  createElementNS(ns, n) {
    return new Element(n, ns);
  }
  createTextNode(d) {
    return new Text(String(d));
  }
}

/** Installs a fresh document, window and storage on globalThis; returns the document. */
export function installDom() {
  const document = new Document();
  const store = new Map();
  globalThis.document = document;
  globalThis.window = globalThis;
  globalThis.Node = Node;
  globalThis.Element = Element;
  globalThis.Text = Text;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.location = { pathname: "/cloud/", search: "", href: "http://test/cloud/", assign() {} };
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
  globalThis.cancelAnimationFrame = (t) => clearTimeout(t);
  globalThis.addEventListener ||= () => {};
  globalThis.removeEventListener ||= () => {};
  return document;
}

/** Waits until the microtasks and timers already queued have run (effects, fetches, re-renders). */
export const settle = async (rounds = 10) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};
