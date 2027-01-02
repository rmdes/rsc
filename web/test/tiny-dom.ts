// As much of a document as Svelte needs to run a component in a test (with `@vitest-environment client`): no layout,
// no default actions, and none of the real behaviour of fields. Import it before the component.
type Any = any // eslint-disable-line
const g = globalThis as Any

class Node extends EventTarget {
	parentNode: Any = null
	kids: Any[] = []
	nodeType = 1
	nodeName = ''
	data = ''
	get childNodes() { return this.kids }
	get firstChild() { return this.kids[0] ?? null }
	get lastChild() { return this.kids.at(-1) ?? null }
	get nextSibling() { return this.parentNode?.kids[this.parentNode.kids.indexOf(this) + 1] ?? null }
	get ownerDocument() { return g.document }
	get isConnected(): boolean { return this === g.document.body || !!this.parentNode?.isConnected }
	get nodeValue() { return this.data }
	set nodeValue(v: string) { this.data = v }
	get textContent(): string { return this.nodeType === 3 ? this.data : this.kids.filter((k) => k.nodeType !== 8).map((k) => k.textContent).join('') }
	set textContent(v: string) {
		if (this.nodeType === 3) this.data = v
		else {
			this.kids.forEach((k) => (k.parentNode = null))
			this.kids = []
			if (v) this.append(new Text(v))
		}
	}
	insertBefore(node: Any, before: Any) {
		for (const n of node.nodeType === 11 ? [...node.kids] : [node]) {
			n.remove()
			n.parentNode = this
			this.kids.splice(before ? this.kids.indexOf(before) : this.kids.length, 0, n)
		}
		return node
	}
	appendChild(n: Any) { return this.insertBefore(n, null) }
	removeChild(n: Any) { n.remove(); return n }
	append(...all: Any[]) { all.forEach((n) => this.appendChild(typeof n === 'string' ? new Text(n) : n)) }
	before(...all: Any[]) { all.forEach((n) => this.parentNode?.insertBefore(typeof n === 'string' ? new Text(n) : n, this)) }
	after(...all: Any[]) { const next = this.nextSibling; all.forEach((n) => this.parentNode.insertBefore(n, next)) }
	remove() {
		this.parentNode?.kids.splice(this.parentNode.kids.indexOf(this), 1)
		this.parentNode = null
	}
	getRootNode() { return g.document }
	cloneNode(deep = false): Any {
		const c = new (this.constructor as Any)(this.nodeType === 1 ? this.nodeName : this.data)
		c.nodeType = this.nodeType
		if (this instanceof Element) this.attrs.forEach((v, k) => c.setAttribute(k, v))
		if (deep) this.kids.forEach((k) => c.appendChild(k.cloneNode(true)))
		return c
	}
}
class Text extends Node {
	constructor(data = '') {
		super()
		this.nodeType = 3
		this.data = data
	}
}
class Comment extends Node {
	constructor(data = '') {
		super()
		this.nodeType = 8
		this.data = data
	}
}
class Fragment extends Node { nodeType = 11 }
class Element extends Node {
	attrs = new Map<string, string>()
	style = {}
	content = new Fragment()
	constructor(name = '') {
		super()
		this.nodeName = name
	}
	get localName() { return this.nodeName }
	get tagName() { return this.nodeName }
	namespaceURI = 'http://www.w3.org/1999/xhtml'
	get className() { return this.attrs.get('class') ?? '' }
	set className(v: string) { this.attrs.set('class', v) }
	get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })) }
	setAttribute(k: string, v: unknown) { this.attrs.set(k, String(v)) }
	getAttribute(k: string) { return this.attrs.get(k) ?? null }
	hasAttribute(k: string) { return this.attrs.has(k) }
	removeAttribute(k: string) { this.attrs.delete(k) }
	closest(name: string): Any { return this.nodeName === name ? this : (this.parentNode?.closest?.(name) ?? null) }
	focus() {}
	scrollIntoView() {}
	open = false
	showModal() { this.open = true }
	close() {
		this.open = false
		this.dispatchEvent(new Event('close'))
	}
	reset() { this.dispatchEvent(new Event('reset')) }
	get inert() { return this.attrs.has('inert') }
	set inert(v: boolean) { if (v) this.attrs.set('inert', ''); else this.attrs.delete('inert') }
	get hidden() { return this.attrs.has('hidden') }
	set hidden(v: boolean) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden') }
	// What Svelte writes for its templates: always well-formed.
	set innerHTML(html: string) {
		let at: Any = this.content
		for (const [, comment, close, open, attrs = '', single, text] of html.matchAll(/<!--([^]*?)-->|<\/([\w-]+)>|<([\w-]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
			if (comment !== undefined) at.append(new Comment(comment))
			else if (close) at = at.parentNode
			else if (open) {
				const el = new Element(open)
				for (const [, k, v = ''] of attrs.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) el.setAttribute(k, v)
				at.append(el)
				if (!single && !/^(input|img|br|hr|link|meta)$/.test(open)) at = el
			} else at.append(new Text(text))
		}
	}
	find(fits: (e: Element) => boolean): Element | undefined {
		for (const k of this.kids) {
			if (!(k instanceof Element)) continue
			const got = fits(k) ? k : k.find(fits)
			if (got) return got
		}
	}
}

const body = new Element('body')
const document = Object.assign(new Node(), {
	body, documentElement: new Element('html'), head: new Element('head'), activeElement: body, baseURI: 'http://x/',
	createElement: (n: string) => new Element(n), createElementNS: (_: string, n: string) => new Element(n), createTextNode: (t: string) => new Text(t), createComment: (t: string) => new Comment(t),
	createDocumentFragment: () => new Fragment(), importNode: (n: Any, deep: boolean) => n.cloneNode(deep),
	getElementById: (id: string) => body.find((e) => e.getAttribute('id') === id) ?? null, querySelector: () => null
})
Object.assign(g, { Node, Element, HTMLElement: Element, HTMLInputElement: Element, HTMLMediaElement: class {}, customElements: { get: () => undefined }, Text, Comment, document, window: g })
const wide = new EventTarget()
g.addEventListener = wide.addEventListener.bind(wide)
g.removeEventListener = wide.removeEventListener.bind(wide)
g.dispatchEvent = wide.dispatchEvent.bind(wide)
export type El = Element
export { body }
