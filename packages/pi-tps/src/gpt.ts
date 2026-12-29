import type { IncrementalTokenCounter } from "gpt-tokenizer";
import type { Encoding } from "./route.ts";

type Factory = () => IncrementalTokenCounter;
const factories = new Map<Encoding, Promise<Factory | undefined>>();
async function load(encoding: Encoding): Promise<Factory | undefined> {
	try {
		const codec =
			encoding === "cl100k_base"
				? await import("gpt-tokenizer/encoding/cl100k_base")
				: await import("gpt-tokenizer/encoding/o200k_base");
		// Even a reset counter otherwise leaves prior pieces in the encoding-wide merge cache.
		codec.setMergeCacheSize(0);
		const disallowedSpecial = new Set<string>();
		return () => codec.createIncrementalCounter({ disallowedSpecial });
	} catch {
		return undefined;
	}
}
export function prepare(encoding: Encoding) {
	let pending = factories.get(encoding);
	if (!pending) {
		pending = load(encoding);
		void pending.then((factory) => {
			if (!factory) factories.delete(encoding);
		});
		factories.set(encoding, pending);
	}
	return pending;
}
const LIMIT = 512;
class Piece {
	private size = 0;
	private high = "";
	constructor(private readonly counter: IncrementalTokenCounter) {}
	add(text: string) {
		const c = this.counter;
		let change = -c.count();
		let offset = 0;
		while (offset < text.length) {
			if (this.size === LIMIT) {
				// At the preceding prefix the high surrogate was itself a counted character.
				const next = text.charCodeAt(offset);
				const pair = this.high && next >= 0xdc00 && next <= 0xdfff;
				change += pair ? c.applyEdit(LIMIT - 1, 1, "") : c.count();
				c.reset();
				this.size = 0;
				if (pair) {
					c.append(this.high + text[offset]);
					this.size = 2;
					offset++;
				}
				this.high = "";
			}
			const part = text.slice(offset, offset + LIMIT - this.size);
			if (part) {
				c.append(part);
				offset += part.length;
				this.size += part.length;
			}
			if (this.size === LIMIT) {
				const last = text.charCodeAt(offset - 1);
				if (last >= 0xd800 && last <= 0xdbff) this.high = text.slice(offset - 1, offset);
				else {
					change += c.count();
					c.reset();
					this.size = 0;
				}
			}
		}
		return change + c.count();
	}
}

/** Open blocks may be interleaved, in particular parallel tool calls. */
export class GptStreams {
	private readonly blocks = new Map<string, Piece>();
	constructor(private readonly create: Factory) {}
	add(kind: string, index: number, text: string) {
		const key = kind + index;
		let piece = this.blocks.get(key);
		if (!piece) {
			piece = new Piece(this.create());
			this.blocks.set(key, piece);
		}
		return piece.add(text);
	}
	end(kind: string, index: number) {
		this.blocks.delete(kind + index);
	}
}
