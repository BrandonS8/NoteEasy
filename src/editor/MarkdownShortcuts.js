import { Extension, InputRule } from "@tiptap/core";
import HardBreak from "@tiptap/extension-hard-break";

/**
 * "# " … "##### " at the start of a line turns it into Heading 1–5
 * (NoteEasy headings are paragraph styles, so this replaces the usual Heading node).
 * The other markdown shortcuts (**bold**, `code`, > quote, - list, [ ] task,
 * ``` code block, ---) come with their own extensions.
 */
export const MarkdownShortcuts = Extension.create({
  name: "markdownShortcuts",

  addOptions() {
    return { onHeading: null };
  },

  addInputRules() {
    const onHeading = this.options.onHeading;
    return [
      new InputRule({
        find: /^(#{1,5})\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          const para = $from.parent;
          if (para.type.name !== "paragraph") return null;
          const styleId = `heading${match[1].length}`;
          const pos = $from.before();
          state.tr
            .delete(range.from, range.to)
            .setNodeMarkup(pos, undefined, { ...para.attrs, docStyle: styleId });
          onHeading?.(styleId);
        },
      }),
    ];
  },
});

/**
 * Line break that remembers whether it came from a plain newline inside a
 * markdown paragraph (soft) or an explicit Shift+Enter (hard), so saving
 * markdown writes it back the same way.
 */
export const SoftHardBreak = HardBreak.extend({
  addAttributes() {
    return {
      soft: {
        default: false,
        parseHTML: (el) => el.hasAttribute("data-soft"),
        renderHTML: (attrs) => (attrs.soft ? { "data-soft": "" } : {}),
      },
    };
  },
});
