/** Classify up to 64 non-space scalars. Keep counts, not a copy of the stream. */
export class Prefix {
	private size = 0;
	private cjk = 0;
	private delimiters = 0;
	private ticks = 0;
	private code = false;
	private high = "";
	add(text: string, tool = false) {
		if (this.size === 64 || this.code) return;
		if (!this.size && tool) {
			this.code = true;
			return;
		}
		const content = this.high + text;
		this.high = "";
		for (const ch of content) {
			const unit = ch.charCodeAt(0);
			if (ch.length === 1 && unit >= 0xd800 && unit <= 0xdfff) {
				this.high = unit <= 0xdbff ? ch : "";
				continue;
			}
			this.high = "";
			this.ticks = ch === "`" ? this.ticks + 1 : 0;
			if (/\s/u.test(ch)) continue;
			if (this.ticks === 3 || ("{}[];=".includes(ch) && ++this.delimiters === 3)) {
				this.code = true;
				return;
			}
			if (/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch)) this.cjk++;
			if (++this.size === 64) break;
		}
	}
	get visible() {
		return this.code ? "code" : this.size > 0 && this.cjk * 4 >= this.size ? "cjk" : "prose";
	}
	get thinking() {
		return this.code ? "thinkingCode" : this.visible === "cjk" ? "thinkingCjk" : "thinkingProse";
	}
}
