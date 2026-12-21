import type { Locator } from '../../core/types';
import type { DoMessage, DoReply } from './protocol';

interface Page {
  roleOf(el: Element): string | undefined; nameOf(el: Element): string; labelText(el: Element): string; textOf(el: Element): string;
  cellsOf(row: Element): Element[]; visible(el: Element): boolean; similar(css: string): Element[]; ROWS: string;
}
const FIELDS = 'input,select,textarea,[contenteditable=""],[contenteditable=true]';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Finds things on the page and uses them, one step at a time. */
export function setupActor(p: Page) {
  /** Like querySelectorAll, but also looks inside open shadow roots when the page itself has no match. */
  function all(root: ParentNode, css: string): Element[] {
    let found: Element[] = [];
    try { found = [...root.querySelectorAll(css)]; } catch { return []; }
    if (found.length) return found;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) found.push(...all(el.shadowRoot, css));
    return found;
  }
  function by(root: ParentNode, l: Locator): Element[] {
    switch (l.by) {
      case 'css': return all(root, l.value);
      case 'testid': return all(root, `[data-testid="${CSS.escape(l.value)}"]`);
      case 'placeholder': return all(root, FIELDS).filter((e) => e.getAttribute('placeholder')?.trim() === l.value);
      case 'label': return all(root, FIELDS).filter((e) => p.labelText(e) === l.value);
      case 'role': return all(root, `a[href],button,input,select,textarea,summary,[role],[contenteditable]`).filter((e) => p.roleOf(e) === l.role && p.nameOf(e) === l.name);
    }
  }
  function find(m: DoMessage): { el?: Element; many: boolean } {
    const s = m.step;
    if (s.nth) return { el: p.similar(s.nth.css)[s.nth.pos], many: false };
    let root: ParentNode = document;
    if (m.row !== undefined) {
      const rows = all(document, p.ROWS).filter((r) => p.visible(r) && p.cellsOf(r).some((c) => p.textOf(c) === m.row));
      if (rows.length !== 1) return { many: rows.length > 1 };
      root = rows[0];
    }
    const hidden = s.kind === 'upload';
    let many = false;
    const pick = (els: Element[]) => { const ok = hidden ? els : els.filter(p.visible); if (ok.length > 1) many = true; return ok.length === 1 ? ok[0] : undefined; };
    if (m.text !== undefined) {
      const el = pick(all(root, 'a[href],button,[role]').filter((e) => p.nameOf(e) === m.text)) ??
        pick(all(root, '*').filter((e) => !e.children.length && p.textOf(e) === m.text));
      return { el, many };
    }
    for (const l of s.locators) { const el = pick(by(root, l)); if (el) return { el, many }; }
    return { many };
  }

  const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  function setValue(el: HTMLElement, value: string) {
    el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      // Frameworks watch the property on the element, so set it through the original one.
      const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
      fire(el, 'change');
    } else {
      const range = document.createRange(); range.selectNodeContents(el);
      const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(range);
      if (!document.execCommand('insertText', false, value)) { el.textContent = value; fire(el, 'input'); }
    }
  }
  function glow(el: Element) {
    if (!(el instanceof HTMLElement)) return;
    const old = [el.style.outline, el.style.outlineOffset];
    el.style.outline = '2px solid #ff5a1f'; el.style.outlineOffset = '2px';
    setTimeout(() => { [el.style.outline, el.style.outlineOffset] = old; }, 700);
  }
  function press(el: HTMLElement) {
    const o = { bubbles: true, cancelable: true, composed: true, view: window };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerType: 'mouse', isPrimary: true })); el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerType: 'mouse', isPrimary: true })); el.dispatchEvent(new MouseEvent('mouseup', o));
    el.click();
  }

  async function act(m: DoMessage): Promise<DoReply> {
    const s = m.step;
    let target: Element | undefined;
    if (s.kind === 'radio') {
      const group = s.locators.flatMap((l) => by(document, l)).filter((e): e is HTMLInputElement => e instanceof HTMLInputElement);
      target = group.find((e) => (p.nameOf(e) || e.value) === m.value);
    } else {
      const f = find(m);
      if (!f.el) return { ok: false, missing: true, error: f.many ? 'There is more than one match on this page.' : 'It is not on this page.' };
      target = f.el;
    }
    if (!(target instanceof HTMLElement)) return { ok: false, missing: true, error: 'It is not on this page.' };
    if ((target as HTMLButtonElement).disabled) return { ok: false, missing: true, error: 'It is switched off right now.' };
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    glow(target);
    await wait(120);
    switch (s.kind) {
      case 'copy': return { ok: true, text: ('value' in target && typeof target.value === 'string' ? target.value : target.innerText).replace(/\s+/g, ' ').trim() };
      case 'fill': {
        setValue(target, m.value!);
        await wait(60);
        const now = 'value' in target ? String(target.value) : target.innerText;
        return now.trim() ? { ok: true } : { ok: false, missing: false, error: 'The page did not accept the text.' };
      }
      case 'select': {
        const el = target as HTMLSelectElement;
        const want = [...(el.options ?? [])].find((x) => x.label.replace(/\s+/g, ' ').trim() === m.value);
        if (!want) return { ok: false, missing: false, error: `“${m.value}” is not one of the choices.` };
        el.value = want.value; fire(el, 'input'); fire(el, 'change');
        return { ok: true };
      }
      case 'check': if ((target as HTMLInputElement).checked !== !!s.checked) target.click(); return { ok: true };
      case 'radio': target.click(); return { ok: true };
      case 'enter': {
        const o = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
        target.focus();
        const before = location.href;
        const go = target.dispatchEvent(new KeyboardEvent('keydown', o)) && target.dispatchEvent(new KeyboardEvent('keypress', o));
        target.dispatchEvent(new KeyboardEvent('keyup', o));
        // A made-up key press does not send a form, so do what the browser would have done.
        const form = (target as HTMLInputElement).form;
        if (go && form && location.href === before) {
          const button = form.querySelector<HTMLElement>('button:not([type=button]):not([type=reset]),input[type=submit]');
          if (button) button.click(); else form.requestSubmit();
        }
        return { ok: true };
      }
      case 'click': {
        const link = target.closest('a');
        // Chrome blocks new tabs opened by a script, so the extension opens it instead.
        if (link?.target === '_blank' && /^https?:/.test(link.href)) return { ok: true, href: link.href };
        press(target);
        return { ok: true };
      }
      default: return { ok: false, missing: false, error: 'This step needs you.' };
    }
  }

  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m?.type !== 'do') return;
    act(m as DoMessage).then(reply, (e) => reply({ ok: false, missing: false, error: String(e?.message ?? e) }));
    return true;
  });
}
